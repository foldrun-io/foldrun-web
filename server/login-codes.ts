// Sign in with an emailed code (FOL-185): the other way in beside the password.
//
// Step one mails a six-digit code to an address that has a verified login;
// step two takes it back from the same browser and answers like a password
// sign-in does (a session, or a challenge when a second factor is on). The
// code replaces the password, never the second factor.
//
// The design is the operator console's (foldrun-admin, 12 Nov 2026, reviewed),
// ported here because that code is private and this is public:
//
//   - six digits from crypto.randomInt, kept only as an HMAC under the install
//     key over the person, the browser's challenge and the code (login_codes
//     holds nothing a search over a million codes could open)
//   - five minutes, used once, one per 30 s per browser, at most eight live per
//     person; usable only once the mail was accepted
//   - bound to a challenge cookie in the browser that asked: a guess from
//     another browser is not a guess at this code, so it neither counts nor
//     can succeed
//   - three wrong guesses spend that code; 100 wrong in a row, across codes,
//     lock code sign-in for fifteen minutes (users.code_failed_run /
//     code_locked_until, written under a lock on the user's row, so the count
//     holds whichever pod the guesses hit). The password path never reads it.
//   - beside both, one client (server/code-gate.ts): four failed attempts in
//     fifteen minutes, across every code and address, block it from code
//     sign-in for five. Only a client the edge vouches for is counted.
//   - one answer, in words and in time, whether or not the address has an
//     account, a verified address, a code, or a lock
//
// Only an address that was proven reachable may use it, and a code sign-in
// never marks an address verified: someone who signed up with another
// person's address must not be able to turn that person's code into a
// verification of their own account.
//
// An address that has an account but is not verified yet is mailed the
// password-reset link instead of a code (FOL-315, 25 Nov 2026): before, it was
// mailed nothing, and a person made from the operator console who never used
// the welcome link waited for a code that never came. The reset link is the
// same way into an unverified account that Forgot password already gives: it
// proves the inbox, verifies the address, replaces the password and ends the
// account's sessions. It adds no door that /forgot did not open; how far a
// reset reaches (keys, a second factor) is the reset route's question. The
// answer the caller sees is still the same for every address, and the mail
// is counted against the same reset-mail limits as /forgot's.

import crypto from "node:crypto";
import { databaseEnabled, tx, users as usersTable, loginCodes, and, eq, lt, sql } from "@/platform/orm";
import { opsError } from "@/lib/ops-log.ts";
import { installKey } from "../../foldrun-core/src/webhook.ts";
import { platformSend } from "@/server/email";
import { teamBrand, BRAND_NAMES, type Brand } from "@/platform/team-brand";
import { CODE_MS, codeMailText } from "@/server/code-lifetime";
import { signInCodeMail } from "@/server/mail-fa";
import { sendSmsCode } from "@/server/sms";

/** How the code travels (FOL-531): by mail to the address, or by text to the
 *  person's proved mobile number (E.164, users.phone). Everything else is
 *  the same: the six digits, the lifetime, the tries, the browser, the locks
 *  (one run of wrong codes per person, whichever way they came). An SMS
 *  code is bound to the browser under its own binding, so a code texted can
 *  never be typed back as an emailed one, and each channel keeps its own
 *  30 s throttle. */
export type Channel = "email" | "sms";
const bindingFor = (challenge: string, channel: Channel) => sha(channel === "sms" ? `sms:${challenge}` : challenge);
const PHONE = /^\+\d{8,15}$/;
/** The row a channel's identifier finds: an address (any case), or a proved number. */
const whoIs = (id: string, channel: Channel) =>
  channel === "sms" ? sql`${usersTable.phone} = ${id} and ${usersTable.phoneVerifiedAt} is not null` : sql`lower(${usersTable.email}) = ${id}`;
const validId = (id: string, channel: Channel) => (channel === "sms" ? PHONE.test(id) : EMAIL.test(id) && id.length <= 254);

