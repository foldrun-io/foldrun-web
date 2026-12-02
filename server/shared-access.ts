// Who may watch a project's shared session, and who still may (FOL-690,
// Codex r1, r2). The stream is a person's: a dashboard sign-in (never a
// support view, never a session made for another audience such as the
// operator console's) or their own `foldrun login` key — the same rule as the
// invite routes (server/invite-reach.ts assertDashboardSession). And while it
// is open, the viewer must still be a member whose project scope includes the
// project, in the same stay in the account, through a credential still live:
// their browser session (not revoked, not expired) or their key (not revoked,
// expired or deleted, still theirs). One targeted query per viewer, project
// and credential per streamCheckMs (the person's row in that account, their session or key),
// never a read of the whole people directory; an answer is used for at most
// streamCheckMs from the moment it was read.

import type { NextRequest } from "next/server";
import { requirePerson } from "@/server/api";
import { assertDashboardSession } from "@/server/invite-reach";
import { keyExpired, listApiKeys, type Actor } from "@/server/auth";
import { listMembers } from "@/server/users";
import { databaseEnabled, db } from "@/platform/db";

let checkMs = 10_000;
/** How long one answer about a viewer is good for: the stream asks again once it is older. */
export const streamCheckMs = () => checkMs;

/** For tests: check more often (null: the real 10 s). */
export function setStreamCheckMsForTests(ms: number | null): void {
  checkMs = ms ?? 10_000;
  answers.clear();
}

/** The person the stream is for: refused as GET …/shared-agent refuses, and also a support view or another audience's session. */
export async function requireStreamReader(req: NextRequest): Promise<{ tenant: string; actor: Actor }> {
  const who = await requirePerson(req, "workspace:read", { cliLogin: true });
  await assertDashboardSession(req, who.actor);
  return who;
}

/** An answer, and when it was read (what the stream's own clock starts from, not when it was handed out). */
export type Access = { ok: boolean; at: number };

const answers = new Map<string, { at: number; read: Promise<Access> }>();

const credentialKey = (actor: Actor) => {
  const c = actor.credential;
  const key = actor.via?.cliLoginKey ?? (c && "key" in c ? c.key : undefined);
  if (key) return `k:${key}`;
  if (c && "session" in c) return `s:${c.session}`;
  if (c && "fingerprint" in c) return `f:${c.fingerprint}:${c.until ?? ""}`;
  return "none";
};

/**
 * Is this viewer still allowed to read this project? From an answer read at
 * most streamCheckMs ago (`fresh`: read now, whatever is kept). One query per
 * viewer and credential per period, coalesced across their streams.
 */
export function stillReader(tenant: string, workspace: string, actor: Actor, fresh = false): Promise<Access> {
  // Per project: the answer is about this project's scope (review r3).
  const k = `${tenant}\u0000${workspace}\u0000${actor.id}\u0000${credentialKey(actor)}`;
  const hit = answers.get(k);
  if (!fresh && hit && Date.now() - hit.at < checkMs) return hit.read;
  const at = Date.now();
  const read = readAccess(tenant, actor).then((m) => ({ ok: m !== null && (m.scope === null || m.scope.includes(workspace)), at }));
  answers.set(k, { at, read });
  read.catch(() => answers.delete(k));
  if (answers.size > 20_000) answers.delete(answers.keys().next().value as string);
  return read;
}

/** The viewer's scope in this account when every check holds, else null. */
async function readAccess(tenant: string, actor: Actor): Promise<{ scope: string[] | null } | null> {
  const c = actor.credential;
  const key = actor.via?.cliLoginKey ?? (c && "key" in c ? c.key : undefined);
  const session = c && "session" in c ? c.session : null;
  const pool = databaseEnabled() ? db() : null;
  if (!pool) return readAccessFiles(tenant, actor, key);
  // The person's stay in this account (their first account's row, or a membership), and their credential: one query.
  const r = (
    await pool.query<{ owner: boolean; workspaces: string[] | null; stay: string | null; session_live: boolean | null; key_live: boolean | null }>(
      `WITH p AS (
         SELECT u.owner, u.workspaces, NULL::text AS stay, u.email FROM users u WHERE u.id = $2 AND u.tenant = $1
         UNION ALL
         SELECT m.owner, m.workspaces, m.id AS stay, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = $2 AND m.tenant = $1
       )
       SELECT p.owner, p.workspaces, p.stay,
              EXISTS (SELECT 1 FROM sessions s WHERE s.id = $3 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()) AS session_live,
              EXISTS (SELECT 1 FROM api_keys k WHERE k.id = $4 AND k.tenant = $1 AND k.revoked_at IS NULL AND k.deleted_at IS NULL
                        AND (k.expires_at IS NULL OR k.expires_at > now()) AND lower(coalesce(k.created_by, '')) = lower(p.email)) AS key_live
         FROM p LIMIT 1`,
      [tenant, actor.id, session, key ?? null],
    )
  ).rows[0];
  if (!r) return null;
  // A request read in one stay is nobody's in a later one (removed and invited again).
  if (c?.stay !== undefined && (r.stay ?? null) !== c.stay) return null;
  if (key) {
    if (!r.key_live) return null;
  } else if (session) {
    if (!r.session_live) return null;
  } else if (c && "fingerprint" in c) {
    if (c.until !== undefined && c.until <= Date.now()) return null;
  } else return null;
  return { scope: r.owner ? null : (r.workspaces ?? null) };
}

/** Without the platform's database (one machine, files): the members and keys files, as the rest of this install reads them. */
async function readAccessFiles(tenant: string, actor: Actor, key: string | undefined): Promise<{ scope: string[] | null } | null> {
  const m = (await listMembers(tenant)).find((x) => x.id === actor.id);
  if (!m) return null;
  if (key) {
    const k = (await listApiKeys(tenant)).find((x) => x.id === key);
    if (!k || k.revokedAt || keyExpired(k)) return null;
  }
  return { scope: m.owner ? null : m.workspaces };
}
