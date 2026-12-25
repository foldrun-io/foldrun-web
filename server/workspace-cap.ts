// The hosted plan's workspace count — one check for every door a new
// workspace comes through: POST /v1/projects, …/import of a workspace
// package, and …/deploy to a name that does not exist yet (30 Oct 2026:
// deploy had none, so an editor could deploy past the plan's cap).
//
// Checked only for a NEW workspace — pushing to an existing one must never
// bounce off the limit, or a deploy to workspace N becomes an outage the
// moment the plan shrinks. The plan the platform's operator set for this
// customer first, else the install-wide default. A plan is a hosted concept:
// the `self-hosted` edition has no workspace cap however
// FOLDRUN_PLAN_WORKSPACES is set, because there is no plan.

import fs from "node:fs";
import { syncFromHeads } from "@/lib/workspace-revisions";
import { withSourceLock } from "@/lib/source-lock";
import { listWorkspaceNames, workspaceDir } from "@/lib/store";
import { platform } from "@/lib/platform";
import { billing } from "@/platform/billing";
import { settingText } from "@/platform/settings";
import { databaseEnabled, db, withNamedLock } from "@/platform/db";
import { assertProjectMoveAccess, projectMoveNames } from "@/platform/project-move-fence";
import { PlanLimitRefused, allowedOf, countHasRoom, enforcedLimits, limitsSwitchedOn } from "@/platform/plan-limits";

/** How many workspaces the account may have, or null for no limit. */
export function workspaceCap(plan: { name?: string; workspaces?: number } | null, fallback: number): number | null {
  const cap = plan?.workspaces ?? (plan?.name ? undefined : fallback);
  return cap === undefined || !Number.isFinite(cap) || cap <= 0 ? null : cap;
}

/** The refusal in words: an organization on no plan is not told of one. */
export const capSaid = (cap: number, plan?: string): string => {
  const projects = `${cap} project${cap === 1 ? "" : "s"}`;
  return plan ? `this plan includes ${projects} — delete one or upgrade` : `your organization may have ${projects} — delete one to make room`;
};

/** The 402 message when making `name` would go past the plan's workspace
 *  count, or null when it may be made (or already exists). */
export async function workspaceCapRefusal(tenant: string, name: string): Promise<string | null> {
  if (platform.edition() !== "hosted") return null;
  // Plan limits on (FOL-713 step 6): the plan's `projects` replaces this
  // count, checked under a lock by withProjectRoom where the project is made.
  if (await limitsSwitchedOn(tenant)) return null;
  // A NAMED plan with no workspace count (Pro, Scale) has none: the count is
  // left out of its levers, and `?? default` read that as "no plan" and
  // capped every unlimited plan at the install-wide default (14 Nov 2026:
  // cloudhost on Pro refused a 4th workspace). The default stays for an
  // account with no plan, or with operator levers but no plan name.
  const plan = await billing().plan(tenant);
  const cap = workspaceCap(plan, Number(settingText("FOLDRUN_PLAN_WORKSPACES")));
  if (cap === null) return null;
  const existing = await projectNames(tenant);
  if (existing.has(name) || existing.size < cap) return null;
  return capSaid(cap, plan?.name);
}

/**
 * Make a project only while the plan has room for it (FOL-713 step 6): the
 * account's projects are counted and `make` runs under one lock per account
 * (install-wide with a database), so two creates at the last slot cannot
 * both land. A name that exists already is never refused (a deploy to
 * project N must not become an outage when the plan shrinks), and with plan
 * limits off, or no plans, `make` just runs. `make` is the synchronous write
 * that makes the folder (saveWorkspace, deployWorkspace, applyImport).
 */
export async function withProjectRoom<T>(tenant: string, name: string, make: () => T | Promise<T>): Promise<T> {
  return withProjectLock(tenant, async (room) => {
    await freshenProjectCreation(tenant, name);
    // A project another pod made and committed is not new either: counting
    // it as one would refuse its own name at the last slot (Codex r2 #3).
    if (!fs.existsSync(workspaceDir(tenant, name)) && !room.names.has(name)) room.assertRoom();
    return make();
  });
}

export async function freshenProjectCreation(tenant: string, name: string) {
  if (await assertProjectMoveAccess(tenant, name, true, true) === "recreate_source") await syncFromHeads(tenant, name);
}

/** The project lock itself, for a caller that decides inside it whether it
 *  makes a project at all (sign-up's first `home`): `names` the account's
 *  projects now, `assertRoom` throws plan_limit when one more is too many. */
export async function withProjectLock<T>(tenant: string, fn: (room: { names: Set<string>; assertRoom: () => void }) => T | Promise<T>): Promise<T> {
  const go = async () => {
    const hosted = platform.edition() === "hosted";
    const limits = hosted ? await enforcedLimits(tenant, { fresh: true }) : null;
    const names = await projectNames(tenant);
    const legacy = hosted && !limits && !await limitsSwitchedOn(tenant);
    const plan = legacy ? await billing().plan(tenant) : null;
    const cap = legacy ? workspaceCap(plan, Number(settingText("FOLDRUN_PLAN_WORKSPACES"))) : null;
    return fn({ names, assertRoom: () => {
      if (limits && !countHasRoom(allowedOf(limits, "projects"), names.size)) throw new PlanLimitRefused(limits, "projects", null, { needed: names.size + 1 });
      if (cap !== null && names.size >= cap) {
        throw Object.assign(new Error(capSaid(cap, plan?.name)), { status: 402, code: "plan_limit" });
      }
    } });
  };
  return databaseEnabled() ? withNamedLock(`plan:projects:${tenant}`, go, 30_000) : go();
}

export async function withMoveProjectLocks<T>(
  source: string, project: string, target: string, targetProject: string, fn: () => Promise<T>,
) {
  const [first, second] = source < target ? [[source, project], [target, targetProject]] : [[target, targetProject], [source, project]];
  const move = { ownershipChange: true };
  return withSourceLock(first[0], first[1], () => withSourceLock(second[0], second[1],
    () => withProjectLock(first[0], () => withProjectLock(second[0], fn)), move), move);
}

/** The account's projects as a plan counts them: this pod's folders, and
 *  every project whose source head the database holds, so one another pod
 *  made and committed counts before this pod mirrors it (Codex r1 #3). */
export async function projectNames(tenant: string, bothLayouts = false, ignoringMove?: string): Promise<Set<string>> {
  const names = new Set(listWorkspaceNames(tenant, bothLayouts));
  const pool = databaseEnabled() ? db() : null;
  if (pool) {
    // Not the account's shelf ("@library", core data-import.ts SHELF): it is
    // kept as a head of its own and is no project (Codex code r2 #1).
    const r = await pool.query<{ workspace: string }>("SELECT DISTINCT workspace FROM workspace_heads WHERE tenant = $1 AND scope = 'workspace' AND workspace NOT LIKE '@%'", [tenant]);
    for (const row of r.rows) names.add(row.workspace);
    const { reserved, retired } = await projectMoveNames(tenant, ignoringMove);
    for (const name of retired) names.delete(name);
    for (const name of reserved) names.add(name);
  }
  return names;
}
