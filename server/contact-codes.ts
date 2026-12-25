// Codes that prove an address or a number before it is anyone's (FOL-531).
//
// Two uses, one table (platform contact_codes), the emailed sign-in code's
// rules (login-codes.ts): six digits from crypto.randomInt, kept only as an
// HMAC under the install key, five minutes, one per 30 s, three wrong tries
// spend it, usable only once every message carrying it was accepted.
//
//   - sign-up (cloudhost D54): an emailed code and, where the host's brand
//     texts, an SMS code, asked together and checked together (a typo in one
//     does not use up the other until the third wrong try), bound to the
//     browser's challenge cookie and to the address and number they went to;
//   - a number added in Profile: a texted code bound to the signed-in
//     person, for the number it went to.
//
// And the person's number itself (users.phone, E.164): one number belongs to
// one person, set only here, under a lock on the number.

import crypto from "node:crypto";
import { tx, orm, users as usersTable, contactCodes, and, eq, lt, ne, sql } from "@/platform/orm";
import { installKey } from "../../foldrun-core/src/webhook.ts";
import { CODE_MS } from "@/server/code-lifetime";
import type { Brand } from "@/platform/team-brand";
import { asciiDigits } from "./phone-numbers.ts";

export const RESEND_MS = 30_000;
export const MAX_WRONG = 3;
/** The sign-up's challenge cookie: 32 random bytes, base64url, as the sign-in one. */
export const SIGNUP_COOKIE = "foldrun_signup_challenge";
export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
export const newChallenge = () => crypto.randomBytes(32).toString("base64url");
/** The one answer to every failed sign-up or number code. */
export const CONTACT_CODE_FAILED = "those codes didn't work. Check them, or send new ones.";

type Purpose = "signup" | "phone";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const bindingOf = (purpose: Purpose, v: string) => sha(`foldrun-contact:${purpose}:${v}`);
const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

/** A code as it is kept: bound to what it is for, where, and what it went to. */
export function contactDigest(purpose: Purpose, binding: string, kind: "email" | "phone", to: string, code: string): string {
  return crypto.createHmac("sha256", installKey()).update(`foldrun-contact-code:${purpose}:${binding}:${kind}:${to}:${code}`).digest("hex");
}

const same = (a: string, b: string | null) => Boolean(b) && a.length === b!.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b!));

type Issued = { binding: string; emailCode: string | null; phoneCode: string | null } | { why: "too soon" };

async function issue(purpose: Purpose, binding: string, fields: { userId?: string | null; email?: string | null; phone?: string | null }, now: number): Promise<Issued> {
  return tx(async (t) => {
    await t.execute(sql`select pg_advisory_xact_lock(hashtext(${"contact-code:" + binding}))`);
    // What expired more than one throttle ago is of no use to anyone.
    await t.delete(contactCodes).where(lt(contactCodes.expiresAt, new Date(now - RESEND_MS)));
    const [held] = await t.select().from(contactCodes).where(and(eq(contactCodes.purpose, purpose), eq(contactCodes.binding, binding))).limit(1);
    if (held && now - held.issuedAt.getTime() < RESEND_MS) return { why: "too soon" as const };
    const emailCode = fields.email ? newCode() : null;
    const phoneCode = fields.phone ? newCode() : null;
    const row = {
      purpose,
      binding,
      userId: fields.userId ?? null,
      email: fields.email ?? null,
      phone: fields.phone ?? null,
      emailDigest: emailCode ? contactDigest(purpose, binding, "email", fields.email!, emailCode) : null,
      phoneDigest: phoneCode ? contactDigest(purpose, binding, "phone", fields.phone!, phoneCode) : null,
      issuedAt: new Date(now),
      expiresAt: new Date(now + CODE_MS),
      wrong: 0,
      sent: false,
    };
    await t
      .insert(contactCodes)
      .values({ id: crypto.randomBytes(12).toString("hex"), ...row })
      .onConflictDoUpdate({ target: [contactCodes.purpose, contactCodes.binding], set: row });
    return { binding, emailCode, phoneCode };
  });
}

/** Every message went (the code may be used), or one did not (the row is
 *  emptied, so a code nobody received is no code). */
export async function markContactSent(purpose: Purpose, binding: string, sent: boolean, now = Date.now()): Promise<void> {
  const where = and(eq(contactCodes.purpose, purpose), eq(contactCodes.binding, binding));
  await orm()!.update(contactCodes).set(sent ? { sent: true } : { emailDigest: null, phoneDigest: null, expiresAt: new Date(now) }).where(where);
}

// ---------- sign-up ----------

/** The sign-up's binding: the browser's challenge and the brand of the host
 *  that asked, so codes asked on one brand's host make no account on the other's. */
const signupBinding = (challenge: string, brand: Brand) => bindingOf("signup", `${brand}:${challenge}`);

export function issueSignupCodes(email: string, phone: string | null, challenge: string, brand: Brand, now = Date.now()): Promise<Issued> {
  return issue("signup", signupBinding(challenge, brand), { email, phone }, now);
}

export type ContactVerdict = { ok: true; email: string | null; phone: string | null } | { ok: false; reason: "no code" | "expired" | "wrong" | "other" | "locked" };

