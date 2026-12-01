// A project's sessions, local and cloud, as one list (FOL-461; foldrun-infra
// docs/session-messaging-plan.md design 8): the sessions clients registered
// (a turn on a person's own computer makes no run, so this is how a laptop's
// session is seen) merged with the run-backed conversations core lists. GET
// /v1/workspaces/<ws>/sessions answers it; the Runs page's Conversations
// panel draws it.

import { listSessions, sessionNames, contextKey, SESSIONS_LIMIT, type SessionSummary } from "@/lib/conversation";
import { heartbeatLive, listRegisteredSessions, ownersKept, ownersOf, sameRegistration, sessionClosed, type Place, type SessionOwnerRow } from "@/platform/session-owners";

export interface ProjectSession extends Omit<SessionSummary, "lastStatus" | "lastRun"> {
  /** Absent for a registered session with no run yet (a type change would break callers). */
  lastStatus?: string;
  lastRun?: string;
  /** Whose it is (their name); null for a legacy one. */
  owner: string | null;
  /** Is it the caller's? */
  mine: boolean;
  /** Where it runs, as its client last said: shown, never trusted. */
  place: Place | null;
  /** A heartbeat in the last 30 seconds. */
  live: boolean;
  seenAt: string | null;
  /** Used before sessions had owners: nobody's, nothing it says is verified. */
  legacy?: true;
}

/** `me`: the caller's owner string (server/session-owner.ts principalOf), or null when it has none. */
export async function projectSessions(tenant: string, workspace: string, limit: number, me: string | null): Promise<ProjectSession[]> {
  // Every run-backed conversation the store lists, cut only after the merge: a session a heartbeat
  // brings to the top keeps its turns even when its last run is older than the first `limit` (Codex review).
  const runBacked = listSessions(tenant, workspace, SESSIONS_LIMIT);
  const registered = await listRegisteredSessions(tenant, workspace, limit);
  const rows = new Map<string, SessionOwnerRow>(registered.map((r) => [r.context, r]));
  for (const [id, r] of await ownersOf(tenant, workspace, runBacked.filter((s) => !rows.has(s.context)).map((s) => s.context))) rows.set(id, r);
  // No database (a laptop install): nothing is registered, so nothing is "from before".
  const kept = ownersKept();
  const who = (row: SessionOwnerRow | undefined) =>
    row
      ? { owner: row.ownerName, mine: me !== null && row.owner === me, place: row.place, live: heartbeatLive(row), seenAt: row.seenAt }
      : { ...(kept ? { legacy: true as const } : {}), owner: null, mine: false, place: null, live: false, seenAt: null };
  const names = sessionNames(tenant, workspace);
  const seen = new Set(runBacked.map((s) => s.context));
  // A registered session whose last turn is older than what the store listed: its own turns, looked up
  // by id, so a live session never shows 0 turns because others were used since (Codex review).
  const unlisted = registered.filter((r) => !seen.has(r.context)).map((r) => r.context);
  const older = new Map(listSessions(tenant, workspace, SESSIONS_LIMIT, unlisted).map((s) => [s.context, s]));
  // A turn's summary can quote what another session told it: its owner's to read (design 1).
  // Its last turn started under a registration that is no longer the row: no one's (Codex round 32 #2). The tag itself
  // is not part of the answer.
  const shownTo = <T extends { mine: boolean; lastSummary: string | null; lastReg?: string }>(row: SessionOwnerRow | undefined, shown: T): T => {
    const { lastReg, ...rest } = shown;
    return (row && !shown.mine) || !sameRegistration({ reg: lastReg }, row) ? ({ ...rest, lastSummary: null } as T) : (rest as T);
  };
  const merged: ProjectSession[] = [
    // A session a project's delete closed (its removal failed, Codex round 31 #7) is no one's and not listed.
    ...runBacked
      .filter((s) => !(rows.get(s.context) && sessionClosed(rows.get(s.context)!)))
      .map((s) => {
      const row = rows.get(s.context);
      return shownTo(row, { ...s, ...who(row) });
    }),
    ...registered
      .filter((r) => !seen.has(r.context))
      .map((r) => {
        const had = older.get(r.context);
        if (had) return shownTo(r, { ...had, ...who(r) });
        return {
          context: r.context,
          name: names.get(contextKey(r.context))?.name ?? null,
          turns: 0,
          agent: null,
          lastAt: r.seenAt,
          startedBy: r.ownerName,
          lastSummary: null,
          ...who(r),
        };
      }),
  ];
  // Live first, then the most recently used or seen.
  const at = (s: ProjectSession) => (s.seenAt && s.seenAt > s.lastAt ? s.seenAt : s.lastAt);
  merged.sort((a, b) => Number(b.live) - Number(a.live) || at(b).localeCompare(at(a)));
  return merged.slice(0, limit);
}
