// RFC 8414. Two documents, by the name asked:
//
// - The dashboard's own (dash.foldrun.io, dash.cloudagent.ir): the MCP OAuth endpoints, PKCE S256 only,
//   registration open and Client ID Metadata Documents accepted (server/mcp-oauth.ts). An MCP client finds
//   it through the protected-resource document (RFC 9728), which names the dashboard as its issuer.
// - The API's names (api.foldrun.io, api.cloudagent.ir, the Iran front): signing an app in to the gateway
//   (server/oauth-sign-in.ts) — `foldrun login` and Claude Desktop's "Interactive sign-in", which reads
//   this document at the base URL it was given and refuses any endpoint on another origin (16 Dec 2026).
//   It used to answer the dashboard's document here, whose issuer is not this address (RFC 8414 §3.3).
//
// Beside it, /.well-known/openid-configuration is the workload-identity issuer's — a different thing.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { publicOrigin } from "@/server/auth-flows";
import { authorizationServerMetadata, aliasReached } from "@/server/mcp-oauth";
import { gatewayAuthorizationServer } from "@/server/oauth-sign-in";
import { OPEN_CORS, preflight } from "@/server/mcp-oauth-http";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const origin = publicOrigin(req);
  const api = aliasReached(origin, req.headers);
  // One URL, two bodies by Host: shared caches key on the URL, so `Vary` keeps them apart.
  const headers = { ...OPEN_CORS, "cache-control": "public, max-age=300", vary: "host, x-forwarded-host, x-foldrun-front" };
  return NextResponse.json(api ? gatewayAuthorizationServer(api) : authorizationServerMetadata(origin), { headers });
}

export const OPTIONS = preflight;
