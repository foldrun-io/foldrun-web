// Who may watch a project's shared session, and who still may (FOL-690,
// Codex r1). The stream is a person's: a dashboard sign-in (never a support
// view, never a session made for another audience such as the operator
// console's) or their own `foldrun login` key — the same rule as the invite
// routes (server/invite-reach.ts assertDashboardSession). And while it is
// open, the viewer must still be a member whose project scope includes the
// project, through a key that is still live: checked at most every
// STREAM_CHECK_MS per viewer, from one read of the account's members and keys
// per process per STREAM_CHECK_MS (not one per viewer).

import type { NextRequest } from "next/server";
import { requirePerson } from "@/server/api";
import { assertDashboardSession } from "@/server/invite-reach";
import { keyExpired, listApiKeys, type Actor } from "@/server/auth";
import { listMembers } from "@/server/users";

let checkMs = 10_000;
/** How often a watching viewer is checked again, and how long one read of an account's team is used. */
export const streamCheckMs = () => checkMs;

/** For tests: check more often (null: the real 10 s). */
export function setStreamCheckMsForTests(ms: number | null): void {
  checkMs = ms ?? 10_000;
  teams.clear();
}

/** The person the stream is for: refused as GET …/shared-agent refuses, and also a support view or another audience's session. */
export async function requireStreamReader(req: NextRequest): Promise<{ tenant: string; actor: Actor }> {
  const who = await requirePerson(req, "workspace:read", { cliLogin: true });
  await assertDashboardSession(req, who.actor);
  return who;
}

type Team = { members: Awaited<ReturnType<typeof listMembers>>; keys: Awaited<ReturnType<typeof listApiKeys>> };
const teams = new Map<string, { at: number; read: Promise<Team> }>();

/** The account's members and keys, read once per check period per process, however many watch. */
function teamOf(tenant: string): Promise<Team> {
  const hit = teams.get(tenant);
  if (hit && Date.now() - hit.at < checkMs) return hit.read;
  const read = Promise.all([listMembers(tenant), listApiKeys(tenant)]).then(([members, keys]) => ({ members, keys }));
  teams.set(tenant, { at: Date.now(), read });
  // A failed read is not kept: the next check reads again.
  read.catch(() => teams.delete(tenant));
  if (teams.size > 5_000) teams.delete(teams.keys().next().value as string);
  return read;
}

/** Is this viewer still a member who may read this project, through a credential still live? */
export async function stillReader(tenant: string, workspace: string, actor: Actor): Promise<boolean> {
  const { members, keys } = await teamOf(tenant);
  const m = members.find((x) => x.id === actor.id);
  if (!m) return false;
  const scope = m.owner ? null : m.workspaces;
  if (scope && !scope.includes(workspace)) return false;
  const key = actor.via?.cliLoginKey;
  if (key) {
    const k = keys.find((x) => x.id === key);
    if (!k || k.revokedAt || keyExpired(k)) return false;
  }
  return true;
}