/** How long an emailed code works (code-lifetime.ts, which its mail and page read too). */
export { CODE_MS };
/** One code per browser per this long. */
export const RESEND_MS = 30_000;
/** Wrong guesses one code survives; the third spends it. */
export const MAX_WRONG = 3;
/** Wrong guesses in a row, across codes, that lock code sign-in (NIST 800-63B's ceiling). */
export const LOCK_AFTER = 100;
export const LOCK_MS = 15 * 60_000;
/** A run of wrong codes is forgotten once the last wrong one is this old, so
 *  a trickle of guesses over weeks never adds up to a lock. */
export const RUN_WINDOW_MS = 60 * 60_000;
/** Live codes one person may have at once (a browser each); past it nothing new is issued. */
export const MAX_LIVE = 8;

const EMAIL = /^[^@\s:,]+@[^@\s:,]+\.[^@\s:,]+$/;
/** What the challenge cookie holds: 32 random bytes, base64url. */
export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
export const CHALLENGE_COOKIE = "foldrun_login_challenge";
/** The one answer to every failed code (wrong, expired, other browser, locked,
 *  no such address, address not verified), so the step says no more than the
 *  request did. */
export const CODE_FAILED = "that code didn't work. Check it, or send a new one.";

/** Is emailed-code sign-in on here? It needs the database (the codes and the
 *  counts live there, as revocable sessions do) and a mail credential. */
export function codeSignInAvailable(): boolean {
  return databaseEnabled() && Boolean(process.env.FOLDRUN_RESEND_API_KEY?.trim());
}

export const newChallenge = () => crypto.randomBytes(32).toString("base64url");
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const normEmail = (email: unknown) => String(email ?? "").trim().toLowerCase();

/** A code as it is kept. Exported for tests. */
export function codeDigest(userId: string, binding: string, code: string): string {
  return crypto.createHmac("sha256", installKey()).update(`foldrun-login-code:${userId}:${binding}:${code}`).digest("hex");
}

/** Enough of an unverified account to mail it the reset link: the link is
 *  bound to the password hash and the address as they are now. */
export type UnverifiedUser = { id: string; tenant: string; email: string; hash: string };

type Issued =
  | { user: { id: string; tenant: string; email: string; phone: string | null }; code: string; binding: string }
  | { why: "not verified"; user: UnverifiedUser }
  | { why: "no address" | "locked" | "too soon" | "busy" };

/** Make a code for this address and browser, or say why not. Nothing leaves
 *  this module but the result; the caller mails it and then marks it sent. */
export async function issueCode(email: string, challenge: string, now = Date.now(), channel: Channel = "email"): Promise<Issued> {
  const e = channel === "sms" ? String(email ?? "") : normEmail(email);
  if (!validId(e, channel) || !CHALLENGE.test(challenge)) return { why: "no address" };
  const binding = bindingFor(challenge, channel);
  return tx(async (t) => {
    const [u] = await t.select().from(usersTable).where(whoIs(e, channel)).for("update").limit(1);
    if (!u) return { why: "no address" as const };
    // A proved number is its own proof; the address's state is the mail's question.
    if (channel === "email" && !u.emailVerifiedAt) return { why: "not verified" as const, user: { id: u.id, tenant: u.tenant, email: u.email, hash: u.hash, recoveryGen: u.recoveryGen } };
    if (u.codeLockedUntil && u.codeLockedUntil.getTime() > now) return { why: "locked" as const };
    // What expired more than one throttle ago is of no use to anyone.
    await t.delete(loginCodes).where(and(eq(loginCodes.userId, u.id), lt(loginCodes.expiresAt, new Date(now - RESEND_MS))));
    const mine = await t.select().from(loginCodes).where(eq(loginCodes.userId, u.id));
    const here = mine.find((r) => r.binding === binding);
    if (here && now - here.issuedAt.getTime() < RESEND_MS) return { why: "too soon" as const };
    const others = mine.filter((r) => r.binding !== binding && r.expiresAt.getTime() > now);
    if (others.length >= MAX_LIVE) return { why: "busy" as const };
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const row = {
      userId: u.id,
      binding,
      digest: codeDigest(u.id, binding, code),
      issuedAt: new Date(now),
      expiresAt: new Date(now + CODE_MS),
      wrong: 0,
      sent: false,
    };
    await t
      .insert(loginCodes)
      .values({ id: crypto.randomBytes(12).toString("hex"), ...row })
      .onConflictDoUpdate({ target: [loginCodes.userId, loginCodes.binding], set: row });
    return { user: { id: u.id, tenant: u.tenant, email: u.email, phone: u.phone ?? null }, code, binding };
  });
}

