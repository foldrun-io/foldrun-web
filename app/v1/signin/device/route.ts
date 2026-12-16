// Signing Claude Desktop in, step one (server/oauth-sign-in.ts): the device authorization request (RFC 8628
// §3.1), as Desktop sends it to a gateway that runs its own sign-in — a form POST with no client id.
//
//   POST → { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval }
//
// Open on purpose: there is no credential yet. Every link is on the address Desktop was given (it refuses
// any other); the link opens the brand's dashboard with the code filled in (owner, 16 Dec 2026).

import { NextRequest } from "next/server";
import { beginCliLogin, requestOrigin, POLL_SECONDS } from "@/server/cli-login";
import { errorResponse } from "@/server/api";
import { limitSignInStart } from "@/server/sign-in-limit";
import { signInBase } from "@/server/sign-in-base";

export async function POST(req: NextRequest) {
  try {
    const limited = await limitSignInStart(req);
    if (limited) return limited;
    const row = await beginCliLogin("", requestOrigin(req), { desktop: true });
    const base = signInBase(req);
    const verify = `${base}/v1/signin/verify`;
    // How long Desktop should poll: the row's whole life (eleven minutes), a minute past the ten it can be approved
    // in, so an approval in the last second is still collected (Codex).
    const left = Math.max(1, Math.floor((Date.parse(row.expiresAt) - Date.now()) / 1000));
    const body = {
      device_code: row.id,
      user_code: row.code,
      verification_uri: verify,
      verification_uri_complete: `${verify}?code=${encodeURIComponent(row.code)}`,
      expires_in: left,
      interval: POLL_SECONDS,
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
