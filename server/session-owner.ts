// Who may act as a session (FOL-461; foldrun-infra docs/session-messaging-plan.md
// design 1). A session a client registered has one owner, for good: only that
// owner may send as it, read or take its inbox, read its threads, start,
// rerun, steer, answer or approve its runs, name it or change what it trusts.
// A conversation id nobody registered is legacy: it works as before, but
// nothing said in its name is verified (no place, read as outside).
//
// The owner is a person — signed in, or through their own `foldrun login`
// key, which is them (cliLoginPerson) — or, for a key made by hand, that key.

import { cookies } from "next/headers";
import { ApiError, cliLoginPerson } from "@/server/api";
import { verifySession, SESSION_COOKIE } from "@/server/users";
import type { Actor } from "@/server/auth";
import { can, type Action } from "@/platform/permissions";
import { scopeAllows } from "@/platform/scope";
import { ownerOf, ownersOf, markSessionUsed, sameRegistration, sessionClosed, type SessionOwnerRow } from "@/platform/session-owners";
import { workspaceDir, type RunRecord } from "@/lib/store";
import fs from "node:fs";

/** Is the project still there? Asked by a session write under the project's shared lock (Codex review). */
export const projectStillThere = (tenant: string, workspace: string) => () => fs.existsSync(workspaceDir(tenant, workspace));

/**
 * The owner string a caller registers as, and the name others see. A
 * `foldrun login` key is its person only while that person may still do
 * `need` in `workspace` now (their role and projects today, not the key's
 * when it was made, Codex review): otherwise it is no one's but its own
 * (`stale`), and owns nothing a person registered.
 */
export async function principalOf(tenant: string, actor: Actor, workspace?: string, need: Action = "workspace:read"): Promise<{ owner: string; name: string; stale?: true }> {
  if (actor.kind === "user") return { owner: `user:${actor.id}`, name: actor.name };
  if (actor.origin === "cli-login") {
    const person = await cliLoginPerson(tenant, actor);
    if (person && (workspace === undefined || scopeAllows(person.workspaces, workspace)) && can(person.role, need)) return { owner: `user:${person.id}`, name: person.name };
    return { owner: `key:${actor.id}`, name: actor.name, stale: true };
  }
  return { owner: `key:${actor.id}`, name: actor.name };
}

/** Does the caller own this registered session, for `need` in it? */
export async function owns(tenant: string, workspace: string, actor: Actor, row: SessionOwnerRow, need: Action = "workspace:read"): Promise<boolean> {
  return row.owner === (await principalOf(tenant, actor, workspace, need)).owner;
}

/**
 * Refused when `context` is a registered session and the caller is not its
 * owner. Answers the row (null for a legacy id), so a caller can tell a
 * verified session from a legacy one.
 */
export async function assertSessionOwner(tenant: string, workspace: string, context: string, actor: Actor, doing: string, need: Action = "run:start"): Promise<SessionOwnerRow | null> {
  const row = await ownerOf(tenant, workspace, context);
  if (row && !(await owns(tenant, workspace, actor, row, need))) {
    throw new ApiError(`session ${context} is ${row.ownerName}'s — only they may ${doing}`, 403);
  }
  return row;
}

/**
 * An answer that came back empty from a statement guarded by a registration (platform session-messages.ts RegGuard):
 * was it empty, or was the session not the one the caller was checked on (deleted and made again meanwhile)?
 * The second is a 409 and nothing else is said (FOL-461, Codex). A registration never comes back, so asking after is enough.
 */
export async function assertRegStill(tenant: string, workspace: string, context: string, reg: string | null): Promise<void> {
  if (((await ownerOf(tenant, workspace, context))?.reg ?? null) !== reg) throw new ApiError(`session ${context} changed meanwhile — nothing was read or taken; ask again`, 409);
}

/**
 * About to USE `context` — a turn under it, a message from it: the owner
 * check of assertSessionOwner, and, for an id nobody registered, the mark that
 * makes it legacy for good, under the registration lock (markSessionUsed) so the
 * use and a registration cannot both win.
 */
export async function assertSessionUse(tenant: string, workspace: string, context: string, actor: Actor, doing: string, need: Action = "run:start"): Promise<SessionOwnerRow | null> {
  const row = await markSessionUsed(tenant, workspace, context, projectStillThere(tenant, workspace));
  if (row && !(await owns(tenant, workspace, actor, row, need))) {
    throw new ApiError(`session ${context} is ${row.ownerName}'s — only they may ${doing}`, 403);
  }
  return row;
}

/** The same check for a run that is a turn of a session: its context, if any. */
export async function assertRunOwner(tenant: string, workspace: string, run: Pick<RunRecord, "context"> | null | undefined, actor: Actor, doing: string): Promise<void> {
  const ctx = run?.context;
  if (!ctx || ctx.a2a) return;
  await assertSessionOwner(tenant, workspace, ctx.id, actor, doing);
}

/** Is this run a turn of a session someone registered? Then only its owner decides its gates (FOL-461). */
export async function isOwnedSessionTurn(tenant: string, workspace: string, run: Pick<RunRecord, "context"> | null | undefined): Promise<boolean> {
  const ctx = run?.context;
  if (!ctx || ctx.a2a) return false;
  return !!(await ownerOf(tenant, workspace, ctx.id));
}

/** Stopping a session's turn: its owner, or an admin of the project (design 1's one exception). */
export async function assertRunOwnerOrAdmin(tenant: string, workspace: string, run: Pick<RunRecord, "context"> | null | undefined, actor: Actor, doing: string): Promise<void> {
  if (await isAdminNow(tenant, workspace, actor)) return;
  await assertRunOwner(tenant, workspace, run, actor, doing);
}

