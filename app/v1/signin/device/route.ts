// Signing Claude Desktop in, step one (server/oauth-sign-in.ts): the device authorization request (RFC 8628
// §3.1), as Desktop sends it to a gateway that runs its own sign-in — a form POST with no client id.
//
//   POST → { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval }
//
// Open on purpose: there is no credential yet. Every link is on the address Desktop was given (it refuses
// any other); the link opens the brand's dashboard with the code filled in (owner, 16 Dec 2026).

import { NextRequest } from "next/server";
import { beginCliLogin, requestOrigin, POLL_SECONDS, SignInsFull } from "@/server/cli-login";
import { errorResponse } from "@/server/api";
import { limitSignInStart } from "@/server/sign-in-limit";
import { signInBase } from "@/server/sign-in-base";

function busy(description: string, after: number): Response {
  return new Response(JSON.stringify({ error: "temporarily_unavailable", error_description: description, retry_after: after }), {
    status: 429,
    headers: { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(after) },
  });
}

export async function POST(req: NextRequest) {
  try {
    // Refusals in OAuth's shape, which Desktop reads (Codex), each a 429 with its wait in the header and the body
    // (the API's rate-limit answer: error, retry_after).
    const limited = await limitSignInStart(req);
    if (limited) return busy("too many sign-ins started from this address — wait a few minutes and try again", Number(limited.headers.get("retry-after")) || 60);
    let row;
    try {
      row = await beginCliLogin("", requestOrigin(req), { desktop: true });
    } catch (err) {
      if (err instanceof SignInsFull) return busy("too many sign-ins are waiting — try again in a few minutes", 60);
      throw err;
    }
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
