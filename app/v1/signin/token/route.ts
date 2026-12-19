// Signing an app in, the last step (server/oauth-sign-in.ts): the token request (RFC 6749 §4.1.3, RFC 8628
// §3.4). Form-encoded, or JSON as Claude Code sends it. What comes back is an API key, once: the row goes on
// the first collect.
//
//   grant_type=authorization_code  code, code_verifier, redirect_uri, client_id   (the CLI)
//   grant_type=urn:ietf:params:oauth:grant-type:device_code  device_code          (Claude Desktop)
//
//   → { access_token, token_type: "Bearer", expires_in, scope, email, account: { email_address, team, role } }
//   | { error: authorization_pending | expired_token | access_denied | invalid_grant | …, error_description }

import { NextRequest } from "next/server";
import { acknowledgeCliLogin, pollCliLogin } from "@/server/cli-login";
import { revokeApiKey } from "@/server/auth";
import { errorResponse } from "@/server/api";
import { oauthError, oauthParams, tokenAnswer, verifierMatches } from "@/server/oauth-sign-in";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export async function POST(req: NextRequest) {
  try {
    const p = await oauthParams(req);
    if (!p) return oauthError("invalid_request", "expected a form-encoded or JSON body, each parameter once");
    if (p.grant_type === "foldrun_receipt") {
      const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
      if (!token || !p.code) return oauthError("invalid_request", "receipt and issued key required");
      await acknowledgeCliLogin(p.code, token);
      return new Response(null, { status: 204 });
    }
    if (p.grant_type === DEVICE_GRANT) {
      if (!p.device_code) return oauthError("invalid_request", "device_code is required");
      const r = await pollCliLogin(p.device_code, "device");
      if (r.status === "pending") return oauthError("authorization_pending", "waiting for the person to approve the sign-in");
      if (r.status === "expired") return oauthError("expired_token", "this sign-in expired — start it again");
      if (r.status === "denied") return oauthError("access_denied", "the sign-in was denied in the browser");
      return tokenAnswer(req, r.grant);
    }
    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.code_verifier || !p.redirect_uri || !p.client_id) return oauthError("invalid_request", "code, code_verifier, redirect_uri and client_id are required");
      const replay = req.headers.get("x-foldrun-receipt") === "1";
      const r = await pollCliLogin(p.code, "pkce", replay);
      if (r.status !== "approved") return oauthError("invalid_grant", "this code is not one that can be used — it may have expired, been used, or not been approved");
      const b = r.grant.pkce;
      // The code is spent whatever happens next: one that comes with the wrong verifier, redirect or client
      // revokes the key it would have handed over (RFC 6749 §4.1.2, §10.5).
      if (!b || b.clientId !== p.client_id || b.redirectUri !== p.redirect_uri || !verifierMatches(p.code_verifier, b.challenge)) {
        if (r.grant.keyId) await revokeApiKey(r.grant.tenant, r.grant.keyId).catch(() => {});
        return oauthError("invalid_grant", "the code does not match this request (verifier, redirect_uri or client_id)");
      }
      const res = tokenAnswer(req, r.grant);
      if (replay) res.headers.set("x-foldrun-receipt", "1");
      return res;
    }
    return oauthError("unsupported_grant_type", `grant_type must be authorization_code or ${DEVICE_GRANT}`);
  } catch (err) {
    return errorResponse(err);
  }
}
