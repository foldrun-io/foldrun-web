// Where a device sign-in's link lands (RFC 8628 §3.3): on the API's address, which Claude Desktop requires,
// then on to the brand's dashboard page that asks the person. With `code` the page shows it filled in
// (Claude Desktop's, owner 16 Dec 2026); with none, the page asks for it.

import { NextRequest, NextResponse } from "next/server";
import { publicOrigin } from "@/server/auth-flows";
import { normaliseCode } from "@/server/cli-login";

export function GET(req: NextRequest) {
  const page = new URL("/cli/authorize", publicOrigin(req));
  // Only the page's words (Claude Desktop's, not the CLI's); whether the code is Desktop's is the server's answer.
  page.searchParams.set("from", "desktop");
  const code = req.nextUrl.searchParams.get("code");
  if (code && code.length <= 32) page.searchParams.set("code", normaliseCode(code));
  return NextResponse.redirect(page, { status: 302, headers: { "cache-control": "no-store" } });
}
