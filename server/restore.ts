// Restore a workspace's source to a point in its history.
//
// Every change to a workspace is a revision holding a snapshot of the whole
// tree (core history.ts), so a "restore" of the markdown is not a backup
// restore at all: it deploys an older revision's snapshot as a NEW revision,
// reached by a time as well as an id, with a dry run first — the platform's
// own deploy history, the way Vercel and Cloudflare roll back, with no git.
//
// What it changes is exactly what a deploy changes: agents, flows,
// knowledge, skills, tools. What a deploy keeps, it keeps —
// storage/, state/, runs, secrets, and memory an agent wrote that the old
// tree does not mention (core's keptOnDeploy, the same predicate). So this
// never loses a run or an output, and the restore is itself undoable: it is
// one more revision.

import fs from "node:fs";
import path from "node:path";
import { deployWorkspace, planDeploy, type DeployIssue } from "@/lib/deploy";
import { diffLines, headRevision, resolveRevision, restoreSnapshot, type DiffOp } from "@/lib/history";
import { fileBytes, isSkillAsset } from "@/lib/deploy-file";
import { sha256 } from "./source-file.ts";
import { workspaceDir } from "@/lib/store";
import { restoreChangesVersions } from "@/lib/api-skills";
import { withSourceLock } from "@/lib/source-lock";
import { flushRevisions } from "@/lib/workspace-revisions";
import { admit } from "@/platform/admission";
import { ApiError } from "./api.ts";
import type { Actor } from "./auth.ts";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, type PolicyEvent } from "./workspace-policy.ts";
import { deployAfter, deployBefore } from "./deploy-hooks.ts";

export interface RestoreFile {
  path: string;
  change: "added" | "updated" | "removed";
  diff: DiffOp[];
}

export interface RestorePlan {
  workspace: string;
  /** The revision restored to. `sha` is its id — the name it had when every
   *  revision was a git commit, kept so older callers read the same field. */
  to: { id: string; sha: string; at: string; by: string; message: string };
  /** The revision before the restore — what "undo" would go back to. */
  from: string | null;
  added: string[];
  updated: string[];
  removed: string[];
  files: RestoreFile[];
  /** Runs in flight: a restore waits for them, as a deploy does. */
  blockedBy: string[];
  /** Nothing would change: the workspace already matches that point. */
  noop: boolean;
  /** The deploy checks on that tree: a restore with any of these is refused. */
  issues: DeployIssue[];
  /** Advisory: the restore goes ahead with these. */
  warnings: DeployIssue[];
}

function readCurrent(tenant: string, workspace: string, rel: string): Buffer | undefined {
  try {
    return fs.readFileSync(path.join(workspaceDir(tenant, workspace), rel));
  } catch {
    return undefined;
  }
}

async function target(tenant: string, workspace: string, to: string) {
  if (!fs.existsSync(workspaceDir(tenant, workspace))) throw new ApiError(`no workspace "${workspace}"`, 404);
  if (!(await headRevision(tenant, workspace))) throw new ApiError("this workspace has no history to restore from yet", 409);
  const point = await resolveRevision(tenant, workspace, to);
  if (!point) throw new ApiError(`nothing in ${workspace}'s history at or before "${to}"`, 404);
  return { ...point, sha: point.id };
}

async function treeOf(tenant: string, workspace: string, id: string) {
  const snapshot = await restoreSnapshot(tenant, workspace, id);
  if (!snapshot) throw new ApiError(`revision ${id} holds no snapshot to restore`, 409);
  return snapshot;
}

/** What restoring to `to` would change, with a diff per file. Writes nothing. */
export async function planRestore(tenant: string, workspace: string, to: string, opts: { diffs?: boolean } = {}): Promise<RestorePlan> {
  const point = await target(tenant, workspace, to);
  const { files, trackSkillAssets } = await treeOf(tenant, workspace, point.id);
  // History holds source; what an agent wrote into its own folder at run
  // time (a browser profile, a PDF it downloaded) was never in a snapshot,
  // so a restore leaves it where it is rather than deleting it.
  const plan = planDeploy(tenant, workspace, files, { restoredFrom: point.id, keepUntracked: true, trackSkillAssets });
  const want = new Map(files.map((f) => [f.path, f]));
  const withDiff = (rel: string, change: RestoreFile["change"]): RestoreFile => {
    if (opts.diffs === false) return { path: rel, change, diff: [] };
    const before = change === "added" ? undefined : readCurrent(tenant, workspace, rel);
    const target = want.get(rel);
    const after = target && fileBytes(target);
    const show = (bytes?: Buffer) => !bytes ? "" : isSkillAsset(rel)
      ? `(binary file, ${bytes.length} bytes, sha256 ${sha256(bytes)})`
      : bytes.toString("utf8");
    return { path: rel, change, diff: diffLines(show(before), show(after)) };
  };
  const from = (await headRevision(tenant, workspace))?.id ?? null;
  return {
    workspace,
    to: point,
    from,
    added: plan.added,
    updated: plan.updated,
    removed: plan.removed,
    files: [
      ...plan.updated.map((p) => withDiff(p, "updated")),
      ...plan.added.map((p) => withDiff(p, "added")),
      ...plan.removed.map((p) => withDiff(p, "removed")),
    ],
    blockedBy: plan.blockedBy,
    noop: plan.added.length + plan.updated.length + plan.removed.length === 0 && (from === point.id || !await restoreChangesVersions(tenant, workspace, point.id)),
    issues: plan.issues,
    warnings: plan.warnings,
  };
}

