// The status routes' shared edges: who may read them cross-origin, and where
// the public status page lives.
//
// GET /v1/status and /v1/status/history are open — no session, no key —
// because the page that shows them is a static page on another origin
// (foldrun.io/status), and because a status page that needs a login is no
// use on the day the login is what is broken. They say nothing an outsider
// can use: a level per component, a sentence, and what the operator posted.

import { NextResponse, type NextRequest } from "next/server";
import { brandFacts, type Brand } from "@/platform/team-brand";

/** The origins allowed to read the open status routes from a browser. */
export function statusOrigins(): string[] {
  const env = process.env.FOLDRUN_STATUS_ORIGINS;
  if (env) return env.split(",").map((s) => s.trim()).filter(Boolean);
  const own = ["https://foldrun.io", "https://www.foldrun.io", "https://status.foldrun.io", "https://docs.foldrun.io"];
  // CloudAgent's status page, where set, reads the same feed.
  const ca = brandFacts("cloudagent").status;
  try {
    return ca ? [...own, new URL(ca).origin] : own;
  } catch {
    return own;
  }
}

/** The public status page, for the dashboard's links. */
export function statusPageUrl(): string {
  return process.env.FOLDRUN_STATUS_PAGE_URL || "https://foldrun.io/status/";
}

/** The status page a page of this brand links to: foldrun's as always;
 *  CloudAgent's own setting, or none (null: no link on CloudAgent's pages). */
export function brandStatusPageUrl(brand: Brand): string | null {
  return brand === "cloudagent" ? brandFacts(brand).status : statusPageUrl();
}

/** CORS for an open GET: the allowed origin echoed, never `*` with
 *  credentials, and Vary so a cache does not hand one origin's answer to
 *  another. A request from anywhere else still gets the body — CORS only
 *  decides whether a browser lets the page read it. Exact matches only: no
 *  suffix, no pattern, and an opaque origin ("null") is never on a list.
 *  Shared by every open read a static site fetches (/v1/status, /v1/signup). */
export function withOpenCors(req: NextRequest, res: NextResponse, origins: string[]): NextResponse {
  const origin = req.headers.get("origin");
  if (origin && origin !== "null" && origins.includes(origin)) {
    res.headers.set("access-control-allow-origin", origin);
    res.headers.set("access-control-allow-methods", "GET, OPTIONS");
    res.headers.set("access-control-max-age", "600");
  }
  res.headers.append("vary", "Origin");
  return res;
}

export function withStatusCors(req: NextRequest, res: NextResponse): NextResponse {
  return withOpenCors(req, res, statusOrigins());
}

export function statusPreflight(req: NextRequest): NextResponse {
  return withStatusCors(req, new NextResponse(null, { status: 204 }));
}
