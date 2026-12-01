// The project's shared coding agent, as the routes serve it (FOL-550): the
// platform's state (@/platform/shared-agent) plus what only this side knows —
// who a member is now, how a run is read and stopped, a person's name.

import fs from "node:fs";
import { isOneSegment, readRun, workspaceDir, type RunRecord } from "@/lib/store";
import { ApiError, payerOf, refuse, refuseWith, requireCaller } from "@/server/api";
import { SharedAgentBusy, SharedAgentUnavailable, SharedRequestReused, SharedRevisionStale } from "@/platform/shared-agent";
import { runResult } from "@/lib/runner";
import { can } from "@/platform/permissions";
import { stopRun } from "@/platform/queue";
import { finishSharedTurns, readSharedAgent, sharedTurnOfRun, type SharedAgentState, type SharedTurn } from "@/platform/shared-agent";
import { allowedWorkspaces, findMember, roleOfUser } from "@/server/users";
import { opsError } from "@/lib/ops-log";

/** The agent a shared turn runs: the project's coding agent, the one koder's cloud turns run. */
export const SHARED_AGENT_NAME = "coder";

/** Is this person an editor (or above) of this project now? */
export async function editorOf(tenant: string, workspace: string, userId: string): Promise<boolean> {
  const role = await roleOfUser(tenant, userId);
  if (!role || !can(role, "run:start")) return false;
  const scope = await allowedWorkspaces(tenant, userId);
  return scope === null || scope.includes(workspace);
}

/** A run as the shared agent's finish reads it. */
export function sharedRunView(run: RunRecord | null): { status: string; answer: string | null; stopped: boolean } | null {
  if (!run) return null;
  const stopped = run.status === "failed" && run.stopRequested === true;
  return { status: run.status, answer: runResult(run), stopped };
}

/** Finish the turn holding the agent if its run has ended (exactly once; platform shared-agent.ts). */
export async function finishShared(tenant: string, workspace: string): Promise<void> {
  await finishSharedTurns(tenant, workspace, {
    run: (runId) => sharedRunView(readRun(tenant, workspace, runId)),
    stillEditor: (author) => editorOf(tenant, workspace, author),
    stop: async (runId) => {
      try {
        stopRun(tenant, workspace, runId);
      } catch (err) {
        opsError("shared_agent.stop_failed", err, { tenant, workspace, runId });
      }
    },
  });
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

/** What a member is shown: the same history for everyone, each turn named by its author's name; `mine` marks the reader's own. */
export interface SharedAgentView {
  revision: number;
  /** The shared code's snapshot id, when there is code. */
  snapshot: string | null;
  busy: { turn: string; runId: string; by: string; since: string; mine: boolean } | null;
  turns: SharedTurnView[];
}

export async function sharedView(tenant: string, state: SharedAgentState, reader: string): Promise<SharedAgentView> {
  const cache = new Map<string, string>();
  const turns: SharedTurnView[] = [];
  for (const t of state.turns) {
    const { author, ...rest } = t;
    turns.push({ ...rest, by: await nameOf(tenant, author, cache), mine: author === reader });
  }
  const busy = state.busy
    ? { turn: state.busy.turn, runId: state.busy.runId, by: await nameOf(tenant, state.busy.author, cache), since: state.busy.since, mine: state.busy.author === reader }
    : null;
  return { revision: state.revision, snapshot: state.snapshot, busy, turns };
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
    return refuseWith(`${by} is running a turn of the shared agent — wait for it to finish, then send again`, 409, { code: "busy", busy: { by, since: err.busy.since, runId: err.busy.runId } });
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
