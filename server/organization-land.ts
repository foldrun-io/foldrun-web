import { isUtf8 } from "node:buffer";
import { assertSafeName, listWorkspaceNames } from "@/lib/store";
import { schemaKindOf } from "@/lib/frontmatter-fields";
import { can } from "@/platform/permissions";
import { agentRef, GitRefusal, type PrivateGit } from "@/platform/git-rpc";
import { agentOwner, submittedRef, landReceipt, publishBundle, RepoRace, type RepoHead, type ConflictPath, type LandAnswer } from "@/platform/organization-repo";
import { loadOrganizationMain, pendingSource } from "@/platform/organization-repo-source";
import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import { readRepoLink } from "@/platform/repo-links";
import type { Actor } from "./auth";

export async function checkChange(git: PrivateGit, tenant: string, actor: Actor, old: string, sha: string, history: "push" | "proposal" | "tree" = "push") {
  // For an agent resolution, combined merge diffs omit files inherited from main.
  // The log still checks each newly introduced non-merge commit.
  const names = history !== "tree" ? await git.command(["log", history === "proposal" ? "-c" : "-m", "--root", "--format=", "--no-renames", "--name-only", "-z", old + ".." + sha]) : Buffer.alloc(0);
  const diff = await git.command(["diff", "--no-renames", "--name-only", "-z", old, sha]);
  const paths = diff.toString().split("\0").filter(Boolean);
  if (!isUtf8(diff) || !isUtf8(names)) throw new GitRefusal("Repository paths must be UTF-8");
  const known = new Set(listWorkspaceNames(tenant));
  const projectOf = (path: string) => /^projects\/([^/]+)\//.exec(path)?.[1];
  const affected = new Set([...paths, ...names.toString().split("\0").filter(Boolean)].map(projectOf));
  for (const project of affected) {
    if (!project) {
      if (actor.workspaces !== null || !can(actor.role, "project:manage")) throw new GitRefusal("Organization files need an owner or admin", 403);
      continue;
    }
    assertSafeName(project, "Project");
    if (actor.workspaces && !actor.workspaces.includes(project)) throw new GitRefusal("Project outside key scope", 403);
    if (!known.has(project) && (actor.workspaces || !can(actor.role, "project:manage"))) throw new GitRefusal("Creating a Project needs an Organization admin", 403);
    await assertProjectMoveAccess(tenant, project, true, !known.has(project));
    const link = readRepoLink(tenant, project, true);
    if (link) throw new GitRefusal("projects/" + project + " now follows " + link.provider + "/" + link.repo, 403);
  }
  const projects = new Set<string>();
  const removed: string[] = [];
  for (const p of paths) {
    const project = projectOf(p);
    if (project) projects.add(project);
    else if (p === "AGENTS.md" || p.startsWith("library/")) projects.add("@library");
  }
  for (const project of projects) {
    if (project !== "@library" && !(await git.command(["ls-tree", "-d", sha, "--", "projects/" + project])).length) {
      removed.push(project); projects.delete(project);
    }
  }
  return { projects: [...projects], removed };
}

async function guardDeletions(git: PrivateGit, old: string, tree: string) {
  const deleted = await git.command(["diff", "--no-renames", "--diff-filter=D", "--name-only", "-z", old, tree]);
  if (!deleted.length) return;
  const scope = (path: string) => /^projects\/[^/]+\//.exec(path)?.[0] ?? "";
  const list = async (rev: string) => (await git.command(["ls-tree", "-rz", "--name-only", rev])).toString().split("\0").filter(Boolean);
  const before = Map.groupBy(await list(old), scope);
  const after = Map.groupBy(await list(tree), scope);
  const removals = Map.groupBy(deleted.toString().split("\0").filter(Boolean), scope);
  for (const [folder, removed] of removals) {
    const definition = (p: string) => folder ? ["agent", "flow"].includes(schemaKindOf(p.slice(folder.length)) ?? "") : p.startsWith("library/");
    const previousCount = before.get(folder)?.length ?? 0;
    if (removed.length * 2 > previousCount || (removed.some(definition) && !after.get(folder)?.some(definition))) {
      throw new GitRefusal("Land would delete too much source in " + (folder || "the Organization"), 409);
    }
  }
}

