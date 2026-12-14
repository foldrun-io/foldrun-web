// RFC 9728 for the REST API (FOL-682): what `<issuer>/v1` is, which server
// signs an app in for it, and the scopes an app may ask for
// (server/oauth-app-scopes.ts). The authorization server is the one /v1/mcp
// uses (server/mcp-oauth.ts); /.well-known/oauth-protected-resource/v1/mcp
// beside it describes /v1/mcp.

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { publicOrigin } from "@/server/auth-flows";
import { hostBrand } from "@/server/brand";
import { apiResourceMetadata } from "@/server/mcp-oauth";
import { OPEN_CORS, preflight } from "@/server/mcp-oauth-http";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return NextResponse.json(apiResourceMetadata(publicOrigin(req), hostBrand(req), req.headers), { headers: { ...OPEN_CORS, "cache-control": "public, max-age=300", vary: "host, x-forwarded-host, x-foldrun-front" } });
}

export const OPTIONS = preflight;
