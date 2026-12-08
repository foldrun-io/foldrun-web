// Sign in with a passkey, step one (FOL-766): a challenge for the browser's
// authenticator. Discoverable credentials, so no address is asked.
//
//   POST /v1/auth/passkeys/signin/options
//     → 200 { challengeId, options } and an HttpOnly cookie the answer must
//       come back with (the challenge is bound to this browser).

import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/platform/cache";
import { errorResponse } from "@/server/api";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { PASSKEY_COOKIE, PASSKEY_COOKIE_PATH, signInOptions } from "@/server/passkeys";
import { sessionCookieOptions } from "@/server/users";

const PER_IP = { limit: 30, windowSec: 15 * 60 };
const UNKNOWN = { limit: 300 };

export async function POST(req: NextRequest) {
  try {
    const ip = clientIp(req);
    // Per caller where the caller is known; otherwise one budget for every
    // caller together, so nobody can make the store write without end.
    const byIp = await rateLimit(ip ? `passkey-options:ip:${ip}` : "passkey-options:unknown", ip ? PER_IP.limit : UNKNOWN.limit, PER_IP.windowSec);
    if (!byIp.allowed) return tooManyAttempts(byIp.retryAfter);
    const { challengeId, options, secret } = await signInOptions(req);
    const res = NextResponse.json({ challengeId, options });
    res.cookies.set(PASSKEY_COOKIE, secret, { ...sessionCookieOptions(req, new Date(Date.now() + 5 * 60 * 1000)), path: PASSKEY_COOKIE_PATH });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
