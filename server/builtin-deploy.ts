import fs from "node:fs";
import path from "node:path";
import { readPlain } from "@/lib/safe-open";
import { withSourceLock } from "@/lib/source-lock";
import { replaceSource } from "@/lib/deploy-journal";
import { LIBRARY_KINDS, LIBRARY_TEXT_EXT, validateLibraryFile, type LibraryKind } from "@/lib/library";
import { checkFiles } from "@/lib/deploy";
import { flushRevisions } from "@/lib/workspace-revisions";
import { newRevisionId, revisionFile } from "@/lib/history";
import { interruptedPushResult, pushOperationId } from "./repo-push-receipt";
import { ownModelKeysOn } from "@/platform/model-choice";
import { isSkillAsset, fileBytes } from "@/lib/deploy-file";
import { accountDir } from "@/lib/store";
import { isUtf8 } from "node:buffer";
import { admitted } from "@/platform/admission";
import { RepoRace, organizationRepo, readBundle, withOrganizationMain } from "@/platform/organization-repo";
import { withGit } from "@/platform/git-rpc";
import { RUN_WAIT_MS, newerPush, type PushJob } from "@/platform/repo-push";
import { readRepoLink } from "@/platform/repo-links";
import { deployFile } from "@/lib/deploy-file";
import { isRuntimeDataPath, isPlatformPath } from "@/lib/store";
import { isSourcePath } from "@/lib/deploy";
import { snapshotPathProblem } from "@/lib/snapshot-archive";
import { withRepoChanges } from "./gitlab-repo-hooks";
import { freshenProject } from "./fresh";
import { applyProjectDeploy } from "./project-deploy";
import { RUN_WAIT_EXPIRED, WAITING_FOR_RUNS } from "../shared/repo-push-reasons";
import { repoDeployOutcome } from "./repo-deploy-outcome";

