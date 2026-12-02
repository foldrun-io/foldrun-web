// This install's client ID metadata document (FOL-677): an authorization
// server that takes a URL as client_id reads foldrun's name and redirect URL
// from here when a person connects an MCP server. Open: the authorization
// server fetches it with no credential. It names only the install's own
// callback, so nothing it says can send a consent anywhere else.

import { NextRequest, NextResponse } from "next/server";
import { clientMetadataDocument } from "@/lib/oauth-mcp";
import { callbackUri } from "@/server/oauth-browser";
import { publicOrigin } from "@/server/auth-flows";

export async function GET(req: NextRequest) {
  const doc = clientMetadataDocument(`${publicOrigin(req)}/v1/oauth/client-metadata`, [callbackUri(req)]);
  return NextResponse.json(doc, { headers: { "cache-control": "public, max-age=3600" } });
}