async function check(purpose: Purpose, binding: string, given: { email?: string | null; emailCode?: string; phone?: string | null; phoneCode?: string }, now: number): Promise<ContactVerdict> {
  return tx(async (t): Promise<ContactVerdict> => {
    await t.execute(sql`select pg_advisory_xact_lock(hashtext(${"contact-code:" + binding}))`);
    const where = and(eq(contactCodes.purpose, purpose), eq(contactCodes.binding, binding));
    const [row] = await t.select().from(contactCodes).where(where).limit(1);
    if (!row) return { ok: false, reason: "no code" };
    if (!row.sent || row.expiresAt.getTime() <= now || (!row.emailDigest && !row.phoneDigest)) return { ok: false, reason: "expired" };
    // The codes are for the address and number they went to, and no other.
    if ((row.email ?? null) !== (given.email ?? null) || (row.phone ?? null) !== (given.phone ?? null)) return { ok: false, reason: "other" };
    const ec = asciiDigits(String(given.emailCode ?? "")).replace(/\s/g, "");
    const pc = asciiDigits(String(given.phoneCode ?? "")).replace(/\s/g, "");
    const emailOk = !row.email || (/^\d{6}$/.test(ec) && same(contactDigest(purpose, binding, "email", row.email, ec), row.emailDigest));
    const phoneOk = !row.phone || (/^\d{6}$/.test(pc) && same(contactDigest(purpose, binding, "phone", row.phone, pc), row.phoneDigest));
    if (emailOk && phoneOk) {
      await t.delete(contactCodes).where(where);
      return { ok: true, email: row.email ?? null, phone: row.phone ?? null };
    }
    const wrong = row.wrong + 1;
    await t.update(contactCodes).set(wrong >= MAX_WRONG ? { wrong, emailDigest: null, phoneDigest: null, expiresAt: new Date(now) } : { wrong }).where(where);
    return { ok: false, reason: "wrong" };
  });
}

/** The sign-up's two codes back from the browser that asked. Right: spent. */
export function checkSignupCodes(given: { email: string; emailCode?: string; phone: string | null; phoneCode?: string }, challenge: string, brand: Brand, now = Date.now()): Promise<ContactVerdict> {
  if (!CHALLENGE.test(challenge)) return Promise.resolve({ ok: false, reason: "no code" });
  return check("signup", signupBinding(challenge, brand), given, now);
}

// ---------- a number added in Profile ----------

export function issuePhoneCode(userId: string, phone: string, now = Date.now()): Promise<Issued> {
  return issue("phone", bindingOf("phone", userId), { userId, phone }, now);
}

export const phoneBinding = (userId: string) => bindingOf("phone", userId);

/** The texted code back from the person who asked; right: the number it went to. */
export function checkPhoneCode(userId: string, code: string, now = Date.now()): Promise<ContactVerdict> {
  return tx(async (t) => {
    const [row] = await t.select({ phone: contactCodes.phone }).from(contactCodes).where(and(eq(contactCodes.purpose, "phone"), eq(contactCodes.binding, bindingOf("phone", userId)))).limit(1);
    return row?.phone ?? null;
  }).then((phone) => (phone ? check("phone", bindingOf("phone", userId), { phone, phoneCode: code }, now) : { ok: false as const, reason: "no code" as const }));
}

// ---------- the person's number ----------

/** Their proved number, or null. */
export async function phoneOf(userId: string): Promise<string | null> {
  const [r] = await orm()!.select({ phone: usersTable.phone, at: usersTable.phoneVerifiedAt }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return r?.phone && r.at ? r.phone : null;
}

/** Is the number someone's already (other than `except`)? */
export async function phoneTaken(phone: string, except?: string): Promise<boolean> {
  const rows = await orm()!
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(except ? and(eq(usersTable.phone, phone), ne(usersTable.id, except)) : eq(usersTable.phone, phone))
    .limit(1);
  return rows.length > 0;
}

/** Make the number this person's, proved now. "taken": someone else has it
 *  (checked under the number's lock, and the unique index behind it). */
export async function setUserPhone(userId: string, phone: string): Promise<"ok" | "taken"> {
  try {
    return await tx(async (t) => {
      await t.execute(sql`select pg_advisory_xact_lock(hashtext(${"phone:" + phone}))`);
      const other = await t.select({ id: usersTable.id }).from(usersTable).where(and(eq(usersTable.phone, phone), ne(usersTable.id, userId))).limit(1);
      if (other.length) return "taken" as const;
      await t.update(usersTable).set({ phone, phoneVerifiedAt: new Date() }).where(eq(usersTable.id, userId));
      return "ok" as const;
    });
  } catch (err) {
    // Two people proving one number at once: the index decides.
    for (let e: unknown = err, d = 0; e && d < 5; e = (e as { cause?: unknown }).cause, d++) if ((e as { code?: unknown }).code === "23505") return "taken";
    throw err;
  }
}

/** Forget the person's number (Profile → remove, a password reset). The number it was, or null. */
export async function clearUserPhone(userId: string): Promise<string | null> {
  const had = await phoneOf(userId);
  await orm()!.update(usersTable).set({ phone: null, phoneVerifiedAt: null }).where(eq(usersTable.id, userId));
  return had;
}