async function mergeTree(git: PrivateGit, main: string, sha: string) {
  let conflicted = false;
  const output = await git.command(["merge-tree", "--write-tree", "--no-messages", "-z", main, sha], undefined, undefined, () => { conflicted = true; });
  if (!isUtf8(output)) throw new GitRefusal("Repository paths must be UTF-8");
  const [tree, ...entries] = output.toString().split("\0");
  const paths = new Map<string, ConflictPath>();
  for (const entry of entries.filter(Boolean)) {
    const match = /^\d+ ([0-9a-f]{40}) ([123])\t([\s\S]+)$/.exec(entry);
    if (!match) throw new Error("Unexpected merge-tree output");
    const path = match[3];
    const detail = paths.get(path) ?? { path, base: null, ours: null, theirs: null };
    const side = match[2] === "1" ? "base" : match[2] === "2" ? "ours" : "theirs";
    detail[side] = match[1];
    paths.set(path, detail);
  }
  return { tree, conflicts: conflicted ? [...paths.values()] : undefined };
}

type Update = { ref: string; old: string; sha: string };
// Retain the input before trying the merge. If the worker disappears between
// these transactions, either HTTP entry point can resume from the pinned ref.
export async function saveProposal(git: PrivateGit, initial: RepoHead, actor: Actor, owner: string, update: Update) {
  const { ref, sha, old } = update;
  for (let attempt = 0; attempt < 5; attempt++) {
    const base = attempt ? await loadOrganizationMain(git, initial.tenant) : initial;
    if (base.id !== initial.id) throw new GitRefusal("Organization repository changed", 409);
    const held = await agentOwner(base, ref);
    if (held && held !== owner) throw new GitRefusal("Agent ref unavailable", 404);
    if (attempt) {
      const pinned = (await git.command(["for-each-ref", "--format=%(objectname)", ref])).toString().trim();
      if (held && pinned === sha) return base;
      if ((pinned || "0".repeat(40)) !== old) throw new GitRefusal("Agent ref changed", 409);
      await git.command(["update-ref", ref, sha]);
    }
    const ancestor = await commonAncestor(git, base.mainSha!, sha);
    await checkChange(git, base.tenant, actor, ancestor, sha, "proposal");
    try {
      return await publishBundle(base, base.mainSha!, await git.bundle(), { actor: actor.name, projects: [], proposal: { ref, sha, owner } }, git.signal);
    } catch (error) { if (!(error instanceof RepoRace)) throw error; }
  }
  throw new GitRefusal("Repository is moving. Retry the push shortly.", 409);
}

async function commonAncestor(git: PrivateGit, main: string, sha: string) {
  let unrelated = false;
  const base = await git.command(["merge-base", main, sha], undefined, undefined, () => { unrelated = true; });
  if (unrelated) throw new GitRefusal("Agent commit has no common history with main", 409);
  return base.toString().trim();
}

export async function land(git: PrivateGit, initial: RepoHead, actor: Actor, owner: string, target: string): Promise<LandAnswer> {
  const ref = agentRef.test(target) ? target : await submittedRef(initial, owner, target);
  if (!ref || await agentOwner(initial, ref) !== owner) throw new GitRefusal("Agent ref unavailable", 404);
  const sha = target === ref ? (await git.command(["rev-parse", "--verify", ref])).toString().trim() : target;
  for (let attempt = 0; attempt < 5; attempt++) {
    const base = attempt ? await loadOrganizationMain(git, initial.tenant) : initial;
    if (base.id !== initial.id) throw new GitRefusal("Organization repository changed", 409);
    const main = base.mainSha!;
    const tenant = base.tenant;
    const receipt = await landReceipt(base, owner, sha);
    if (receipt) return receipt;
    if (await pendingSource(tenant)) throw new GitRefusal("Platform source is being committed. Retry shortly.", 409);
    const ancestor = await commonAncestor(git, main, sha);
    await checkChange(git, tenant, actor, ancestor, sha, "proposal");
    const { tree, conflicts } = await mergeTree(git, main, sha);
    const changed = await checkChange(git, tenant, actor, main, tree, "tree");
    const answer: LandAnswer = { sha, main };
    if (conflicts) answer.conflicts = conflicts;
    else if (ancestor !== sha) {
      await guardDeletions(git, main, tree);
      answer.main = (await git.command(["commit-tree", tree, "-p", main, "-p", sha, "-m", "Land " + ref])).toString().trim();
      await git.command(["update-ref", "refs/heads/main", answer.main, main]);
    }
    const moved = answer.main !== main;
    try {
      await publishBundle(base, answer.main, await git.bundle(), {
        actor: actor.name, push: moved, projects: moved ? [...changed.projects, ...changed.removed] : [], land: { ref, owner, answer },
      }, git.signal);
      return answer;
    } catch (error) { if (!(error instanceof RepoRace)) throw error; }
  }
  throw new GitRefusal("Main is moving. Retry the land shortly.", 409);
}
