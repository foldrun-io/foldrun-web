import { versionedJson } from "@/server/api-version";
// The second step of a sign-in. A challenge (from /v1/auth/login) plus a
// six-digit code from the app, or one backup code. Rate limited per user:
// six digits is a million guesses, and five minutes is enough to try them
// without a limit.
//
// The limit alone never ended, though: six guesses every five minutes is
// ~1,700 a day, and someone holding the password could keep it up for
// months unseen (30 Oct 2026). So ten wrong six-digit codes in a row pause
// six-digit codes for the rest of a day, and the person is mailed at their
// own address. Not a lock-out: a backup code still signs in (ten random
// characters, nothing to grind), the pause lifts by itself, and the mail
// says to reset the password — whoever typed the codes had it.

import { pageBrand } from "@/server/brand";
import { NextRequest } from "next/server";
import { readToken, hashFingerprint } from "@/server/auth-tokens";
import { findUserById, openString, mfaBinding, rebindMfa, consumeBackupCode, mintSession, sessionCookieOptions, SESSION_COOKIE } from "@/server/users";
import { verifyTotp, hashBackup } from "@/server/totp";
import { rateLimit, rateLimitReset, cache } from "@/platform/cache";
import { audit } from "@/server/audit";
import { listWorkspaces } from "@/lib/store";
import { errorResponse, refuse, refuseWith } from "@/server/api";
import { clientIp } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { sendSecurityNotice } from "@/server/email";
import { jsonObject } from "@/server/body";
import { signInMethod } from "@/server/sessions";
import { completePendingLink } from "@/server/provider-sign-in";
import { asciiDigits } from "@/server/phone-numbers";

const PER_USER = { limit: 6, windowSec: 5 * 60 };
// Six-digit codes in a row without a right one, and how long they stay
// paused. Far under NIST 800-63B's 100; far over a person fumbling an app.
const MFA_PAUSE = { after: 10, windowSec: 24 * 60 * 60 };

export async function POST(req: NextRequest) {
  try {
    const body = (await jsonObject(req, { optional: true })) as { challenge?: string; code?: string };
    const claims = readToken("mfa-challenge", String(body.challenge ?? ""));
    if (!claims) return refuse("sign in again", 401);
    const user = await findUserById(claims.u);
    if (!user?.mfaSecret) return refuse("sign in again", 401);
    // A challenge is bound to the password it was won with (FOL-316): after a
    // reset, one taken out before it is worthless.
    if (claims.h !== hashFingerprint(user.hash)) return refuse("sign in again", 401);

    const limit = await rateLimit(`mfa:${user.id}`, PER_USER.limit, PER_USER.windowSec);
    if (!limit.allowed) {
      return refuseWith("too many codes — sign in again in a few minutes", 429, { retry_after: limit.retryAfter }, { headers: { "retry-after": String(limit.retryAfter) } });
    }

    // As 0-9 before anything reads it: the same code typed in Persian digits is the same one use.
    const code = asciiDigits(String(body.code ?? "").trim());
    let how: "totp" | "backup" | null = null;
    // A six-digit code is the app's; anything else can only be a backup
    // code (ten characters, letters among them), so the two never mix.
    const sixDigits = /^\d{6}$/.test(code.replace(/\s/g, ""));
    if (sixDigits) {
      // Counts every six-digit try since the last right code; the window
      // starts at the first, so a pause lasts until a day after the streak began.
      const streak = await rateLimit(`mfa:totp:${user.id}`, MFA_PAUSE.after, MFA_PAUSE.windowSec);
      if (!streak.allowed) {
        return refuseWith("too many wrong codes in a row — codes from the app are paused for this organization for up to a day. Sign in with a backup code, or wait", 429, { retry_after: streak.retryAfter }, { headers: { "retry-after": String(streak.retryAfter) } });
      }
      if (verifyTotp(openString(user.mfaSecret, mfaBinding(user.id)), code) && (await firstUse(user.id, code))) how = "totp";
      else if (streak.remaining === 0) {
        // The tenth wrong one: say so once, to the address the account has.
        await audit("mfa.locked", { actor: user.email, tenant: user.tenant, detail: { after: MFA_PAUSE.after } });
        sendSecurityNotice(user.tenant, user.email, { en: `${MFA_PAUSE.after} wrong two-step codes in a row were entered after your password, so codes from the app are paused for up to a day (a backup code still signs in)`, fa: `${MFA_PAUSE.after} کد دومرحله‌ای اشتباه پشت‌سرهم بعد از رمز عبور شما وارد شد، پس کدهای برنامه تا یک روز متوقف است (کد پشتیبان همچنان وارد می‌کند)` }, clientIp(req), pageBrand(req));
      }
    } else if (await consumeBackupCode(user.id, hashBackup(code))) how = "backup";
    if (!how) {
      await audit("mfa.refused", { actor: user.email, tenant: user.tenant });
      return refuse("that code is not right", 401);
    }
    await rateLimitReset(`mfa:${user.id}`);
    await rateLimitReset(`mfa:totp:${user.id}`);
    if (how === "totp") await rebindMfa(user.id).catch(() => false);
    // How the person got as far as the challenge: a password, an emailed code, or GitHub / GitLab (FOL-539).
    const method = signInMethod(claims.m);
    const session = await mintSession(user, req.headers.get("user-agent"), { mfa: true, method, origin: requestOriginFull(req) });
    await audit("login", { actor: user.email, tenant: user.tenant, subject: session.sessionId, detail: { mfa: how, method } });
    const res = versionedJson(req, { ok: true, tenant: user.tenant, workspace: listWorkspaces(user.tenant)[0]?.name ?? null, ...(how === "backup" ? { backupUsed: true } : {}) });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    // A GitHub / GitLab sign-in waiting on this login's emailed code is linked
    // once the whole sign-in is done, the second factor included (FOL-539).
    if (method === "email-code") await completePendingLink(req, res, user);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * A code signs in once. It stays valid for its 30 s step and one either
 * side, so one seen over a shoulder or phished in real time would work again
 * for about a minute and a half (ASVS 2.8.4). Remembered in Redis for two
 * minutes; an install with no Redis keeps the old behaviour.
 */
async function firstUse(userId: string, code: string): Promise<boolean> {
  const c = cache();
  if (!c) return true;
  try {
    return (await c.set(`totp-used:${userId}:${code.replace(/\s/g, "")}`, "1", "EX", 120, "NX")) === "OK";
  } catch {
    return true; // Redis down: the rate limit above still holds
  }
}
