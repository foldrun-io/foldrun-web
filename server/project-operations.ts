import { singleWorkspace } from "@/lib/paths";
import { dropLocalHistory } from "@/lib/history";
import { dropWorkspaceRevisions, syncFromHeads } from "@/lib/workspace-revisions";
import { mirrorOn } from "@/lib/mirror-base";
import { adminState, workspacePause } from "@/platform/admin";
import { projectNames } from "./workspace-cap";
import { records } from "@/lib/records";
import { withSourceLock } from "@/lib/source-lock";
import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import { captureProjectRuns } from "@/platform/tracked-customers";
import { audit } from "@/server/audit";
import fs from "node:fs";
import { requireWorkspace, purgeWorkspaceStorage, moveWorkspaceStorage } from "@/lib/storage";
import { revokeWorkspaceShares, moveWorkspaceShares } from "@/platform/shares";
import { deleteWorkspaceSessionMessages, renameWorkspaceSessionMessages } from "@/platform/session-messages";
import { holdingProjectsForSubscriptions, restoreSubscriptionWorkspaces, retargetSubscriptionWorkspaces } from "@/platform/webhook-subscriptions";
import { deleteWorkspaceSubscriptionDeliveries } from "@/platform/webhook-deliveries";
import { opsError } from "@/lib/ops-log.ts";
import { retargetSecretWorkspaces } from "@/lib/secrets";
import { forgetWorkspaceInGrants } from "@/server/mcp-oauth";
import { retargetKeyWorkspaces } from "@/server/auth";
import { retargetServiceAccounts } from "@/server/service-accounts";
import { databaseEnabled, db } from "@/platform/db";
import { retargetMemberWorkspaces } from "@/server/users";
import { ApiError } from "./api";
import { randomUUID } from "node:crypto";
import { liveRunsAsync, renameImpact, renameWorkspaceAsync, listTenants, listWorkspaceNames, deleteWorkspaceAsync, workspaceDir } from "@/lib/store";
import { projectOperations, projectOperation, saveProjectOperation, finishProjectOperation, type ProjectOperation } from "@/platform/project-lifecycle";
import { markList, marksInDatabase } from "@/platform/marks";

export function secretsLetGo(tenant: string, from: string, to: string | null, done: string, checkOnly = false): void {
  let failed: string[];
  try {
    failed = retargetSecretWorkspaces(tenant, from, to, checkOnly).failed;
  } catch (err) {
    throw new ApiError(`${done}: the vault could not be updated — ${err instanceof Error ? err.message : String(err)}. Try again.`, 503);
  }
  if (failed.length) {
    throw new ApiError(
      `${done}: ${failed.join(", ")} ${failed.length === 1 ? "is an organization secret" : "are organization secrets"} limited to ${from} that cannot be read with this install's keys, so ${from} cannot be taken off ${failed.length === 1 ? "its" : "their"} list — set ${failed.length === 1 ? "it" : "them"} again or delete ${failed.length === 1 ? "it" : "them"}, then try again.`,
      409,
    );
  }
}

export async function forgetWorkspaceInPeopleAndKeys(tenant: string, workspace: string, to: string | null, by: string): Promise<void> {
  // Its service accounts (In/Out S2) move or end with the folder itself, under
  // the project's lock (the handlers above), never by name afterwards (Codex r4).
  await retargetKeyWorkspaces(tenant, workspace, to);
  await retargetMemberWorkspaces(tenant, workspace, to, by);
}

