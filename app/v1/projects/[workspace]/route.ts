import { withSourceLock } from "@/lib/source-lock";
import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { captureProjectRuns } from "@/platform/tracked-customers";
import { requireTenant, errorResponse, requirePermission, actorOf, ApiError, refuse, assertWorkspaceScope } from "@/server/api";
import { audit } from "@/server/audit";
import fs from "node:fs";
import path from "node:path";
import {
  workspaceDir,
  deleteWorkspaceAsync,
  renameWorkspaceAsync,
  renameImpact,
  setWorkspaceDescription,
  listAgents,
  listFlows,
  listWorkspaceFiles,
} from "@/lib/store";
import { accountDir, readWorkspaceFile, writeWorkspaceFile } from "@/lib/store";
import { SIZES, sizeCap } from "@/lib/config-caps";
import { agentsMdName, patchFrontmatter, readAgentsMdKeys } from "@/lib/agents-md";
import { defaultsOf } from "@/components/defaults-model";
import { defaultsPatch, WORKSPACE_PATCHABLE } from "@/server/defaults-patch";
import { configMatter } from "@/lib/matter";
import { adminState, workspacePause } from "@/platform/admin";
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
import { databaseEnabled } from "@/platform/db";
import { retargetMemberWorkspaces } from "@/server/users";
import { jsonObject, optionalString } from "@/server/body";

/**
 * Move every account secret's grant from `from` to `to` (null: remove it),
 * or throw. A record that holds the name but cannot be opened with this
 * install's keys keeps it — a key restored later would bring the grant
 * back — so the caller is refused with their names rather than told it
 * went cleanly (30 Oct 2026). `done` says what happened already.
 */
