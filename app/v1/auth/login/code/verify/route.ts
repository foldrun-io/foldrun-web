import { versionedJson } from "@/server/api-version";
// Sign in with an emailed code, step two (FOL-185): the code typed back.
//
//   POST /v1/auth/login/code/verify { email, code }
//     → 200 { ok, tenant, workspace } and a session cookie, like a password
//       sign-in; or 200 { ok, mfa: true, challenge } when a second factor is
//       on — the code replaces the password, not the second factor, so the
//       challenge goes to /v1/auth/mfa/verify as it does after a password.
//     → 401 for every failure, in the same words (wrong, expired, from
//       another browser, locked, no such address, address not verified).
//   POST /v1/auth/login/code/verify { phone, code } — the texted code
//     (FOL-531), the same answers. A texted code proves the number, not the
//     address: it never links a waiting GitHub / GitLab sign-in.
//
// Limited per caller before anything is looked up; the per-code and
// per-address limits are in server/login-codes.ts. A client that has failed
// four times in fifteen minutes, whatever the codes and addresses, is refused
// for five (server/code-gate.ts) in the same words as any other failure.

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { audit } from "@/server/audit";
import { errorResponse, refuse } from "@/server/api";
import { refuseNonText } from "@/server/auth-input";
import { mintToken, hashFingerprint, CHALLENGE_TTL_MS } from "@/server/auth-tokens";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { CHALLENGE, CHALLENGE_COOKIE, CODE_FAILED, codeSignInAvailable, holdFloor, verifyCode } from "@/server/login-codes";
import { codeGateBlocked, codeGateFailed, codeGateKey } from "@/server/code-gate";
import { findUserById, mintSession, sessionCookieOptions, SESSION_COOKIE } from "@/server/users";
import { listWorkspaces } from "@/lib/store";
import { opsLog } from "@/lib/ops-log.ts";
import { jsonObject } from "@/server/body";
import { completePendingLink } from "@/server/provider-sign-in";
import { hostBrand } from "@/server/brand";
import { normalisePhone } from "@/server/phone-numbers";
import { smsAvailable } from "@/server/sms";

const PER_IP = { limit: 40, windowSec: 15 * 60 };

export async function POST(req: NextRequest) {
  try {
    if (!codeSignInAvailable()) return refuse("signing in with an emailed code is not available on this install", 404);
    const started = performance.now();
    // A blocked client is refused before anything is read or looked up: not
    // even the right code gets through, or the block would not slow a guess.
    const gate = codeGateKey(req);
    if (gate && (await codeGateBlocked(gate))) {
      await holdFloor(started);
      return refuse(CODE_FAILED, 401);
    }
    const body = (await jsonObject(req, { optional: true })) as { email?: string; phone?: string; code?: string };
    const notText = refuseNonText(body, "email", "phone", "code");
    if (notText) return notText;
    const byPhone = typeof body.phone === "string" && body.phone.trim() !== "";
    const brand = hostBrand(req);
    if (byPhone && !smsAvailable(brand)) return refuse("signing in with a mobile number is not available here", 404);
    // A number this brand does not take finds no one: the same 401, after the same floor.
    const phone = byPhone ? normalisePhone(body.phone, brand) ?? "+0" : null;
    const channel = phone ? "sms" : "email";
    const method = phone ? "sms-code" : "email-code";
    const email = phone ?? (body.email ?? "").trim().toLowerCase();
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`login-code-verify:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) {
        return tooManyAttempts(byIp.retryAfter);
      }
    }
    const held = req.cookies.get(CHALLENGE_COOKIE)?.value ?? "";
    const challenge = CHALLENGE.test(held) ? held : "";
    const verdict = await verifyCode(email, body.code ?? "", challenge, Date.now(), channel);
    if (!verdict.ok) {
      if (gate) await codeGateFailed(gate);
      // On the logs, never awaited and never naming the address: the answer's
      // timing must not say whether the address has an account.
      void audit("login.refused", { actor: phone ? "(mobile)" : email || "(none)", detail: { reason: "bad-code", method } }).catch(() => {});
      opsLog("warn", "auth.refused", { surface: "login-code", reason: verdict.reason, status: 401 });
      return refuse(CODE_FAILED, 401);
    }
    const user = await findUserById(verdict.userId);
    if (!user) return refuse(CODE_FAILED, 401);

    const done = (res: NextResponse) => {
      res.cookies.set(CHALLENGE_COOKIE, "", { ...sessionCookieOptions(req, new Date(0)), path: "/v1/auth/login/code", maxAge: 0 });
      return res;
    };
    // A second factor is on: the code bought a challenge, not a session. The
    // challenge remembers how the person got this far, for the audit and the
    // session list.
    if (user.mfaSecret) {
      const challengeToken = mintToken("mfa-challenge", { u: user.id, m: method, h: hashFingerprint(user.hash) }, CHALLENGE_TTL_MS);
      return done(versionedJson(req, { ok: true, mfa: true, challenge: challengeToken }));
    }
    const session = await mintSession(user, req.headers.get("user-agent"), { method, origin: requestOriginFull(req) });
    await audit("login", { actor: user.email, tenant: user.tenant, subject: session.sessionId, detail: { method } });
    const res = versionedJson(req, { ok: true, tenant: user.tenant, workspace: listWorkspaces(user.tenant)[0]?.name ?? null });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    // The code proved this address in this browser: a GitHub / GitLab sign-in
    // that found it waiting is linked now (FOL-539; with an authenticator, after it).
    if (channel === "email") await completePendingLink(req, res, user);
    return done(res);
  } catch (err) {
    return errorResponse(err);
  }
}
