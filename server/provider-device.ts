// The CLI's GitHub / GitLab sign-in (FOL-539): what the device routes share.

import { rateLimit, rateLimitReset, cache } from "@/platform/cache";
import { openString, mfaBinding, rebindMfa, consumeBackupCode, type UserRecord } from "./users.ts";
import { verifyTotp, hashBackup } from "./totp.ts";
import { audit } from "./audit.ts";
import { sendSecurityNotice } from "./email.ts";
import type { Brand } from "@/platform/team-brand";
import { asciiDigits } from "./phone-numbers.ts";

/** The sealed device request the CLI polls with. */
export const DEVICE_KIND = "provider-device";
/** The sealed second-factor step of a device sign-in (never a browser's mfa-challenge). */
export const DEVICE_MFA_KIND = "provider-device-mfa";
export const DEVICE_MFA_TTL_MS = 5 * 60 * 1000;

const PER_USER = { limit: 6, windowSec: 5 * 60 };
const PAUSE = { after: 10, windowSec: 24 * 60 * 60 };

/**
 * The person's authenticator code or one backup code, under the same limits
 * as the browser's second step (app/v1/auth/mfa/verify): six tries in five
 * minutes, six-digit codes paused after ten wrong in a row, each six-digit
 * code good once. "limited" carries the seconds to wait.
 */
export async function secondFactor(user: UserRecord, raw: string, at: { ip: string | null; brand: Brand }): Promise<"ok" | "wrong" | { limited: number }> {
  const limit = await rateLimit(`mfa:${user.id}`, PER_USER.limit, PER_USER.windowSec);
  if (!limit.allowed) return { limited: limit.retryAfter };
  const code = asciiDigits(raw.trim());
  if (/^\d{6}$/.test(code.replace(/\s/g, ""))) {
    const streak = await rateLimit(`mfa:totp:${user.id}`, PAUSE.after, PAUSE.windowSec);
    if (!streak.allowed) return { limited: streak.retryAfter };
    if (!user.mfaSecret || !verifyTotp(openString(user.mfaSecret, mfaBinding(user.id)), code) || !(await firstUse(user.id, code))) {
      if (streak.remaining === 0) {
        // The tenth wrong one: said once, to the address the account has, as the browser's step says it.
        await audit("mfa.locked", { actor: user.email, tenant: user.tenant, detail: { after: PAUSE.after, via: "cli" } });
        sendSecurityNotice(user.tenant, user.email, { en: `${PAUSE.after} wrong two-step codes in a row were entered in a terminal sign-in, so codes from the app are paused for up to a day (a backup code still signs in)`, fa: `${PAUSE.after} کد دومرحله‌ای اشتباه پشت‌سرهم در ورود از ترمینال وارد شد، پس کدهای برنامه تا یک روز متوقف است (کد پشتیبان همچنان وارد می‌کند)` }, at.ip, at.brand);
      }
      return "wrong";
    }
    await rebindMfa(user.id).catch(() => false);
  } else if (!(await consumeBackupCode(user.id, hashBackup(code)))) return "wrong";
  await rateLimitReset(`mfa:${user.id}`);
  await rateLimitReset(`mfa:totp:${user.id}`);
  return "ok";
}

async function firstUse(userId: string, code: string): Promise<boolean> {
  const c = cache();
  if (!c) return true;
  try {
    return (await c.set(`totp-used:${userId}:${code.replace(/\s/g, "")}`, "1", "EX", 120, "NX")) === "OK";
  } catch {
    return true;
  }
}