/**
 * Do it. `expectRemoved`, when given, is the removal list the person saw in
 * the dry run: anything else that would now be removed refuses the restore
 * (core's own check, in the same call that writes).
 */
export async function applyRestore(
  tenant: string,
  workspace: string,
  to: string,
  opts: { by: string; expectRemoved?: string[]; actor?: Pick<Actor, "role"> },
): Promise<{ applied: boolean; plan: RestorePlan; main: string | null; unexpectedRemovals?: string[]; issues?: unknown[]; policyEvents?: PolicyEvent[] }> {
  // A deploy, so the deploy's door (FOL-477), before any revision is read:
  // a permit, or Busy with nothing read or changed.
  const permit = await admit("deploy", tenant);
  try {
    return await withSourceLock(tenant, workspace, async () => {
      const plan = await planRestore(tenant, workspace, to, { diffs: false });
      if (plan.noop) return { applied: false, plan, main: plan.from };
      return await restoreTree(tenant, workspace, plan, opts);
    });
  } finally {
    await permit.release();
  }
}

async function restoreTree(
  tenant: string,
  workspace: string,
  plan: RestorePlan,
  opts: { by: string; expectRemoved?: string[]; actor?: Pick<Actor, "role"> },
): Promise<{ applied: boolean; plan: RestorePlan; main: string | null; unexpectedRemovals?: string[]; issues?: unknown[]; policyEvents?: PolicyEvent[] }> {
  const { files: tree, trackSkillAssets } = await treeOf(tenant, workspace, plan.to.id);
  // An older tree may bring back schedules or a publication the plan no
  // longer allows (FOL-713 step 6): asked whoever restores, before the
  // policy check (an await must not sit between that check and the write).
  await assertPlanLimitsOnWrite(tenant, workspace, tree, "replace");
  // A restore is a deploy of an older tree: going back to before an admin
  // set a budget or network_enforce changes those keys, so it needs what
  // changing them needs (server/workspace-policy.ts, 30 Oct 2026).
  // deploy.before: a restore is a deploy of an older tree (server/deploy-hooks.ts).
  const hooked = await deployBefore({ tenant, workspace, actor: { kind: "key", name: opts.by, role: opts.actor?.role ?? "viewer" }, door: "restore", added: plan.added, updated: plan.updated, removed: plan.removed });
  const policyEvents = opts.actor ? assertMayChangeWorkspacePolicy(opts.actor, tenant, workspace, tree, "replace") : [];
  // The deploy writes the folder and records the change; where revisions are
  // on, that change is committed as a restore of the revision restored to
  // (restoredFrom), a new revision at the old blobs — history is kept. The
  // commit is awaited, so `main` is the revision this restore made.
  const result = deployWorkspace(tenant, workspace, tree, {
    commit: null,
    restoredFrom: plan.to.id,
    force: false,
    by: opts.by,
    message: `restored to ${plan.to.id} (${plan.to.at})`,
    keepUntracked: true,
    trackSkillAssets,
    expectRemoved: opts.expectRemoved,
    expectChanges: hooked.expect,
  });
  if (result.applied) await flushRevisions({ tenant, workspace });
  const hooks = result.applied ? await deployAfter(tenant, workspace, hooked, opts.by) : hooked.lines;
  return {
    applied: result.applied,
    plan: { ...plan, blockedBy: result.blockedBy },
    main: (await headRevision(tenant, workspace))?.id ?? null,
    ...(result.unexpectedRemovals ? { unexpectedRemovals: result.unexpectedRemovals } : {}),
    ...(result.issues?.length ? { issues: result.issues } : {}),
    ...(result.applied && policyEvents.length ? { policyEvents } : {}),
    ...(hooks.length ? { hooks } : {}),
  };
}
