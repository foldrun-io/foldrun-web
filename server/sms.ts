// Code texts, through the provider of the host's brand (FOL-531, owner
// 8 Dec 2026: "integrate it with what cloudhost is integrated in but this is
// only for cloudagent.ir not foldrun.io foldrun gets integrated with
// tiwillio").
//
//   CloudAgent → Melipayamak, the family's provider in Iran (owner, 25 Dec
//     2026; it was Kavenegar), with an approved template on its shared service
//     line, which also reaches numbers that refuse advertising: the template
//     holds the words, its {0} is the code. FOLDRUN_CLOUDAGENT_MELIPAYAMAK_KEY
//     (env) is "username:API key"; the template's number is
//     sms.melipayamak_template_cloudagent (console).
//   foldrun → Twilio Programmable Messaging: our own text, from a Messaging
//     Service (MG…) or a number. FOLDRUN_TWILIO_ACCOUNT_SID and
//     FOLDRUN_TWILIO_AUTH_TOKEN (env); sms.twilio_sender (console).
//
// Why Messaging and not Twilio Verify: the code is ours on both brands, made,
// kept as an HMAC, expired, counted and spent by the one module the emailed
// code uses (login-codes.ts, contact-codes.ts), so the six digits, five
// minutes, three tries, one browser and the locks are the same whichever
// channel carried it. Verify would make and check its own code (its own
// lifetime and tries, no browser binding) and split that logic in two. The
// provider here is only a carrier.
//
// A brand is never sent through the other's provider: the provider is picked
// from the brand alone, and a brand whose provider is not fully configured
// has none (smsProvider → null), which every page and route reads as "no
// mobile number here". Nothing here logs a number, a code or a key; a
// failure logs the provider and the status.

import { settingText } from "@/platform/settings";
import { databaseEnabled } from "@/platform/orm";
import { BRAND_NAMES, type Brand } from "@/platform/team-brand";
import { opsLog } from "@/lib/ops-log.ts";
import { rateLimit, rateLimitPeek } from "@/platform/cache";
import crypto from "node:crypto";
import { CODE_LIFETIME_TEXT } from "@/server/code-lifetime";

export type SmsProvider =
  | { kind: "melipayamak"; user: string; key: string; template: string }
  | { kind: "twilio"; sid: string; token: string; sender: string };

const MELIPAYAMAK_KEY = /^([^\s:]{3,100}):([\x21-\x7e]{8,200})$/;
const TWILIO_SID = /^AC[0-9a-f]{32}$/;
const TWILIO_TOKEN = /^[0-9a-f]{32}$/;
const TEMPLATE = /^\d{1,12}$/;
const SENDER = /^(MG[0-9a-f]{32}|\+[1-9][0-9]{6,14})$/;

/** The brand's own provider, fully configured, or null. */
export function smsProvider(brand: Brand): SmsProvider | null {
  if (brand === "cloudagent") {
    const key = MELIPAYAMAK_KEY.exec(process.env.FOLDRUN_CLOUDAGENT_MELIPAYAMAK_KEY?.trim() ?? "");
    const template = settingText("FOLDRUN_CLOUDAGENT_MELIPAYAMAK_TEMPLATE")?.trim() ?? "";
    return key && TEMPLATE.test(template) ? { kind: "melipayamak", user: key[1]!, key: key[2]!, template } : null;
  }
  const sid = process.env.FOLDRUN_TWILIO_ACCOUNT_SID?.trim() ?? "";
  const token = process.env.FOLDRUN_TWILIO_AUTH_TOKEN?.trim() ?? "";
  const sender = settingText("FOLDRUN_TWILIO_SENDER")?.trim() ?? "";
  return TWILIO_SID.test(sid) && TWILIO_TOKEN.test(token) && SENDER.test(sender) ? { kind: "twilio", sid, token, sender } : null;
}

/** Does this brand's host offer a mobile number (sign-in, sign-up, profile)?
 *  The codes live in the database, as emailed ones do. */
export function smsAvailable(brand: Brand): boolean {
  return databaseEnabled() && smsProvider(brand) !== null;
}

const SEND_TIMEOUT_MS = 10_000;

/** Melipayamak wants an Iranian number as it is dialled at home: 09… */
const melipayamakReceptor = (e164: string) => (e164.startsWith("+98") ? `0${e164.slice(3)}` : e164);

/** Text a code. True once the provider accepted it; false for any refusal,
 *  error or timeout (the caller then empties the code, as for a mail that
 *  did not go). Never throws. */