async function cleanDeletedProject(op: ProjectOperation) {
  const { tenant, project: workspace, actor } = op;
  // Off every account secret's list of workspaces FIRST (30 Oct 2026): a
  // name left there would hand those secrets to the next workspace given
  // it. Before anything is deleted, so a vault that cannot be updated
  // stops the delete instead of leaving the grant behind.
  // Its runs' end customers recorded before anything goes (plan limits
  // slice 1b); read again under the lock below, where a rename cannot
  // move another project under this name in between.
  await captureProjectRuns(tenant, workspace);
  secretsLetGo(tenant, workspace, null, "Nothing was deleted");
  // What it published and stored goes with it (30 Oct 2026). The store and
  // the share rows are kept by name beside the folder, so a delete used to
  // leave every public link serving and hand the files to the next
  // workspace given this name. Links first: they are the public part.
  await revokeWorkspaceShares(tenant, workspace);
  await purgeWorkspaceStorage(tenant, workspace);
  // Its history goes with it (8 Nov 2026): a new workspace of this name
  // starts empty. A store that cannot be reached stops the delete here.
  // The messages its conversations were sent go in the same step, under
  // the lock every send to it takes (19 Nov 2026): no send lands after,
  // and either both go or neither.
  // Under that same lock (FOL-683), the account webhook subscriptions that
  // name it stop naming it (one naming only it is turned off, never
  // widened), its subscription deliveries go, then the folder: a filter
  // write or a delivery for it waits for the lock and then finds no such
  // project, so nothing is left to be heard by a later project of this
  // name. A delete that fails after puts back exactly what this changed.
  // Connected apps given this project by name stop naming it (FOL-682), so
  // a later project of this name is not theirs; again after, for a grant an
  // approval in flight wrote meanwhile.
  await forgetWorkspaceInGrants(tenant, workspace);
  await forgetWorkspaceInPeopleAndKeys(tenant, workspace, null, actor);
  await deleteWorkspaceSessionMessages(tenant, workspace, () =>
    holdingProjectsForSubscriptions(tenant, [workspace], async () => {
      const undo = await retargetSubscriptionWorkspaces(tenant, workspace, null);
      try {
        // Its runs' end customers recorded first (plan limits slice 1b),
        // under the lock a rename takes too, so what is read is what is
        // deleted (Codex s1b d8 P1 #2). A failure stops the delete here.
        await captureProjectRuns(tenant, workspace);
        await deleteWorkspaceSubscriptionDeliveries(tenant, workspace);
        // Its service accounts end first, under the project's lock their making takes (In/Out S2): failing
        // closed — a delete that then fails leaves them ended (made again in a moment), and the name is never
        // free while they stand, so a new project of it never inherits one (Codex r4, r5).
        await retargetServiceAccounts(tenant, workspace, null);
        await deleteWorkspaceAsync(tenant, workspace, true);
      } catch (err) {
        // Put back under the same lock, while nothing else can delete it (Codex review).
        if (fs.existsSync(workspaceDir(tenant, workspace))) {
          await restoreSubscriptionWorkspaces(tenant, workspace, undo).catch((e) =>
            opsError("webhooks.restore_failed", e, { tenant, workspace, subscriptions: undo.subs.map((u) => u.id) }),
          );
        }
        throw err;
      }
    }),
  );
  // And again: a limit saved while the folder still existed (the secrets
  // route checks the name under the vault lock) is taken off now.
  secretsLetGo(tenant, workspace, null, `${workspace} was deleted`);
  await forgetWorkspaceInGrants(tenant, workspace);
  await forgetWorkspaceInPeopleAndKeys(tenant, workspace, null, actor);
  await audit("project.deleted", { actor: actor, tenant, subject: workspace, deliveryId: op.id + "/deleted", detail: { workspace } });
  finishProjectOperation(op);
}

function recordOperationFailure(op: ProjectOperation, err: unknown): never {
  if (op.phase === "prepare") {
    finishProjectOperation(op);
  } else {
    const reason = err instanceof Error ? err.message : String(err);
    const fault = err as { code?: string; status?: number } | null;
    op.failures = (op.failures ?? 0) + 1;
    if (op.failures >= 5 || ["EROFS", "EACCES", "EPERM"].includes(fault?.code ?? "") ||
        (fault?.status && fault.status >= 400 && fault.status < 500 && fault.status !== 429) ||
        reason.includes("cannot move files to a new project name")) {
      op.stopped = { at: new Date().toISOString(), reason };
    }
    saveProjectOperation(op);
  }
  throw err;
}

export async function removeProject(tenant: string, project: string, actor: string, expectedId?: string) {
  // Only a delete resuming its own pending operation passes the source write
  // guard (which refuses any project with an operation); a fresh delete keeps
  // the guard, so a move reserved meanwhile still refuses it.
  const resuming = !!projectOperation(tenant, project);
  return withSourceLock(tenant, project, async () => {
    let op = projectOperation(tenant, project);
    if (expectedId && op?.id !== expectedId) return;
    await assertProjectMoveAccess(tenant, project, true, false, op?.id);
    if (op && (op.project !== project || op.to !== null)) throw new ApiError("Project is moving", 409);
    if (!op) {
      requireWorkspace(tenant, project);
      records()?.checkWorkspaceLifecycle?.(tenant, project, null);
      await captureProjectRuns(tenant, project);
      secretsLetGo(tenant, project, null, "Nothing was deleted", true);
      op = { id: randomUUID(), tenant, project, actor, to: null, phase: "delete", webhookFlows: [] };
      saveProjectOperation(op);
    }
    if (expectedId && op.stopped) return;
    try { await cleanDeletedProject(op); } catch (err) { recordOperationFailure(op, err); }
  }, { ownershipChange: resuming });
}

/** The longest name a rename takes: run history keeps none past 121
 *  characters (core history.ts), and a folder's name is at most 255 bytes. */
const PROJECT_NAME_MAX = 120;