/** The mail was accepted: the code may now be used. It was not: the code is
 *  emptied, so a refused mail never leaves a code anyone could guess at. */
async function markSent(userId: string, binding: string, sent: boolean, now: number): Promise<void> {
  await tx(async (t) => {
    const where = and(eq(loginCodes.userId, userId), eq(loginCodes.binding, binding));
    await t.update(loginCodes).set(sent ? { sent: true } : { digest: "", expiresAt: new Date(now) }).where(where);
  });
}

/** Mail it. The code is in the body only, never the subject, never logged. */
async function mailCode(tenant: string, to: string, code: string, brand?: Brand): Promise<boolean> {
  const b = brand ?? (await teamBrand(tenant));
  const fa = b === "cloudagent" ? signInCodeMail(code, BRAND_NAMES[b]) : null;
  const res = await platformSend(
    tenant,
    to,
    fa?.subject ?? `Your ${BRAND_NAMES[b]} sign-in code`,
    fa?.text ?? codeMailText(code, BRAND_NAMES[b]),
    undefined,
    "security",
    undefined,
    b,
  );
  if (!res.ok) opsError("auth.login_code_not_sent", new Error(res.error));
  return res.ok;
}

/** Step one, after the answer was given: issue and mail. Never throws; says
 *  nothing back (the route answered the same for every address already).
 *
 *  `unverified` mails the reset link to an account whose address is not yet
 *  verified (the route builds the link and applies the reset-mail limits;
 *  this module has no request), and says whether the mail went. It gets the
 *  row read under the lock here, so nothing is looked up twice. Without it
 *  such an address is mailed nothing.
 *
 *  `budget` is the install-wide cap on mails (the route's `login-code:sends`),
 *  asked only once the address is a real, verified account that may have a
 *  code: an address that is not one is "not sent" before it, so made-up
 *  addresses never spend it (16 Nov 2026 — one script's 300 random addresses
 *  stopped every code mail for an hour). Refused, the code just made is
 *  emptied as a failed mail's is, so nobody holds a code that was never sent.
 *  Nothing differs in what the caller sees: the answer was given already. */
/** A database that does not answer for a moment is waited out, up to
 *  BLIP_FOR_MS, before a code request gives up. Dev, 7 Dec 2026: the database
 *  went unanswered for a few minutes (a statement timeout on a one-row read,
 *  the pooler's query_wait_timeout, a broken pooler connection, 08P01); a
 *  person's code request in that window failed once in the background and no
 *  code was ever mailed, while the page, which must say the same for every
 *  address, said one was on its way. Short enough that the code, which counts
 *  from the request, still has most of its life when it arrives. */