function secretsLetGo(tenant: string, from: string, to: string | null, done: string): void {
  let failed: string[];
  try {
    failed = retargetSecretWorkspaces(tenant, from, to).failed;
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

async function tenantOf(req: NextRequest) {
  return await requireTenant(req);
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await tenantOf(req);
    if (!fs.existsSync(workspaceDir(tenant, workspace))) {
      return refuse("project not found", 404);
    }
    const ceiling = Math.min(
      sizeCap(readAgentsMdKeys(accountDir(tenant)).size) ?? Infinity,
      sizeCap(readAgentsMdKeys(workspaceDir(tenant, workspace)).size) ?? Infinity,
    );
    return versionedJson(req, publicBody(req, {
      name: workspace,
      resourceSizeCeiling: SIZES[ceiling - 1] ?? null,
      agents: listAgents(tenant, workspace),
      flows: listFlows(tenant, workspace),
      files: listWorkspaceFiles(tenant, workspace),
    }));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:manage");
    return await withSourceLock(tenant, workspace, async () => {
      await assertProjectMoveAccess(tenant, workspace, true);
      requireWorkspace(tenant, workspace);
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
      await forgetWorkspaceInPeopleAndKeys(tenant, workspace, null, actor.name);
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
            await deleteWorkspaceAsync(tenant, workspace);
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
      await forgetWorkspaceInPeopleAndKeys(tenant, workspace, null, actor.name);
      await audit("project.deleted", { actor: actor.name, tenant, subject: workspace, detail: { workspace } });
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Rename a workspace, change its description, or both.
 *
 * A rename changes every webhook URL for this workspace *and* the token inside
 * them, so the response reports which flows were affected. The caller is
 * expected to show that; silently breaking a live integration is exactly the
 * kind of quiet failure this project keeps producing.
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:manage");
    // A JSON object, or 400 (30 Oct 2026): no body, `null`, or a `name`
    // that is not a string used to throw past every check into a 500.
    const raw = await jsonObject(req);
    const body = { ...raw, name: optionalString(raw, "name"), description: optionalString(raw, "description") };
    // The new name is a workspace this caller must be given too (FOL-237): the
    // rename moves the files, shares and secret grants onto it, and whoever's
    // scope already names it would see them. Deploy and import make the same demand.
    if (body.name && body.name !== workspace) {
      assertWorkspaceScope(actor, body.name);
      await assertProjectMoveAccess(tenant, body.name, true);
    }

    const dir = workspaceDir(tenant, workspace);
    if (!fs.existsSync(dir)) {
      return refuse("project not found", 404);
    }

    // Description first: after a rename the old name no longer resolves.
    if (typeof body.description === "string") {
      // Written as YAML and recorded as a revision (core store.ts): a
      // newline in it can no longer add a key past WORKSPACE_PATCHABLE.
      setWorkspaceDescription(tenant, workspace, body.description, { by: await actorOf(req) });
    }
    // Patch the active frontmatter and carry forward any legacy file content
    // when writing AGENTS.md through the revision writer.
    if (WORKSPACE_PATCHABLE.some((k) => k in body)) {
      const active = agentsMdName(dir);
      const before = fs.existsSync(path.join(dir, active)) ? readWorkspaceFile(tenant, workspace, active) : "";
      // Only the keys a workspace's settings may write: a body that also
      // carried an account-only key (concurrency, telemetry, deploy_block)
      // used to pass it through to the workspace's file (Codex review).
      const scoped = Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => (WORKSPACE_PATCHABLE as readonly string[]).includes(k)));
      let current: Record<string, unknown> = {};
      try {
        current = (configMatter(before).data ?? {}) as Record<string, unknown>;
      } catch {
        // unreadable frontmatter: nothing to merge over; the write says so
      }
      const patch = defaultsPatch(scoped, current);
      if ("error" in patch) return refuse(patch.error, 400);
      writeWorkspaceFile(tenant, workspace, "AGENTS.md", patchFrontmatter(before, patch.keys), { by: await actorOf(req), message: `settings: ${Object.keys(patch.keys).join(", ")}` });
    }

    let renamedTo: string | null = null;
    let brokeWebhooks: string[] = [];
    if (body.name && body.name !== workspace) {
      // The pause is kept by name: a rename would quietly release it, so a
      // paused workspace is resumed first, on purpose (Codex review).
      const held = workspacePause(await adminState(tenant), workspace);
      if (held && !held.resumedAt) {
        return refuse(`${workspace} is paused — resume it before renaming it, so the rename does not quietly lift the pause`, 409);
      }
      brokeWebhooks = renameImpact(tenant, workspace).webhookFlows;
      // A name taken is refused before the vault is touched: moving the
      // grants onto it would hand them to the workspace that has it.
      if (fs.existsSync(workspaceDir(tenant, body.name))) {
        return refuse(`project ${body.name} already exists`, 409);
      }
      // The account secrets limited to it move to the new name BEFORE the
      // folder does (30 Oct 2026), so the old name is never left granted
      // for whoever takes it next; a vault that cannot be updated stops the
      // rename. Until the folder moves, runs starting under the old name
      // find those secrets not set: closed, never open.
      secretsLetGo(tenant, workspace, body.name, "Nothing was renamed");
      // Connected apps given it by name lose it (FOL-682): the old name is
      // never left granted for whoever takes it next. Fail closed — a rename
      // that then fails leaves the apps without it; the person reconnects.
      await forgetWorkspaceInGrants(tenant, workspace);
      const to = body.name;
      try {
        // Its conversations' messages move in the same step as the folder,
        // under the lock every send to it takes (19 Nov 2026): the folder
        // failing to move rolls them back, and no other project sees them
        // before it has moved.
        // Both names held (sorted, as every holder takes them): no service account is made under the new one
        // while the folder may still go back (Codex r6).
        await renameWorkspaceSessionMessages(tenant, workspace, to, () => holdingProjectsForSubscriptions(tenant, [workspace, to], async () => {
        // Account webhook subscriptions that name it, and their waiting
        // deliveries, follow first (FOL-683): a failure stops the rename
        // while the old name is still this project's, and a later failure
        // puts them back, so a new project given the old name is never heard
        // by this one's receivers.
        const subscriptionsUndo = await retargetSubscriptionWorkspaces(tenant, workspace, to);
        try {
        // The history follows the name (8 Nov 2026), or the rename is refused.
        await renameWorkspaceAsync(tenant, workspace, to);
        // Its stored files and public links follow it (30 Oct 2026); they are
        // kept by name, and used to stay behind for whoever took the old one.
        // A store that cannot be moved puts the folder back, so the workspace
        // and its files never end up under two names.
        // Its service accounts move with the folder, under the project's lock (In/Out S2): with a database in
        // the same transaction as its messages (platform session-messages); on files here, inside the same
        // put-back as its storage, so a failure leaves folder and accounts under the old name (Codex r4, r5).
        let accountsMoved = false;
        try {
          if (!databaseEnabled()) {
            await retargetServiceAccounts(tenant, workspace, to);
            accountsMoved = true;
          }
          await moveWorkspaceStorage(tenant, workspace, to);
        } catch (err) {
          if (accountsMoved) await retargetServiceAccounts(tenant, to, workspace);
          await renameWorkspaceAsync(tenant, to, workspace);
          throw err;
        }
        } catch (err) {
          // Only when the folder is (still, or back) under the old name, as
          // the disk says — a move that threw after moving counts as moved:
          // a folder left at the new one keeps its subscriptions with it.
          if (fs.existsSync(workspaceDir(tenant, workspace)))
          await restoreSubscriptionWorkspaces(tenant, workspace, subscriptionsUndo).catch((e) =>
            opsError("webhooks.restore_failed", e, { tenant, workspace, to, subscriptions: subscriptionsUndo.subs.map((u) => u.id) }),
          );
          throw err;
        }
        }));
      } catch (err) {
        // The folder kept its name: so do its grants. Best effort — the
        // rename's own error is the one reported; if the vault refuses this
        // too, the grants sit on the unused new name until it is retried.
        try {
          retargetSecretWorkspaces(tenant, body.name, workspace);
        } catch {
          /* reported below as the rename's failure */
        }
        throw err;
      }
      await moveWorkspaceShares(tenant, workspace, body.name);
      // And again: a limit naming the old name saved while it still existed.
      secretsLetGo(tenant, workspace, body.name, `${workspace} was renamed to ${body.name}`);
      await forgetWorkspaceInGrants(tenant, workspace);
      await forgetWorkspaceInPeopleAndKeys(tenant, workspace, body.name, actor.name);
      renamedTo = body.name;
    }

    return NextResponse.json({
      ok: true,
      name: renamedTo ?? workspace,
      renamed: renamedTo !== null,
      defaults: defaultsOf(readAgentsMdKeys(workspaceDir(tenant, renamedTo ?? workspace))),
      /** Webhook URLs that stopped working. Re-copy them from each flow. */
      brokeWebhooks,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Keys and members that name a project by name stop naming it (FOL-237), as
 *  connected apps and webhook subscriptions do: after a delete a new project
 *  of that name is nobody's but its maker's. On a rename they follow the new
 *  name. Fails loud, as a delete's other sweeps do: the person tries again. */
async function forgetWorkspaceInPeopleAndKeys(tenant: string, workspace: string, to: string | null, by: string): Promise<void> {
  // Its service accounts (In/Out S2) move or end with the folder itself, under
  // the project's lock (the handlers above), never by name afterwards (Codex r4).
  await retargetKeyWorkspaces(tenant, workspace, to);
  await retargetMemberWorkspaces(tenant, workspace, to, by);
}
