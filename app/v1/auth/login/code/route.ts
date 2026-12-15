// Sign in with an emailed code, step one (FOL-185): email me a code.
//
//   POST /v1/auth/login/code { email }  → 200 { ok: true }, always
//   POST /v1/auth/login/code { phone }  → 200 { ok: true }, always (FOL-531):
//        the code is texted to the person whose proved number it is, by this
//        host's brand's provider (server/sms.ts). 404 where this host sends
//        no text; 400 for a number the brand does not take (CloudAgent:
//        Iranian mobiles only). An unknown number is texted nothing (each
//        text costs money, cloudhost D54); the answer is the same.
//
// The answer is the same for every address and comes back before any work is
// done: the lookup and the mail run after the response, so neither the words
// nor the time say whether the address has an account (the same stance as
// /v1/auth/forgot). The browser gets a challenge cookie; the code mailed
// works only with it. A browser that already holds one keeps it, so a second
// ask within 30 seconds does not strand the code already mailed. The design
// is in server/login-codes.ts.

import { originFor, pageBrand } from "@/server/brand";
import { teamBrand } from "@/platform/team-brand";
import { NextRequest, NextResponse, after } from "next/server";
import { rateLimit } from "@/platform/cache";
import { clientIp } from "@/server/limits";
import { errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { opsError } from "@/lib/ops-log.ts";
import { CHALLENGE, CHALLENGE_COOKIE, CODE_MS, codeSignInAvailable, newChallenge, requestCode, type UnverifiedUser } from "@/server/login-codes";
import { sessionCookieOptions } from "@/server/users";
import { jsonObject } from "@/server/body";
import { codeGateBlocked, codeGateKey } from "@/server/code-gate";
import { resetLink, publicOrigin } from "@/server/auth-flows";
import { sendUnverifiedCodeEmail } from "@/server/email";
import { audit } from "@/server/audit";
import { resetSendAllowed } from "@/server/reset-sends";
import crypto from "node:crypto";
import { hostBrand } from "@/server/brand";
import { normalisePhone } from "@/server/phone-numbers";
import { smsAvailable, smsSendAllowed } from "@/server/sms";
import { LOGIN_MAIL_BUDGET, sendBudgetFullResponse, sendBudgetWait } from "@/server/send-budget";

const EMAIL = /^[^@\s:,]+@[^@\s:,]+\.[^@\s:,]+$/;
/** Codes mailed per address, per caller, and in all, an hour. Over any of them
 *  the answer is the same 200 and nothing is sent (a 429 would say the address
 *  was asked about before). An address is counted per caller (a stranger
 *  spending his six must not use up the owner's), with a higher ceiling across
 *  callers; where no caller can be told, the address alone, six. */
const PER_ADDRESS = { limit: 6, windowSec: 3600 };
const PER_ADDRESS_ALL_CALLERS = { limit: 30, windowSec: 3600 };
const PER_IP = { limit: 20, windowSec: 3600 };
const INSTALL = LOGIN_MAIL_BUDGET;
/** One caller's share of reset links mailed in place of a code (FOL-315),
 *  charged on every admitted code request whatever the address, so its state
 *  says nothing about which addresses are unverified. */
const RESET_SHARE = { limit: 10, windowSec: 3600 };

/** What the route started after its answer, so a test can wait for it. */
export const inflight = new Set<Promise<unknown>>();

function later(work: () => Promise<void>): void {
  const run = () => work().catch((err) => opsError("auth.login_code_request_failed", err));
  try {
    after(run);
  } catch {
    // Outside a request scope (a test calling the handler directly).
    const p = run().finally(() => inflight.delete(p));
    inflight.add(p);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!codeSignInAvailable()) return refuse("signing in with an emailed code is not available on this install", 404);
    const body = (await jsonObject(req, { optional: true })) as { email?: string; phone?: string };
    const notText = refuseNonText(body, "email", "phone");
    if (notText) return notText;
    // A number in place of the address: the host's brand texts it, or nothing does.
    const byPhone = typeof body.phone === "string" && body.phone.trim() !== "";
    const brand = hostBrand(req);
    if (byPhone && !smsAvailable(brand)) return refuse("signing in with a mobile number is not available here", 404);
    const phone = byPhone ? normalisePhone(body.phone, brand) : null;
    if (byPhone && !phone) return refuse(brand === "cloudagent" ? "enter an Iranian mobile number (09…)" : "enter a mobile number with its country code (+…)", 400);
    const email = phone ?? (body.email ?? "").trim().toLowerCase();
    if (!phone && (!EMAIL.test(email) || email.length > 254)) return refuse("enter an email address", 400);
    // The limits' keys: the address as before; a number only as a hash, never in the cache whole.
    const limitKey = phone ? `sms-${crypto.createHash("sha256").update(`foldrun-sms:${phone}`).digest("hex").slice(0, 32)}` : email;
    // A full install budget is said now, not after an answer of "sent" (FOL-781).
    const full = await sendBudgetWait("sign-in", { mail: !phone, sms: Boolean(phone) });
    if (full.which) return sendBudgetFullResponse("sign-in", full.which, full.wait);
    const held = req.cookies.get(CHALLENGE_COOKIE)?.value ?? "";
    const challenge = CHALLENGE.test(held) ? held : newChallenge();
    const ip = clientIp(req);
    const gate = codeGateKey(req);
    const origin = publicOrigin(req);
    // The page's brand when it is CloudAgent's; else each mail takes its team's (server/brand.ts).
    const page = pageBrand(req);
    later(async () => {
      // A client the code gate has blocked is mailed nothing; the answer above is the same.
      if (gate && (await codeGateBlocked(gate))) return;
      if (ip && !(await rateLimit(`login-code:ip:${ip}`, PER_IP.limit, PER_IP.windowSec)).allowed) return;
      const byAddress = ip ? `login-code:addr-ip:${limitKey}:${ip}` : `login-code:addr:${limitKey}`;
      if (!(await rateLimit(byAddress, PER_ADDRESS.limit, PER_ADDRESS.windowSec)).allowed) return;
      if (ip && !(await rateLimit(`login-code:addr-all:${limitKey}`, PER_ADDRESS_ALL_CALLERS.limit, PER_ADDRESS_ALL_CALLERS.windowSec)).allowed) return;
      // The install-wide cap is charged only for a real account (inside
      // requestCode, after the lookup): an address nobody holds never spends
      // it, so one client cannot use it up with made-up ones.
      // Charged now, before anything is looked up, for every address alike.
      const resetShare = !ip || (await rateLimit(`login-code:reset-share:ip:${ip}`, RESET_SHARE.limit, RESET_SHARE.windowSec)).allowed;
      // An account whose address is not verified gets the reset link in place
      // of a code (FOL-315): the link verifies the address, a code must not.
      // It is counted with /forgot's reset mail, so the two doors together
      // send one address no more than /forgot alone would.
      const unverified = async (user: UnverifiedUser) => {
        const allowed: { ok: true } | { ok: false; error: string } = resetShare
          ? await resetSendAllowed(user.email, null)
          : { ok: false, error: "this caller's hourly share of reset links in place of a code was reached" };
        if (!allowed.ok) {
          await audit("password.reset_requested", { actor: user.email, tenant: user.tenant, detail: { sent: false, via: "login-code", error: allowed.error } });
          return false;
        }
        const brand = page ?? (await teamBrand(user.tenant));
        const sent = await sendUnverifiedCodeEmail(user.tenant, user.email, resetLink(originFor(origin, brand), user), ip, brand);
        await audit("password.reset_requested", { actor: user.email, tenant: user.tenant, detail: { sent: sent.ok, via: "login-code", ...(sent.ok ? {} : { error: sent.error }) } });
        return sent.ok;
      };
      if (phone) {
        // Texted only to a real, proved number, and only within the text limits (D465), asked after the lookup like the mail budget.
        await requestCode(phone, challenge, Date.now(), () => smsSendAllowed(phone, ip, brand), undefined, brand, "sms");
        return;
      }
      await requestCode(email, challenge, Date.now(), async () => (await rateLimit(INSTALL.key, INSTALL.limit, INSTALL.windowSec)).allowed, unverified, page);
    });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(CHALLENGE_COOKIE, challenge, {
      ...sessionCookieOptions(req, new Date(Date.now() + CODE_MS + 5 * 60_000)),
      path: "/v1/auth/login/code",
    });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
