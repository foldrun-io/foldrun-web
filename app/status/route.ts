// /status on the dashboard's own host: to the public status page, which is
// a static page on the site (and so still loads when this host does not).
// Open — the proxy's matcher does not cover it. On CloudAgent's hosts:
// CloudAgent's own status page, or none (404), never foldrun's.

import { NextResponse, type NextRequest } from "next/server";
import { brandStatusPageUrl } from "@/server/status";
import { hostBrand } from "@/server/brand";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const to = brandStatusPageUrl(hostBrand(req));
  return to ? NextResponse.redirect(to, 307) : new NextResponse(null, { status: 404 });
}
