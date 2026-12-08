// Sessions as rows, so they can be ended.
//
// They used to be signed statements and nothing else: verifiable by anyone
// holding the install key, forgeable by nobody without it — and revocable by
// no one at all. A stolen cookie stayed valid until it expired, and the only
// kill switch was rotating FOLDRUN_SECRET_KEY, which signs out every person on
// the install. "Sign out my other devices" is table stakes and it needs a row.
//
// The token still carries an HMAC, so a forged id is rejected without touching
// the database. The row decides whether a GENUINE id is still allowed. Both
// checks matter: the signature stops fabrication, the row stops a valid token
// outliving the moment its owner ended it.
//
// TWO FORMATS, on purpose:
//
//   v2.<sessionId>.<expiry>.<hmac>   a row exists; revocable
//   v1.<userId>.<expiry>.<hmac>      the pre-database form; still accepted
//
// v1 is still verified so that deploying this does not sign everybody out, and
// still minted when an install has no database — which is what a self-hoster
// on a laptop gets, and what the platform falls back to if Postgres is down.

import crypto from "node:crypto";
import { opsError } from "@/lib/ops-log.ts";
import { orm, databaseEnabled, sessions, and, desc, eq, gt, isNull, ne, sql, type Db } from "@/platform/orm";

export const SESSION_DAYS = 30;

export interface SessionRow {
  id: string;
  userId: string;
  tenant: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  /** How this session was signed in: "password", "email-code", "github"
   *  or "gitlab"; a session from before it was recorded reads as a password. */
  method: SignInMethod;
}

/** How a person proved who they were (FOL-185 the emailed code, FOL-539 GitHub and GitLab). */
export type SignInMethod = "password" | "email-code" | "sms-code" | "github" | "gitlab" | "passkey";
const SIGN_IN_METHODS: readonly string[] = ["password", "email-code", "sms-code", "github", "gitlab", "passkey"];
/** A stored or claimed method as one of the known; anything else (older rows) reads as a password. */
export const signInMethod = (v: unknown): SignInMethod => (typeof v === "string" && SIGN_IN_METHODS.includes(v) ? (v as SignInMethod) : "password");

/** Write the row a v2 token refers to. */
export async function recordSession(
  id: string,
  userId: string,
  tenant: string,
  expires: Date,
  userAgent: string | null,
  how: { audience?: string | null; mfa?: boolean; /** when the second factor was done, for a session that continues another's */ mfaAt?: Date | null; method?: SignInMethod; membership?: string | null } = {},
  on?: Db,
): Promise<void> {
  const q = on ?? orm();
  if (!q) return;
  await q
    .insert(sessions)
    .values({
      id,
      userId,
      tenant,
      membershipId: how.membership ?? null,
      expiresAt: expires,
      userAgent: userAgent?.slice(0, 300) ?? null,
      audience: how.audience ?? null,
      mfaAt: how.mfaAt ?? (how.mfa ? new Date() : null),
      method: how.method ?? "password",
    })
    .onConflictDoNothing({ target: sessions.id });
}

/**
 * Is this session id still allowed?
 *
 * Returns the user id when it is. Without a database every v2 id is refused
 * rather than accepted: a token that claims to be revocable, checked against
 * nothing, is worse than one that never claimed it — and this only happens if
 * the database disappears after v2 tokens were minted, where refusing means a
 * re-login and accepting would mean revocation silently stopped working.
 */
export async function sessionAllowed(id: string): Promise<{ userId: string; tenant: string; membership: string | null; audience: string | null; mfa: boolean; mfaAt: Date | null; method: "password" | "email-code" } | null> {
  const q = orm();
  if (!q) return null;
  const rows = await q
    .update(sessions)
    .set({ lastSeenAt: sql`now()` })
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
    .returning({ userId: sessions.userId, tenant: sessions.tenant, membership: sessions.membershipId, audience: sessions.audience, mfaAt: sessions.mfaAt, method: sessions.method });
  return rows[0] ? { userId: rows[0].userId, tenant: rows[0].tenant, membership: rows[0].membership ?? null, audience: rows[0].audience ?? null, mfa: rows[0].mfaAt !== null, mfaAt: rows[0].mfaAt, method: rows[0].method === "email-code" ? "email-code" : "password" } : null;
}

/** Last seen, at most once a minute per session and pod (FOL-476): the read
 *  that proved the session live already carries when it was last seen, and a
 *  write on every request was the busiest statement the dashboard sent. Best
 *  effort and not waited on: a missed one only makes "last active" older. */
const SEEN_EVERY_MS = 60_000;
const seen = new Map<string, number>();
export function noteSessionSeen(id: string, lastSeenAt: Date, now = Date.now()): void {
  if (now - lastSeenAt.getTime() < SEEN_EVERY_MS || now - (seen.get(id) ?? 0) < SEEN_EVERY_MS) return;
  seen.set(id, now);
  if (seen.size > 10_000) seen.clear();
  const q = orm();
  if (q) void q.update(sessions).set({ lastSeenAt: sql`now()` }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt))).catch((err) => opsError("sessions.last_seen_not_recorded", err));
}

/** Is this session still live? A read, no lastSeenAt — for the second look
 *  verifySession takes after reading the person (FOL-320). */
export async function sessionStillLive(id: string, on?: Db): Promise<boolean> {
  const q = on ?? orm();
  if (!q) return false;
  const rows = await q
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
    .limit(1);
  return rows.length > 0;
}

/** Every live session for a person, newest first — what the profile lists. */
export async function listSessions(userId: string): Promise<SessionRow[]> {
  const q = orm();
  if (!q) return [];
  const rows = await q
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
    .orderBy(desc(sessions.lastSeenAt));
  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    tenant: r.tenant,
    createdAt: r.createdAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    userAgent: r.userAgent,
    method: signInMethod(r.method),
  }));
}

/**
 * End sessions. `keep` is the one making the request, so "sign out my other
 * devices" does not sign out the device asking.
 *
 * Revoked rather than deleted: a session that ended is a fact an audit answer
 * may need, and DELETE would take the evidence with it.
 */
export async function revokeSessions(userId: string, keep?: string, on?: Db): Promise<number> {
  const q = on ?? orm();
  if (!q) return 0;
  const rows = await q
    .update(sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keep ? ne(sessions.id, keep) : undefined))
    .returning({ id: sessions.id });
  return rows.length;
}

/** End one session by id, only if it belongs to this person. */
export async function revokeSession(userId: string, id: string, on?: Db): Promise<boolean> {
  const q = on ?? orm();
  if (!q) return false;
  const rows = await q
    .update(sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(sessions.id, id), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return rows.length > 0;
}

/** A fresh session id. 32 bytes, so it is unguessable on its own even before
 *  the signature is checked. */
export function newSessionId(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function sessionExpiry(): Date {
  return new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
}

/** Whether this install can issue revocable sessions at all. */
export function revocable(): boolean {
  return databaseEnabled();
}