export const BLIP_FOR_MS = 2 * 60_000;
// The database out of reach, full, restarting or the pooler busy (as the
// platform's boot reads them, transientReason), and two more that are safe
// here because every step retried may run twice: a statement cut off by its
// timeout (57014) and a pooler connection broken mid-message (08P01). Kept
// here rather than imported from the platform's boot module, which carries
// the install's start-up state.
const BLIP_CODES = new Set(["57014", "08P01", "53300", "55P03", "57P01", "57P02", "57P03", "08000", "08001", "08003", "08004", "08006", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN"]);
const BLIP_MESSAGE = /pooler error|server login has been failing|query_wait_timeout|no more connections allowed|server conn crashed|server terminated|too many (clients|connections)|canceling statement due to (lock|statement) timeout|timeout exceeded when trying to connect|timeout expired|connection terminated|the database system is (starting up|shutting down)/i;
export function databaseBlip(err: unknown): boolean {
  // The ORM throws "Failed query: …" with the driver's error as its cause:
  // the code that says what happened is one or more causes down.
  for (let e: unknown = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = String((e as { code?: unknown }).code ?? "");
    const message = String((e as { message?: unknown }).message ?? "");
    if (BLIP_CODES.has(code) || BLIP_MESSAGE.test(message)) return true;
  }
  return false;
}
export async function whileDatabaseBlips<T>(
  work: () => Promise<T>,
  opts: { forMs?: number; pause?: (attempt: number) => number; sleep?: (ms: number) => Promise<void>; clock?: () => number } = {},
): Promise<T> {
  const forMs = opts.forMs ?? BLIP_FOR_MS;
  const pause = opts.pause ?? ((n: number) => Math.min(20_000, 1_000 * 2 ** (n - 1)));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const clock = opts.clock ?? Date.now;
  const started = clock();
  for (let n = 1; ; n++) {
    try {
      return await work();
    } catch (err) {
      const wait = pause(n);
      if (!databaseBlip(err) || clock() - started + wait > forMs) throw err;
      await sleep(wait);
    }
  }
}

export async function requestCode(
  email: string,
  challenge: string,
  now = Date.now(),
  budget?: () => Promise<boolean>,
  unverified?: (user: UnverifiedUser) => Promise<boolean>,
  /** The page's brand when it is CloudAgent's (server/brand.ts pageBrand); unset: the team's.
   *  For an SMS code: the host's brand, always given, whose provider texts it. */
  brand?: Brand,
  channel: Channel = "email",
): Promise<"sent" | "not sent" | "reset sent"> {
  // Only the steps that may run twice are retried: issueCode is one
  // transaction (a failed try leaves nothing) and markSent one update. The
  // mail never is, so a retry never sends a second code.
  if (channel === "sms" && !brand) return "not sent";
  const out = await whileDatabaseBlips(() => issueCode(email, challenge, now, channel));
  if ("why" in out) {
    // A real account whose address is not verified: the reset link, which
    // verifies, in place of a code, which must not. The sender counts it
    // against the reset-mail limits (server/reset-sends.ts), not the code
    // budget; made-up addresses never reach either.
    if (out.why !== "not verified" || !unverified) return "not sent";
    return (await unverified(out.user)) ? "reset sent" : "not sent";
  }
  if (budget && !(await budget())) {
    await whileDatabaseBlips(() => markSent(out.user.id, out.binding, false, now));
    return "not sent";
  }
  const sent = channel === "sms" ? await sendSmsCode(brand!, out.user.phone ?? "", out.code) : await mailCode(out.user.tenant, out.user.email, out.code, brand);
  await whileDatabaseBlips(() => markSent(out.user.id, out.binding, sent, now));
  return sent ? "sent" : "not sent";
}

export type Verdict =
  | { ok: true; userId: string }
  | { ok: false; reason: "wrong" | "expired" | "locked" | "not verified" | "no such address" };

/** Step two: the code typed back from the browser that asked. Right: spent,
 *  the run of wrong codes cleared. Wrong: counted. The caller answers every
 *  `ok: false` with CODE_FAILED; the reason is for the log only. */
export async function verifyCode(email: string, code: string, challenge: string, now = Date.now(), channel: Channel = "email"): Promise<Verdict> {
  const started = performance.now();
  const v = await checkCode(email, code, challenge, now, channel);
  if (!v.ok) await holdFloor(started);
  return v;
}

/** Wait out the rest of the refusal floor, measured from `started`
 *  (performance.now()). The route uses it for a client the gate has blocked,
 *  which is refused before any lookup and must still not answer faster. */
export async function holdFloor(started: number): Promise<void> {
  const wait = failFloorMs() - (performance.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

/** Every refusal takes at least this long (ms), whatever it cost to reach:
 *  an unknown address, a spent, missing or locked code and a wrong guess do
 *  different amounts of database work, and a floor above all of them is what
 *  keeps the time from saying which it was (ASVS 6.3.8; Codex, 16 Nov 2026).
 *  Tests lower it with FOLDRUN_CODE_FAIL_FLOOR_MS. */
const failFloorMs = () => {
  const raw = process.env.FOLDRUN_CODE_FAIL_FLOOR_MS?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 250;
};

async function checkCode(email: string, code: string, challenge: string, now: number, channel: Channel): Promise<Verdict> {
  const e = channel === "sms" ? String(email ?? "") : normEmail(email);
  const c = String(code ?? "").replace(/\s/g, "");
  const bound = CHALLENGE.test(challenge) ? challenge : "";
  if (!validId(e, channel) || !bound) {
    // The same HMAC a real check does, so the time says nothing either.
    codeDigest("none", bound || "none", c.slice(0, 12));
    return { ok: false, reason: "no such address" };
  }
  const binding = bindingFor(bound, channel);
  return tx(async (t): Promise<Verdict> => {
    // One lock per address, held to the end of the transaction, known or not:
    // the users row lock below exists only for a known address, so without
    // this, parallel guesses would queue for a real one and not for a made-up
    // one (Codex, 16 Nov 2026).
    await t.execute(sql`select pg_advisory_xact_lock(hashtext(${"login-code:" + e}))`);
    const [u] = await t.select().from(usersTable).where(whoIs(e, channel)).for("update").limit(1);
    if (!u) {
      // The same reads a known address makes; the time floor in verifyCode
      // covers the writes a wrong guess makes and a spent code does not.
      await t.select().from(loginCodes).where(and(eq(loginCodes.userId, ""), eq(loginCodes.binding, binding))).limit(1);
      codeDigest("none", bound, c.slice(0, 12));
      return { ok: false, reason: "no such address" };
    }
    // Worked out before any early return, so a locked, unverified or empty
    // address takes as long to answer as a live one.
    const [row] = await t.select().from(loginCodes).where(and(eq(loginCodes.userId, u.id), eq(loginCodes.binding, binding))).limit(1);
    const mine = codeDigest(u.id, binding, c);
    if (channel === "email" && !u.emailVerifiedAt) return { ok: false, reason: "not verified" };
    if (u.codeLockedUntil && u.codeLockedUntil.getTime() > now) return { ok: false, reason: "locked" };
    if (!row || !row.sent || !row.digest || row.expiresAt.getTime() <= now) return { ok: false, reason: "expired" };
    const good = /^\d{6}$/.test(c) && mine.length === row.digest.length && crypto.timingSafeEqual(Buffer.from(mine), Buffer.from(row.digest));
    const where = and(eq(loginCodes.userId, u.id), eq(loginCodes.binding, binding));
    if (good) {
      // A spent row stays (no digest, expired now) until its 30 s throttle ends.
      await t.update(loginCodes).set({ digest: "", expiresAt: new Date(now) }).where(where);
      await t.update(usersTable).set({ codeFailedRun: 0, codeFailedAt: null, codeLockedUntil: null }).where(eq(usersTable.id, u.id));
      return { ok: true, userId: u.id };
    }
    const live = u.codeFailedAt != null && now - u.codeFailedAt.getTime() <= RUN_WINDOW_MS;
    const run = (live ? u.codeFailedRun : 0) + 1;
    if (run >= LOCK_AFTER) {
      await t.update(loginCodes).set({ digest: "", expiresAt: new Date(now) }).where(eq(loginCodes.userId, u.id));
      await t.update(usersTable).set({ codeFailedRun: 0, codeFailedAt: null, codeLockedUntil: new Date(now + LOCK_MS) }).where(eq(usersTable.id, u.id));
      return { ok: false, reason: "locked" };
    }
    const wrong = row.wrong + 1;
    await t.update(loginCodes).set(wrong >= MAX_WRONG ? { wrong, digest: "", expiresAt: new Date(now) } : { wrong }).where(where);
    await t.update(usersTable).set({ codeFailedRun: run, codeFailedAt: new Date(now) }).where(eq(usersTable.id, u.id));
    return { ok: false, reason: "wrong" };
  });
}
