// The project's shared coding agent, as the routes serve it (FOL-550): the
// platform's state (@/platform/shared-agent) plus what only this side knows —
// who a member is now, how a run is read and stopped, a person's name.

import fs from "node:fs";
import { isOneSegment, readRun, workspaceDir } from "@/lib/store";
import { ApiError, payerOf, refuse, refuseWith, requireCaller } from "@/server/api";
import { SharedAgentBusy, SharedAgentUnavailable, SharedClaimLost, SharedQueueFull, SharedRequestReused, SharedRevisionStale, SharedTurnNotWaiting, SharedTurnNotYours } from "@/platform/shared-agent";
import { can } from "@/platform/permissions";
import { finishSharedTurns, platformSharedFinisher, readSharedAgent, sharedOverview, sharedTurnOfRun, SHARED_AGENT_NAME, type SharedAgentState, type SharedTurn } from "@/platform/shared-agent";
import { findMember, readReachOf } from "@/server/users";

/** The agent a shared turn runs (platform shared-agent.ts): the project's coding agent, the one koder's cloud turns run. */
export { SHARED_AGENT_NAME };

/**
 * Finish the turn holding the agent if its run has ended (exactly once), and start the next waiting turn if the agent
 * is free (once): the platform's one finisher, the same the worker uses (platform shared-agent.ts).
 */
export async function finishShared(tenant: string, workspace: string): Promise<void> {
  await finishSharedTurns(tenant, workspace, await platformSharedFinisher(tenant, workspace));
}

/** A member as the history names them: their name if they gave one, else their email. Never their id. */
async function nameOf(tenant: string, id: string, cache: Map<string, string>): Promise<string> {
  const known = cache.get(id);
  if (known !== undefined) return known;
  const u = id ? await findMember(tenant, { id }).catch(() => null) : null;
  const name = u ? [u.firstName, u.lastName].filter((x) => x && String(x).trim()).join(" ").trim() || u.email : "a former member";
  cache.set(id, name);
  return name;
}

export type SharedTurnView = Omit<SharedTurn, "author"> & { by: string; mine: boolean };

/** A turn waiting for the agent (FOL-690), as every member sees it; the next one first. */
export interface SharedWaitingView {
  turn: string;
  by: string;
  mine: boolean;
  prompt: string | null;
  at: string;
}

/** What a member is shown: the same history for everyone, each turn named by its author's name; `mine` marks the reader's own. */
export interface SharedAgentView {
  revision: number;
  /** The shared code's snapshot id, when there is code. */
  snapshot: string | null;
  busy: { turn: string; runId: string; by: string; since: string; mine: boolean } | null;
  turns: SharedTurnView[];
  /** The turns waiting for the running one to end, next first (their rows are in `turns` too, status "waiting"). */
  waiting: SharedWaitingView[];
  /** Who has joined the shared session, first first (FOL-688): every member is told "<name> joined". */
  members: SharedJoinView[];
}

/** One person's join of the shared session, as every member sees it: a name, never an id. */
export interface SharedJoinView {
  by: string;
  mine: boolean;
  at: string;
}

/** The state as `reader` sees it. `cache` keeps names between calls (the stream's hub keeps one for its life). */
export async function sharedView(tenant: string, state: SharedAgentState, reader: string, cache = new Map<string, string>()): Promise<SharedAgentView> {
  const turns: SharedTurnView[] = [];
  for (const t of state.turns) {
    const { author, ...rest } = t;
    turns.push({ ...rest, by: await nameOf(tenant, author, cache), mine: author === reader });
  }
  const busy = state.busy
    ? { turn: state.busy.turn, runId: state.busy.runId, by: await nameOf(tenant, state.busy.author, cache), since: state.busy.since, mine: state.busy.author === reader }
    : null;
  const waiting: SharedWaitingView[] = [];
  for (const w of state.waiting) waiting.push({ turn: w.id, by: await nameOf(tenant, w.author, cache), mine: w.author === reader, prompt: w.prompt, at: w.at });
  const members: SharedJoinView[] = [];
  for (const m of state.members ?? []) members.push({ by: await nameOf(tenant, m.author, cache), mine: m.author === reader, at: m.joinedAt });
  return { revision: state.revision, snapshot: state.snapshot, busy, turns, waiting, members };
}

/** One shared session in a person's overview (GET /v1/me/shared, FOL-688): names, never ids. */
export interface SharedOverviewView {
  team: string;
  project: string;
  /** The team the asking credential is for: open it here; any other team needs a switch (the dashboard) or its own sign-in (koder). */
  current: boolean;
  revision: number;
  /** Who is running a turn now. */
  busy: { by: string; mine: boolean } | null;
  lastAt: string | null;
  joinedAt: string | null;
  seenAt: string | null;
  /** What others did after the person last looked: turns sent and ended, revisions published, joins. */
  unseen: number;
  /** Who did it, the most recent first (at most five). */
  unseenBy: string[];
}

/**
 * Every shared session this person can read now, in every team they are in (FOL-688), with what others did since
 * they last looked. Their teams and projects are read from the people list now (role and project scope there, as
 * standingOf reads them), never from the asking credential: a `foldrun login` key of one team lists the others the
 * same person belongs to, as the dashboard's account menu does.
 */