export async function renameProject(tenant: string, project: string, to: string, actor: string, expectedId?: string, updateSettings?: () => Promise<void>) {
  if (singleWorkspace()) throw new ApiError("Cannot rename in single-project mode", 409);
  // Said in words, before anything is locked: past 255 it was the disk's own
  // error, a 500 (the nightly fuzz, 19 to 23 Dec 2026).
  if (to.length > PROJECT_NAME_MAX) throw new ApiError(`a project name is at most ${PROJECT_NAME_MAX} characters`, 400);
  const [first, second] = [project, to].sort();
  const bypass = { ownershipChange: true };
  return withSourceLock(tenant, first, () => withSourceLock(tenant, second, async () => {
    let op = projectOperation(tenant, project);
    if (expectedId && op?.id !== expectedId) return [];
    if (op && (op.project !== project || op.to !== to)) throw new ApiError("Another project operation is pending", 409);
    for (const name of [project, to]) await assertProjectMoveAccess(tenant, name, true, false, op?.id);
    if (!op) {
      requireWorkspace(tenant, project);
      const held = workspacePause(await adminState(tenant), project);
      if (held && !held.resumedAt) throw new ApiError(`${project} is paused — resume it before renaming it`, 409);
      if (fs.existsSync(workspaceDir(tenant, to)) || (await projectNames(tenant, true)).has(to)) throw new ApiError(`project ${to} already exists`, 409);
      records()?.checkWorkspaceLifecycle?.(tenant, project, to);
      if ((await liveRunsAsync(tenant, project)).length) throw new ApiError("Runs are in flight. Retry the rename after they finish.", 409);
      secretsLetGo(tenant, project, to, "Nothing was renamed", true);
      await updateSettings?.();
      op = { id: randomUUID(), tenant, project, actor, to, phase: "prepare", webhookFlows: renameImpact(tenant, project).webhookFlows };
      saveProjectOperation(op);
    }
    if (expectedId && op.stopped) return [];
    try {
      if (op.phase === "prepare") {
        // Finish every destructive destination cleanup before moving any source
        // data. Replaying later phases only transfers remaining source records.
        await purgeWorkspaceStorage(tenant, to);
        await revokeWorkspaceShares(tenant, to);
        await dropWorkspaceRevisions(tenant, to);
        dropLocalHistory(tenant, to);
        records()?.workspaceDrop(tenant, to);
        op.phase = "move";
        saveProjectOperation(op);
      }
      if (op.phase === "move") {
        secretsLetGo(tenant, project, to, "Project rename is pending");
        await forgetWorkspaceInGrants(tenant, project);
        await renameWorkspaceSessionMessages(tenant, project, to, () => holdingProjectsForSubscriptions(tenant, [project, to], async () => {
          await retargetSubscriptionWorkspaces(tenant, project, to);
          if (mirrorOn() && !fs.existsSync(workspaceDir(tenant, project)) && !fs.existsSync(workspaceDir(tenant, to))) {
            await syncFromHeads(tenant, project);
            await syncFromHeads(tenant, to);
          }
          await renameWorkspaceAsync(tenant, project, to, true);
          if (!databaseEnabled()) await retargetServiceAccounts(tenant, project, to);
          await moveWorkspaceStorage(tenant, project, to, true);
        }));
        op.phase = "references";
        saveProjectOperation(op);
      }
      await moveWorkspaceShares(tenant, project, to, true);
      secretsLetGo(tenant, project, to, "Project rename is pending");
      await forgetWorkspaceInGrants(tenant, project);
      await forgetWorkspaceInPeopleAndKeys(tenant, project, to, op.actor);
      finishProjectOperation(op);
      return op.webhookFlows;
    } catch (err) { return recordOperationFailure(op, err); }
  }, bypass), bypass);
}

export async function resumeProjectOperations() {
  const ops = marksInDatabase() ? markList<ProjectOperation>(null, "project-lifecycle").map(r => r.data) : listTenants().flatMap(projectOperations);
  for (const op of ops) {
    if (op.stopped) continue;
    try {
      if (op.to === null) await removeProject(op.tenant, op.project, op.actor, op.id);
      else await renameProject(op.tenant, op.project, op.to, op.actor, op.id);
    } catch (err) { opsError("project.cleanup_failed", err, { tenant: op.tenant, project: op.project, operation: op.id }); }
  }
  const pending = new Map<string, [string, string]>();
  const add = (tenant: string, project: string) => pending.set(JSON.stringify([tenant, project]), [tenant, project]);
  for (const tenant of listTenants()) for (const project of listWorkspaceNames(tenant)) add(tenant, project);
  const pool = db();
  if (pool) {
    const rows = await pool.query<{ tenant: string; workspace: string }>(
      "SELECT DISTINCT tenant, workspace FROM workspace_docs WHERE kind IN ('storage-upload-events', 'deploy-events')",
    );
    for (const row of rows.rows) add(row.tenant, row.workspace);
  }
  const { deliverDeployEvents } = await import("./deploy-event-worker");
  const { drainUploadEvents } = await import("@/lib/storage");
  for (const [tenant, project] of pending.values()) {
    if (ops.some(op => op.tenant === tenant && (op.project === project || op.to === project))) continue;
    try {
      if (mirrorOn() && !fs.existsSync(workspaceDir(tenant, project))) await syncFromHeads(tenant, project);
      await deliverDeployEvents(tenant, project);
      await drainUploadEvents(tenant, project);
    } catch (err) { opsError("project.delivery_failed", err, { tenant, project }); }
  }
}
