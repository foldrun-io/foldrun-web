// Signing an app out (RFC 7009): the app sends the key its sign-in gave it, and that key is revoked. Only a
// sign-in's key: one made by hand and pasted into an app is the person's to revoke on the API keys page.
// Always 200, whatever the token was (§2.2), so the answer tells a caller nothing about it.
//
//   POST token=<key>[&token_type_hint=access_token]

import { NextRequest } from "next/server";
import { revokeSignInKey } from "@/server/auth";
import { audit } from "@/server/audit";
import { errorResponse } from "@/server/api";
import { oauthError, oauthParams } from "@/server/oauth-sign-in";

export async function POST(req: NextRequest) {
  try {
    const p = await oauthParams(req);
    if (!p || !p.token) return oauthError("invalid_request", "token is required");
    const gone = await revokeSignInKey(p.token);
    if (gone) await audit("apikey.revoked", { actor: gone.createdBy ?? "sign-out", tenant: gone.tenant, subject: gone.id, detail: { label: gone.label, prefix: gone.prefix, via: "sign-out" } });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
