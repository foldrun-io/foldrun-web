import { withSourceLock } from "@/lib/source-lock";
import { replaceSource } from "@/lib/deploy-journal";
import { LIBRARY_KINDS, validateLibraryFile, type LibraryKind } from "@/lib/library";
import { checkFiles } from "@/lib/deploy";
import { flushRevisions } from "@/lib/workspace-revisions";
import { newRevisionId, revisionFile } from "@/lib/history";
import { randomBytes } from "node:crypto";
import { pendingSource } from "@/platform/organization-repo-source";
import { ownModelKeysOn } from "@/platform/model-choice";
import { isSkillAsset, fileBytes } from "@/lib/deploy-file";
import { accountDir } from "@/lib/store";
import { isUtf8 } from "node:buffer";
import { admitted } from "@/platform/admission";
import { RepoRace, organizationRepo, readBundle } from "@/platform/organization-repo";
import { withGit } from "@/platform/git-rpc";
import { newerPush, type PushJob } from "@/platform/repo-push";
import { readRepoLink } from "@/platform/repo-links";
import { deployFile } from "@/lib/deploy-file";
import { isRuntimeDataPath, isPlatformPath } from "@/lib/store";
import { isSourcePath } from "@/lib/deploy";
import { snapshotPathProblem } from "@/lib/snapshot-archive";
import { withRepoChanges } from "./gitlab-repo-hooks";
import { freshenProject } from "./fresh";
import { applyProjectDeploy } from "./project-deploy";

export async function builtinDeploy(job: PushJob) {
  if (job.status === "in_progress") return { status: "failed", reason: "Worker interrupted. Check Versions before retrying." };
  return admitted("deploy", job.tenant, async () => {
    const repo = await organizationRepo(job.tenant);
    if (repo.id !== job.repoId || !repo.mainSha) throw new RepoRace();
    const organization = job.project === "@library";
    const files = await withGit(null, new AbortController().signal, async git => {
      await git.restore(await readBundle(repo, git.signal), repo.mainSha!);
      await git.command(["merge-base", "--is-ancestor", job.sha, repo.mainSha!]);
      const affected = organization ? ["AGENTS.md", "library"] : [job.folder];
      if ((await git.command(["diff", "--name-only", "-z", job.sha, repo.mainSha!, "--", ...affected])).length) throw new RepoRace();
      const tree = await git.command(["ls-tree", "-r", "-z", job.sha, "--", ...(organization ? ["AGENTS.md", "library"] : [job.folder])]);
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
    async function assertCurrent() {
      const { pending } = await flushRevisions({ tenant: job.tenant, workspace: job.project });
      if (pending || await pendingSource(job.tenant) || (await organizationRepo(job.tenant)).generation !== repo.generation || await newerPush(job)) throw new RepoRace();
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
      await withRepoChanges(job.tenant, () => withSourceLock(job.tenant, "@library", async () => {
        await assertCurrent();
        replaceSource(accountDir(job.tenant), [], [], writes, { tenant: job.tenant, scope: "@library",
          files: files.map(f => revisionFile(f.path.replace(/^library\//, ""), undefined, f)),
          meta: { id: newRevisionId(), operationId: randomBytes(12).toString("hex"), by: job.pusher, message: "Deploy Organization Git " + job.sha, commit: job.sha, forceRevision: true, fromOrganizationGit: true },
        });
      }));
      return { status: "success" };
    }
    await freshenProject(job.tenant, job.project, true);
    const response = await withRepoChanges(job.tenant, () => applyProjectDeploy({ tenant: job.tenant, workspace: job.project, files, commit: job.sha,
      actor: { name: job.pusher, kind: "key", role: "editor" }, git: {
        confirmedRemoved: job.confirmedRemoved,
        source: { source: "git", provider: "foldrun", sha: job.sha, repo: job.repo, branch: "main", pusher: job.pusher, delivery: job.delivery },
        applyCurrent: async write => {
          await assertCurrent();
          if (readRepoLink(job.tenant, job.project, true)) throw new RepoRace();
          return write();
        },
      } }));
    return response.ok ? { status: "success" } : { status: "failed", reason: JSON.stringify(await response.json()) };
  });
}
