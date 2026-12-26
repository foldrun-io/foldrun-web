import { versionedJson } from "@/server/api-version";
// Sign up without a password, step two (FOL-531, cloudhost D54): both codes
// typed back from the browser that asked; the person, their team and a
// session are made, the address and number recorded as proved.
//
//   POST /v1/auth/signup/code/verify { email, emailCode, phone?, phoneCode? }
//     → 200 { ok, tenant, workspace, phone } and a session cookie.
//       `phone`: whether the number was recorded (false only when someone
//       proved the same number in the seconds between).
//     → 401 for every wrong, expired, spent or other-browser code, in one
//       sentence; three wrong tries spend the pair.
//     → 409 when the address got an account meanwhile (sign in instead).
//
// The team is named as a GitHub sign-up's is (provider-sign-in.ts): from the
// address, made free if taken (cloudhost makes a personal team the same way);
// it is renamed in team settings. There is no password: the login gets a
// random one nobody is told, and signs in by code, number or passkey.

import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { rateLimit, rateLimitPeek } from "@/platform/cache";
import { errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { jsonObject } from "@/server/body";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { opsLog } from "@/lib/ops-log.ts";
import { audit } from "@/server/audit";
import { hostBrand } from "@/server/brand";
import { codeSignInAvailable, holdFloor } from "@/server/login-codes";
import { CHALLENGE, CONTACT_CODE_FAILED, SIGNUP_COOKIE, checkSignupCodes, setUserPhone } from "@/server/contact-codes";
import { normalisePhone, maskPhone } from "@/server/phone-numbers";
import { smsAvailable } from "@/server/sms";
import { codeGateBlocked, codeGateFailed, codeGateKey } from "@/server/code-gate";
import { createUserWithoutPassword, findUser, findUserById, freeAccountNameFor, hasUsers, mintSession, recordSignupOrigin, sessionCookieOptions, setEmailVerified, SESSION_COOKIE, type UserRecord } from "@/server/users";
import { NAME_TAKEN } from "@/server/account-names";
import { landingProject } from "@/server/landing-project";
import { grantTrialIfEarned } from "@/server/trial";
import { opsError } from "@/lib/ops-log.ts";
import { signupModesSeated } from "@/server/signup";
import { assertSignupAllowed } from "@/platform/signup";

const PER_IP = { limit: 40, windowSec: 15 * 60 };
/** Wrong sign-up codes for one address, across every request and browser, a
 *  day: past it the address takes no code until the day is out, so a guesser
 *  asking again and again cannot add up tries (a new pair resets only its own
 *  three). Sign-in has the per-person lock for the same. */
const WRONG_PER_ADDRESS = { limit: 10, windowSec: 86_400 };

export async function POST(req: NextRequest) {
  try {
    if (!codeSignInAvailable()) return refuse("signing up with a code is not available on this install", 404);
    const started = performance.now();
    const gate = codeGateKey(req);
    if (gate && (await codeGateBlocked(gate))) {
      await holdFloor(started);
      return refuse(CONTACT_CODE_FAILED, 401);
    }
    const body = (await jsonObject(req, { optional: true })) as { email?: string; emailCode?: string; phone?: string; phoneCode?: string };
    const notText = refuseNonText(body, "email", "emailCode", "phone", "phoneCode");
    if (notText) return notText;
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`signup-code-verify:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) return tooManyAttempts(byIp.retryAfter);
    }
    const brand = hostBrand(req);
    // Closed or full for everyone alike, before the code or the address is looked at (FOL-534): the last place
    // may have gone since the code was sent. createUser asks again, under the lock.
    assertSignupAllowed({ joining: false, request: "free", modes: await signupModesSeated(await hasUsers(), brand), accountExists: false, emailTaken: false, nameTaken: false });
    const email = (body.email ?? "").trim().toLowerCase();
    const phone = smsAvailable(brand) ? normalisePhone(body.phone, brand) : null;
    const held = req.cookies.get(SIGNUP_COOKIE)?.value ?? "";
    const wrongKey = `signup-code:wrong:${crypto.createHash("sha256").update(email).digest("hex").slice(0, 32)}`;
    const spent = !(await rateLimitPeek(wrongKey, WRONG_PER_ADDRESS.limit, WRONG_PER_ADDRESS.windowSec)).allowed;
    const verdict = spent ? ({ ok: false, reason: "locked" } as const) : await checkSignupCodes({ email, emailCode: body.emailCode, phone, phoneCode: body.phoneCode }, CHALLENGE.test(held) ? held : "", brand);
    if (!verdict.ok) {
      if (verdict.reason === "wrong") await rateLimit(wrongKey, WRONG_PER_ADDRESS.limit, WRONG_PER_ADDRESS.windowSec);
      if (gate) await codeGateFailed(gate);
      opsLog("warn", "auth.refused", { surface: "signup-code", reason: verdict.reason, status: 401 });
      await holdFloor(started);
      return refuse(CONTACT_CODE_FAILED, 401);
    }
    if (await findUser(email)) return refuse("this address already has an organization — sign in instead", 409);

    let user: UserRecord | null = null;
    for (let tries = 0; tries < 3 && !user; tries++) {
      const name = await freeAccountNameFor(email.split("@")[0], email);
      if (!name) break;
      try {
        user = await createUserWithoutPassword(email, name, { request: "free", brand });
      } catch (err) {
        if (err instanceof Error && err.message === NAME_TAKEN) continue; // taken between the look and the write
        throw err;
      }
    }
    if (!user) return refuse("no free organization name could be found for this address — sign up again", 409);
    // The code proved the inbox, as the confirmation link does.
    await setEmailVerified(user.id, user.email);
    await audit("organization.created", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { admission: user.admission ?? null, via: verdict.phone ? "email+sms-code" : "email-code" } });
    let phoneKept = false;
    if (verdict.phone) {
      phoneKept = (await setUserPhone(user.id, verdict.phone)) === "ok";
      if (phoneKept) await audit("phone.added", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { phone: maskPhone(verdict.phone), at: "sign-up" } });
    }
    await grantTrialIfEarned(user).catch((err) => opsError("auth.signup_trial_not_granted", err, { tenant: user!.tenant }, "warn"));
    const workspace = await landingProject(user.tenant);
    const fresh = (await findUserById(user.id)) ?? user;
    const origin = requestOriginFull(req);
    const session = await mintSession(fresh, req.headers.get("user-agent"), { method: "email-code", origin });
    recordSignupOrigin(fresh.id, origin);
    await audit("login", { actor: fresh.email, tenant: fresh.tenant, subject: session.sessionId, detail: { method: "email-code", at: "sign-up" } });
    const res = versionedJson(req, { ok: true, tenant: fresh.tenant, workspace, phone: phoneKept });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    res.cookies.set(SIGNUP_COOKIE, "", { ...sessionCookieOptions(req, new Date(0)), path: "/v1/auth/signup/code", maxAge: 0 });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
