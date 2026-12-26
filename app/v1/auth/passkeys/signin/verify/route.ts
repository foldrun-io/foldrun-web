import { versionedJson } from "@/server/api-version";
// Sign in with a passkey, step two (FOL-766): the authenticator's answer.
//
//   POST /v1/auth/passkeys/signin/verify { challengeId, credential }
//     → 200 { ok, tenant, workspace } and a session cookie. A passkey asks
//       for the device's PIN or biometric (user verification required), so
//       it is two factors in one: no authenticator-app step follows, as on
//       cloudhost, and the session starts with its second factor done.
//     → 401 for every failure, in the same words (unknown passkey, another
//       site's, a used or expired challenge, another browser's challenge, a
//       counter that went back, a bad signature).

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { audit } from "@/server/audit";
import { errorResponse, refuse } from "@/server/api";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { finishSignIn, PASSKEY_COOKIE, PASSKEY_COOKIE_PATH, PASSKEY_FAILED, PasskeyRefused } from "@/server/passkeys";
import { findUserById, mintSession, sessionCookieOptions, SESSION_COOKIE } from "@/server/users";
import { listWorkspaces } from "@/lib/store";
import { opsLog } from "@/lib/ops-log.ts";
import { jsonObject } from "@/server/body";

const PER_IP = { limit: 60, windowSec: 60 * 60 };

export async function POST(req: NextRequest) {
  const clear = (res: NextResponse) => {
    res.cookies.set(PASSKEY_COOKIE, "", { ...sessionCookieOptions(req, new Date(0)), path: PASSKEY_COOKIE_PATH, maxAge: 0 });
    return res;
  };
  try {
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`passkey-verify:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) return tooManyAttempts(byIp.retryAfter);
    }
    const body = (await jsonObject(req, { optional: true })) as { challengeId?: unknown; credential?: unknown };
    let found;
    try {
      found = await finishSignIn(req, body, req.cookies.get(PASSKEY_COOKIE)?.value);
    } catch (e) {
      if (!(e instanceof PasskeyRefused)) throw e;
      opsLog("warn", "auth.refused", { surface: "passkey", reason: e.reason, status: 401 });
      void audit("login.refused", { actor: "(passkey)", detail: { reason: e.reason, method: "passkey" } }).catch(() => {});
      return clear(refuse(PASSKEY_FAILED, 401));
    }
    const user = await findUserById(found.userId);
    if (!user) return clear(refuse(PASSKEY_FAILED, 401));
    const session = await mintSession(user, req.headers.get("user-agent"), { method: "passkey", mfa: true, origin: requestOriginFull(req) });
    await audit("login", { actor: user.email, tenant: user.tenant, subject: session.sessionId, detail: { method: "passkey", passkey: found.passkey.id } });
    const res = versionedJson(req, { ok: true, tenant: user.tenant, workspace: listWorkspaces(user.tenant)[0]?.name ?? null });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    return clear(res);
  } catch (err) {
    return errorResponse(err);
  }
}