function liveOrganizationPaths(dir: string) {
  const live: string[] = [];
  if (fs.lstatSync(path.join(dir, "AGENTS.md"), { throwIfNoEntry: false })?.isFile()) live.push("AGENTS.md");
  if (!fs.lstatSync(path.join(dir, "library"), { throwIfNoEntry: false })?.isDirectory()) return live;
  for (const kind of LIBRARY_KINDS) {
    const shelf = path.join(dir, "library", kind);
    if (!fs.lstatSync(shelf, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const entry of fs.readdirSync(shelf, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const rel = path.relative(dir, path.join(entry.parentPath, entry.name));
      if (LIBRARY_TEXT_EXT.test(rel) || isSkillAsset(rel.slice("library/".length))) live.push(rel);
    }
  }
  return live;
}

export async function builtinDeploy(job: PushJob) {
  if (job.status === "in_progress") return interruptedPushResult(job);
  const superseded = new Error("A newer push or repository link replaced this job");
  return admitted("deploy", job.tenant, async () => {
    if (await newerPush(job)) throw superseded;
    if (job.reason === WAITING_FOR_RUNS && job.waitingSince && Date.now() - job.waitingSince.getTime() >= RUN_WAIT_MS) {
      return { status: "failed", reason: RUN_WAIT_EXPIRED };
    }
    const repo = await organizationRepo(job.tenant);
    if (repo.id !== job.repoId) throw superseded;
    if (!repo.mainSha) throw new RepoRace();
    const sha = repo.mainSha;
    if (job.project !== "@library" && readRepoLink(job.tenant, job.project, true)) throw superseded;
    const organization = job.project === "@library";
    const files = await withGit(null, new AbortController().signal, async git => {
      await git.restore(await readBundle(repo, git.signal), sha);
      const affected = organization ? ["AGENTS.md", "library"] : [job.folder];
      const tree = await git.command(["ls-tree", "-r", "-z", sha, "--", ...affected]);
      if (!organization && !tree.length) return null;
      if (!isUtf8(tree)) throw new Error("Invalid source path");
      const files = [];
      let total = 0;
      for (const record of tree.toString().split("\0").filter(Boolean)) {
        const match = /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)$/.exec(record);
        if (!match || snapshotPathProblem(match[3])) throw new Error("Only regular source files can deploy");
        const rel = organization ? match[3] : match[3].slice(job.folder.length + 1);
        if (organization && rel.endsWith("/.gitkeep")) continue;
        if (!organization && (!isSourcePath(rel) || isRuntimeDataPath(rel) || isPlatformPath(rel))) continue;
        const bytes = await git.command(["cat-file", "blob", match[2]], undefined, 10 << 20);
        total += bytes.length;
        if (total > 10 << 20 || files.length >= 500) throw new Error("Project exceeds deploy limits");
        files.push(deployFile(rel, bytes));
      }
      return files;
    });
    if (!files) return { status: "superseded", reason: "Project folder was removed from main" };
    async function applyCurrent<T>(write: () => T) {
      const { pending } = await flushRevisions({ tenant: job.tenant, workspace: job.project });
      if (pending) throw new RepoRace();
      return withOrganizationMain(repo, async db => {
        if (await newerPush(job, db)) throw superseded;
        return write();
      });
    }
    if (organization) {
      const writes = new Map<string, { bytes: Buffer; executable: boolean }>();
      for (const file of files) {
        const bytes = fileBytes(file);
        let executable = false;
        if (file.path === "AGENTS.md") {
          if (bytes.length > 256 * 1024 || file.encoding || checkFiles([file], { scopeName: job.tenant, ownModelKeys: ownModelKeysOn() }).some(i => i.level === "error")) throw new Error("Invalid Organization AGENTS.md");
        } else {
          const [, kind, ...parts] = file.path.split("/");
          if (!LIBRARY_KINDS.includes(kind as LibraryKind)) throw new Error("Unknown Organization library folder");
          const rel = parts.join("/");
          const attachment = isSkillAsset(kind + "/" + rel);
          if (!attachment && !isUtf8(bytes)) throw new Error("Library text is not valid UTF-8");
          validateLibraryFile(kind as LibraryKind, rel, attachment ? bytes : bytes.toString());
          executable = kind === "tools" && !rel.endsWith(".md") || rel.includes("/scripts/");
        }
        writes.set(file.path, { bytes, executable });
      }
      return withRepoChanges(job.tenant, () => withSourceLock(job.tenant, "@library", () => applyCurrent(() => {
        const dir = accountDir(job.tenant);
        const live = liveOrganizationPaths(dir);
        const removed = live.filter(rel => !writes.has(rel)).sort();
        const confirmed = new Set(job.confirmedRemoved);
        const clearsShelf = removed.some(rel => rel.startsWith("library/")) && !files.some(f => f.path.startsWith("library/"));
        if ((removed.length * 2 > live.length || clearsShelf || job.confirmedRemoved) && removed.some(rel => !confirmed.has(rel))) {
          return { status: "failed", reason: JSON.stringify({ error: "Confirm the files this commit would delete", removed }) };
        }
        const previous = new Set(live);
        const changes = [...removed, ...writes.keys()].map(rel => revisionFile(rel.replace(/^library\//, ""),
          previous.has(rel) ? readPlain(path.join(dir, rel), { root: dir, noParentLinks: true }) : undefined, writes.get(rel)?.bytes));
        const prune = new Set<string>();
        for (const rel of removed) {
          for (let parent = path.dirname(rel); parent.split("/").length > 2; parent = path.dirname(parent)) prune.add(parent);
        }
        replaceSource(dir, removed, [...prune].sort().reverse(), writes, { tenant: job.tenant, scope: "@library",
          files: changes,
          meta: { id: newRevisionId(), operationId: pushOperationId(job), by: job.pusher, message: "Deploy Organization Git " + sha, commit: sha, forceRevision: true, fromOrganizationGit: true },
        });
        return { status: "success" };
      })));
    }
    await freshenProject(job.tenant, job.project, true);
    const response = await withRepoChanges(job.tenant, () => applyProjectDeploy({ tenant: job.tenant, workspace: job.project, files, commit: sha,
      actor: { name: job.pusher, kind: "key", role: "editor" }, git: {
        operationId: pushOperationId(job), confirmedRemoved: job.confirmedRemoved,
        source: { source: "git", provider: "foldrun", sha, repo: job.repo, branch: "main", pusher: job.pusher, delivery: job.delivery },
        applyCurrent: write => applyCurrent(() => {
          if (readRepoLink(job.tenant, job.project, true)) throw superseded;
          return write();
        }),
      } }));
    if (response.status === 409) {
      const { reason } = await response.clone().json();
      if (reason === "changed while asked" || reason === "removals changed") throw new RepoRace();
    }
    const outcome = await repoDeployOutcome(response);
    // Refusals from preflight can bypass the guarded write entirely.
    if (outcome.status !== "success") await applyCurrent(() => {});
    return outcome;
  }).catch(error => {
    if (error === superseded) return { status: "superseded", reason: superseded.message };
    if (error instanceof RepoRace) return { status: "queued", reason: "Organization source changed. Retrying deployment.", sourceRace: true };
    // Database errors can contain full queries and their parameters.
    if (error && typeof error === "object" && ("query" in error || "database" in error)) {
      return { status: "failed", reason: "Could not read or record the Organization Git deployment in the database" };
    }
    return { status: "failed", reason: error instanceof Error && error.message ? error.message : "Could not validate or deploy Organization Git main" };
  });
}