export async function sendSmsCode(brand: Brand, phone: string, code: string): Promise<boolean> {
  const p = smsProvider(brand);
  if (!p || !/^\+\d{8,15}$/.test(phone) || !/^\d{6}$/.test(code)) return false;
  const ac = new AbortController();
  // A plain timer, not AbortSignal.timeout: it must hold the event loop (lessons).
  const timer = setTimeout(() => ac.abort(), SEND_TIMEOUT_MS);
  try {
    if (p.kind === "melipayamak") {
      // The call its own Node client makes (npm melipayamak, sendByBaseNumber); everything in the body, never the query.
      const res = await fetch("https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumber", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ username: p.user, password: p.key, to: melipayamakReceptor(phone), text: code, bodyId: p.template }),
        signal: ac.signal,
        redirect: "error",
      });
      const body = (await res.json().catch(() => null)) as { Value?: unknown; RetStatus?: unknown } | null;
      // Taken: status 1 with a long message id. A refusal is a short number, some of them inside an ordinary 200.
      const value = String(body?.Value ?? "");
      if (res.ok && body?.RetStatus === 1 && /^\d{12,}$/.test(value)) return true;
      // Its own 0 means a wrong user name or key, so an answer that is not its JSON must never be logged as one.
      const status = !res.ok ? res.status : /^-?\d{1,4}$/.test(value) ? Number(value) : typeof body?.RetStatus === "number" ? body.RetStatus : null;
      opsLog("warn", "auth.sms_not_sent", { provider: "melipayamak", ...(status === null ? { reason: "unreadable" } : { status }) });
      return false;
    }
    const params = new URLSearchParams({ To: phone, Body: `Your ${BRAND_NAMES[brand]} code is ${code}. It works for ${CODE_LIFETIME_TEXT}. Do not share it.` });
    if (p.sender.startsWith("MG")) params.set("MessagingServiceSid", p.sender);
    else params.set("From", p.sender);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${p.sid}/Messages.json`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${p.sid}:${p.token}`).toString("base64")}` },
      body: params,
      signal: ac.signal,
      redirect: "error",
    });
    if (res.status === 201 || res.status === 200) return true;
    opsLog("warn", "auth.sms_not_sent", { provider: "twilio", status: res.status });
    return false;
  } catch {
    opsLog("warn", "auth.sms_not_sent", { provider: p.kind, reason: ac.signal.aborted ? "timeout" : "unreachable" });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The text-message limits (cloudhost D465, owner 8 Dec 2026), for every
 *  code texted whatever it is for (sign-in, sign-up, a number added): at most
 *  5 a day to one number (counted on its E.164 form) and 200 a day from one
 *  network address (mobile carriers put many people behind one), with the
 *  emailed code's hourly limits beside them (6 an hour to one number from
 *  one caller, 20 an hour from one caller) and the install's 300 an hour.
 *  Each is looked at first and all are counted only when every one allows
 *  (lessons: several limits at once, look at all, then count all), so a
 *  refusal by one never spends another's. Keys hold a hash of the number. */
export const SMS_LIMITS = {
  perNumberDay: { limit: 5, windowSec: 86_400 },
  perIpDay: { limit: 200, windowSec: 86_400 },
  perNumberCallerHour: { limit: 6, windowSec: 3_600 },
  perIpHour: { limit: 20, windowSec: 3_600 },
  install: { limit: 300, windowSec: 3_600 },
  /** Twilio only (any country): one number range, by its first 8 characters
   *  of E.164 (+1415555…), a day — premium-rate ranges are where toll fraud
   *  is run. Melipayamak reaches Iranian mobiles only, where a range is whole
   *  operators. Twilio's own Geo Permissions are the other half (owner). */
  perRangeDay: { limit: 30, windowSec: 86_400 },
} as const;

const numberKey = (phone: string) => crypto.createHash("sha256").update(`foldrun-sms:${phone}`).digest("hex").slice(0, 32);

/** May one more code be texted to `phone` for this caller? True: counted.
 *  `scope` keeps sign-up's texts (anyone may ask, for any number) on an
 *  install budget of their own, so strangers cannot spend sign-in's. */
export async function smsSendAllowed(phone: string, ip: string | null, brand: Brand = "cloudagent", scope: "sign-in" | "sign-up" = "sign-in"): Promise<boolean> {
  const n = numberKey(phone);
  const L = SMS_LIMITS;
  const checks: Array<[string, { limit: number; windowSec: number }]> = [
    [`sms:number-day:${n}`, L.perNumberDay],
    [scope === "sign-up" ? `sms:install:sign-up` : `sms:install`, L.install],
  ];
  if (brand === "foldrun") checks.push([`sms:range-day:${numberKey(phone.slice(0, 8))}`, L.perRangeDay]);
  if (ip) {
    checks.push([`sms:ip-day:${ip}`, L.perIpDay], [`sms:ip-hour:${ip}`, L.perIpHour], [`sms:number-ip:${n}:${ip}`, L.perNumberCallerHour]);
  } else {
    // No caller can be told apart: the number's hourly share alone.
    checks.push([`sms:number-hour:${n}`, L.perNumberCallerHour]);
  }
  for (const [key, l] of checks) if (!(await rateLimitPeek(key, l.limit, l.windowSec)).allowed) return false;
  let ok = true;
  for (const [key, l] of checks) if (!(await rateLimit(key, l.limit, l.windowSec)).allowed) ok = false;
  return ok;
}