/** An admin of this project now: a `foldrun login` key by its person's role and projects today, not the key's (Codex). */
async function isAdminNow(tenant: string, workspace: string, actor: Actor): Promise<boolean> {
  if (!can(actor.role, "workspace:manage") || !scopeAllows(actor.workspaces ?? null, workspace)) return false;
  if (actor.kind !== "key" || actor.origin !== "cli-login") return true;
  const person = await cliLoginPerson(tenant, actor);
  return !!person && scopeAllows(person.workspaces, workspace) && can(person.role, "workspace:manage");
}

/**
 * Should this caller see the session messages' text in this run? Only the
 * session's owner does (design 1); a legacy session is shown as before.
 * Decided once per request: a run's context and that session's owner never
 * change.
 */
export async function sessionTextHidden(tenant: string, workspace: string, run: { context?: RunRecord["context"] } | null | undefined, actor: Actor): Promise<boolean> {
  const ctx = run?.context;
  if (!ctx || ctx.a2a) return false;
  const row = await ownerOf(tenant, workspace, ctx.id);
  // Started under a registration that is no longer the row (gone, closed, made again): no one's (Codex round 32 #2).
  if (!sameRegistration(ctx, row)) return true;
  return !!row && !(await owns(tenant, workspace, actor, row));
}

/**
 * Which of these runs are turns of a registered session that is not the caller's (FOL-461, Codex): their
 * summary is the owner's, as `lastSummary` is in the sessions list. One read for the page.
 */
export async function othersSessionTurns(tenant: string, workspace: string, runs: readonly { id: string; context?: RunRecord["context"] }[], actor: Actor): Promise<Set<string>> {
  const turns = runs.filter((r) => r.context && !r.context.a2a);
  const out = new Set<string>();
  if (!turns.length) return out;
  const rows = await ownersOf(tenant, workspace, turns.map((r) => r.context!.id));
  const me = rows.size ? (await principalOf(tenant, actor, workspace)).owner : null;
  for (const r of turns) {
    const row = rows.get(r.context!.id);
    if (!sameRegistration(r.context, row) || (row && row.owner !== me)) out.add(r.id);
  }
  return out;
}

/** `othersSessionTurns` over runs of several projects (search, the account export): one read per project. */
export async function othersSessionTurnsAcross(tenant: string, runs: readonly { id: string; workspace: string; context?: RunRecord["context"] }[], actor: Actor): Promise<Set<string>> {
  const byWorkspace = new Map<string, { id: string; context?: RunRecord["context"] }[]>();
  for (const r of runs) if (r.context && !r.context.a2a) byWorkspace.set(r.workspace, [...(byWorkspace.get(r.workspace) ?? []), r]);
  const out = new Set<string>();
  for (const [ws, list] of byWorkspace) for (const id of await othersSessionTurns(tenant, ws, list, actor)) out.add(`${ws}/${id}`);
  return out;
}

/**
 * The same answer for a dashboard page, which reads the run itself: the
 * signed-in person must own the session. With no session (a dev install with
 * no sign-in) the page is the owner's, as everywhere in the dashboard.
 */
export async function pageHidesSessionText(tenant: string, workspace: string, run: { context?: RunRecord["context"] }): Promise<boolean> {
  if (!run.context || run.context.a2a) return false;
  const row = await ownerOf(tenant, workspace, run.context.id);
  if (!sameRegistration(run.context, row)) return true;
  if (!row) return false;
  return !(await pageViewerOwns(row));
}

/**
 * Runs as a dashboard list may show them: a turn of a registered session the signed-in person does not own
 * keeps no summary (FOL-461). No sign-in (a dev install) is the owner of all, as everywhere in the dashboard.
 */
export async function pageRunsWithoutOthersSummaries<T extends { id: string; workspace: string; summary?: string | null; context?: RunRecord["context"] }>(tenant: string, runs: T[]): Promise<T[]> {
  const me = await pageViewerOwner();
  const byWorkspace = new Map<string, string[]>();
  for (const r of runs) if (r.context && !r.context.a2a) byWorkspace.set(r.workspace, [...(byWorkspace.get(r.workspace) ?? []), r.context.id]);
  const owners = new Map<string, Map<string, SessionOwnerRow>>();
  for (const [ws, ids] of byWorkspace) owners.set(ws, await ownersOf(tenant, ws, ids));
  return runs.map((r) => {
    const row = r.context && !r.context.a2a ? owners.get(r.workspace)?.get(r.context.id) : undefined;
    // No sign-in (a dev install) owns all but a session a project's delete closed (Codex round 31 #4).
    const hidden = r.context && !r.context.a2a && !sameRegistration(r.context, row);
    return hidden || (row && (sessionClosed(row) || (me !== null && row.owner !== me))) ? { ...r, summary: null } : r;
  });
}

/** Does the person signed in to the dashboard own this session? No sign-in (a dev install) is the owner. */
export async function pageViewerOwns(row: Pick<SessionOwnerRow, "owner">): Promise<boolean> {
  // Closed by a project's delete: no one's, not even a dev install's (Codex round 31 #4).
  if (sessionClosed(row)) return false;
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return true;
  return row.owner === `user:${session.id}`;
}

/** The dashboard viewer's owner string, or null with no sign-in (a dev install). */
export async function pageViewerOwner(): Promise<string | null> {
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  return session ? `user:${session.id}` : null;
}