export async function sharedOverviewFor(userId: string, currentTenant: string): Promise<SharedOverviewView[]> {
  const rows = await sharedOverview(userId, await readReachOf(userId));
  const caches = new Map<string, Map<string, string>>();
  const cacheOf = (t: string) => caches.get(t) ?? caches.set(t, new Map()).get(t)!;
  const out: SharedOverviewView[] = [];
  for (const r of rows) {
    // A project whose folder is gone (deleted while the rows were being swept) is not offered.
    if (!isOneSegment(r.workspace) || !fs.existsSync(workspaceDir(r.tenant, r.workspace))) continue;
    const cache = cacheOf(r.tenant);
    const unseenBy: string[] = [];
    for (const id of r.unseenBy) unseenBy.push(await nameOf(r.tenant, id, cache));
    out.push({
      team: r.tenant,
      project: r.workspace,
      current: r.tenant === currentTenant,
      revision: r.revision,
      busy: r.busyAuthor ? { by: await nameOf(r.tenant, r.busyAuthor, cache), mine: r.busyAuthor === userId } : null,
      lastAt: r.lastAt,
      joinedAt: r.joinedAt,
      seenAt: r.seenAt,
      unseen: r.unseen,
      unseenBy,
    });
  }
  return out;
}

/** Finish what has ended, then read: what every route answers with. */
export async function currentShared(tenant: string, workspace: string, reader: string, limit?: number): Promise<SharedAgentView> {
  await finishShared(tenant, workspace);
  return sharedView(tenant, await readSharedAgent(tenant, workspace, limit), reader);
}

/** The project named in the path, which must exist. */
export function projectOf(workspace: string, tenant: string): void {
  if (!isOneSegment(workspace) || !fs.existsSync(workspaceDir(tenant, workspace))) throw new ApiError(`no project ${workspace}`, 404);
}

/** Refusals every shared-agent route answers the same way; null for any other error. */
export async function sharedRefusal(tenant: string, err: unknown): Promise<Response | null> {
  if (err instanceof SharedAgentUnavailable) return refuse(err.message, 503);
  if (err instanceof SharedRequestReused) return refuseWith(err.message, 409, { code: "request_reused", turn: err.turn });
  if (err instanceof SharedRevisionStale) return refuseWith(err.message, 409, { code: "stale", current: err.current });
  if (err instanceof SharedAgentBusy) {
    const by = err.busy.author ? await nameOf(tenant, err.busy.author, new Map()) : "someone";
    // Only turns waiting (none running this moment): they go first, so nothing is published under them.
    if (!err.busy.runId) return refuseWith(`turns of the shared agent are waiting (${by}'s is next) — publish once they have run`, 409, { code: "busy", busy: { by, since: err.busy.since, runId: null }, waiting: err.waiting });
    return refuseWith(`${by} is running a turn of the shared agent — wait for it to finish, then send again`, 409, { code: "busy", busy: { by, since: err.busy.since, runId: err.busy.runId }, waiting: err.waiting });
  }
  // The start lost its claim at the moment its run would have been made: nothing was started (Codex r1).
  if (err instanceof SharedClaimLost) return refuseWith(err.message, 409, { code: "not_started" });
  if (err instanceof SharedQueueFull) return refuseWith(err.message, 409, { code: "queue_full", scope: err.scope, limit: err.limit });
  if (err instanceof SharedTurnNotWaiting) return refuseWith(err.message, err.status === null ? 404 : 409, { code: err.status === null ? "no_turn" : "not_waiting", ...(err.status ? { status: err.status } : {}) });
  if (err instanceof SharedTurnNotYours) {
    const by = await nameOf(tenant, err.author, new Map());
    return refuseWith(`${by} sent this waiting turn — only they or an admin of the project can take it back`, 403, { code: "not_yours" });
  }
  return null;
}

/** What a generic run route says about a shared-agent turn it will not act on or show. */
export const SHARED_RUN_WRITE =
  "a turn of the project's shared agent is not steered, answered, approved or re-run here — take the next turn (POST …/shared-agent), or stop it (POST …/shared-agent/stop)";
export const SHARED_RUN_READ =
  "a turn of the project's shared agent is read through GET …/shared-agent (its prompt, answer and revision) — the run itself only by an admin of the project";

/**
 * The generic run routes and a shared-agent turn (FOL-550): a write (steer,
 * answer, approve, re-run, promote) is refused for everyone; a read shows the
 * run only to an admin of the project, so no member reads more of it through
 * a side door than the published history every member reads. Null when the
 * route may go on.
 */
export async function sharedRunRefusal(req: import("next/server").NextRequest, run: { context?: { shared?: true } } | null | undefined, opts: { write?: boolean; actor?: { role: Parameters<typeof can>[0] } } = {}): Promise<Response | null> {
  if (run?.context?.shared !== true) return null;
  if (opts.write) return refuse(SHARED_RUN_WRITE, 409);
  const role = opts.actor?.role ?? (await requireCaller(req)).actor.role;
  return can(role, "workspace:manage") ? null : refuse(SHARED_RUN_READ, 403);
}

/** What a refused stop of someone else's shared turn says. */
export const SHARED_STOP_REFUSED = "this turn of the shared agent was started by someone else — only they or an admin of the project can stop it";

/**
 * May this caller stop this run? Any run that is not a shared-agent turn: yes
 * (the route's own permission decides). A shared turn: its starter, or an
 * admin of the project — never another editor (FOL-550), on every door that
 * stops a run (…/stop, …/runs/bulk).
 */
export async function mayStopRun(tenant: string, workspace: string, runId: string, actor: Parameters<typeof payerOf>[1] & { role: Parameters<typeof can>[0]; kind: string; id: string }): Promise<boolean> {
  if (readRun(tenant, workspace, runId)?.context?.shared !== true) return true;
  if (can(actor.role, "workspace:manage")) return true;
  const turn = await sharedTurnOfRun(tenant, workspace, runId);
  const person = actor.kind === "user" ? actor.id : await payerOf(tenant, actor);
  return Boolean(turn && person && turn.author === person);
}
