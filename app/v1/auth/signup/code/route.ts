// Sign up without a password, step one (FOL-531, as cloudhost's sign-up,
// D49/D54): a code to the email and, where this host's brand texts, a code
// to the mobile number.
//
//   POST /v1/auth/signup/code { email, phone? }
//     → 200 { ok: true, phone: boolean } and a challenge cookie, the same for
//       every address and number. `phone`: whether this host took a number
//       (it must be given where it does: 400 without it).
//     → 403 when sign-up is closed here (the same sentence for everyone),
//       404 where this install sends no mail (no code sign-up; the form with
//       a password stays).
//
// An address or a number that already belongs to someone gets no code, and
// the answer is the same; the page says that an address with an account gets
// none. The codes go after the answer (login/code's stance), and are checked
// by POST /v1/auth/signup/code/verify, which makes the account. The older
// one-POST sign-up (POST /v1/auth/signup, a password) still works.

import { NextRequest, NextResponse, after } from "next/server";
import { rateLimit } from "@/platform/cache";
import { errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { jsonObject } from "@/server/body";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { opsError, opsLog } from "@/lib/ops-log.ts";
import { hostBrand } from "@/server/brand";
import { codeSignInAvailable } from "@/server/login-codes";
import { CHALLENGE, SIGNUP_COOKIE, issueSignupCodes, markContactSent, newChallenge, phoneTaken } from "@/server/contact-codes";
import { normalisePhone } from "@/server/phone-numbers";
import { sendSmsCode, smsAvailable, smsSendAllowed } from "@/server/sms";
import { findUser, hasUsers, sessionCookieOptions, setupTokenRequired } from "@/server/users";
import { signupModesSeated } from "@/server/signup";
import { assertSignupAllowed } from "@/platform/signup";
import { platformSend } from "@/server/email";
import { BRAND_NAMES } from "@/platform/team-brand";
import { CODE_MS, CODE_LIFETIME_TEXT } from "@/server/code-lifetime";
import { signUpCodeMail } from "@/server/mail-fa";
import { codeGateBlocked, codeGateKey } from "@/server/code-gate";
import { SIGNUP_MAIL_BUDGET, sendBudgetFullResponse, sendBudgetWait } from "@/server/send-budget";

const EMAIL = /^[^@\s:,]+@[^@\s:,]+\.[^@\s:,]+$/;
/** The password sign-up's own limits (POST /v1/auth/signup), shared: another door to the same thing. */
const PER_EMAIL = { limit: 5, windowSec: 15 * 60 };
const PER_IP = { limit: 20, windowSec: 15 * 60 };
/** Sign-up's own hourly mail budget: anyone may ask, for any address, so it
 *  never draws on the sign-in codes' (login/code's "login-code:sends"). */
const INSTALL = SIGNUP_MAIL_BUDGET;

/** The sign-up code mail: the code in the body only, never the subject. */
const signupMailText = (code: string, brand: string) =>
  `Your ${brand} sign-up code is ${code}\n\n` +
  `It works for ${CODE_LIFETIME_TEXT}, once, in the browser where you asked for it.\n` +
  `If you did not ask for it, ignore this email: no organization is made without it.\n`;

export const inflight = new Set<Promise<unknown>>();
function later(work: () => Promise<void>): void {
  const run = () => work().catch((err) => opsError("auth.signup_code_failed", err));
  try {
    after(run);
  } catch {
    const p = run().finally(() => inflight.delete(p));
    inflight.add(p);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!codeSignInAvailable()) return refuse("signing up with a code is not available on this install", 404);
    const body = (await jsonObject(req, { optional: true })) as { email?: string; phone?: string };
    const notText = refuseNonText(body, "email", "phone");
    if (notText) return notText;
    const brand = hostBrand(req);
    // Closed for everyone before anything about the address (createUser asks again with it).
    assertSignupAllowed({ joining: false, request: "free", modes: await signupModesSeated(await hasUsers(), brand), accountExists: false, emailTaken: false, nameTaken: false });
    // The install's first account comes through its setup link, with a password.
    if (await setupTokenRequired()) return refuse("this install's first organization needs its setup link", 403);
    const email = (body.email ?? "").trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) return refuse("enter an email address", 400);
    const texts = smsAvailable(brand);
    const phone = texts ? normalisePhone(body.phone, brand) : null;
    if (texts && !phone) return refuse(brand === "cloudagent" ? "enter an Iranian mobile number (09…)" : "enter a mobile number with its country code (+…)", 400);
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`signup:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) return tooManyAttempts(byIp.retryAfter);
    }
    const byEmail = await rateLimit(`signup:email:${email}`, PER_EMAIL.limit, PER_EMAIL.windowSec);
    if (!byEmail.allowed) return tooManyAttempts(byEmail.retryAfter);

    // A full install budget is said now, not after an answer of "sent" (FOL-781).
    const full = await sendBudgetWait("sign-up", { mail: true, sms: Boolean(phone) });
    if (full.which) return sendBudgetFullResponse("sign-up", full.which, full.wait);

    const held = req.cookies.get(SIGNUP_COOKIE)?.value ?? "";
    const challenge = CHALLENGE.test(held) ? held : newChallenge();
    const gate = codeGateKey(req);
    later(async () => {
      if (gate && (await codeGateBlocked(gate))) return;
      // Someone's already: no code to either, and the answer above was the same.
      if (await findUser(email)) return;
      // A number someone already holds is texted nothing, but the address
      // still gets its mail, so the mail's arriving says nothing about the
      // number; without the texted code the pair never verifies.
      const numberTaken = phone ? await phoneTaken(phone) : false;
      const issued = await issueSignupCodes(email, phone, challenge, brand);
      if ("why" in issued) return;
      // Every message must go, within its budget, or the codes are no codes.
      // The text (the costly one) is asked first, then the mail.
      if ((phone && !numberTaken && !(await smsSendAllowed(phone, ip, brand, "sign-up"))) || !(await rateLimit(INSTALL.key, INSTALL.limit, INSTALL.windowSec)).allowed) {
        await markContactSent("signup", issued.binding, false);
        return;
      }
      const name = BRAND_NAMES[brand];
      const fa = brand === "cloudagent" ? signUpCodeMail(issued.emailCode!, name) : null;
      const mailed = await platformSend("", email, fa?.subject ?? `Your ${name} sign-up code`, fa?.text ?? signupMailText(issued.emailCode!, name), undefined, "security", undefined, brand);
      const texted = phone && !numberTaken ? await sendSmsCode(brand, phone, issued.phoneCode!) : true;
      if (!mailed.ok) opsLog("warn", "auth.signup_code_not_sent", { reason: "mail" });
      await markContactSent("signup", issued.binding, mailed.ok && texted);
    });
    const res = NextResponse.json({ ok: true, phone: texts });
    res.cookies.set(SIGNUP_COOKIE, challenge, { ...sessionCookieOptions(req, new Date(Date.now() + CODE_MS + 5 * 60_000)), path: "/v1/auth/signup/code" });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
