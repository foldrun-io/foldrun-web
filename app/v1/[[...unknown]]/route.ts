// Any /v1 path no route takes (9 Dec 2026, a customer's report): Next's own
// not-found page answered it, HTML with a 404, so a program that asked for a
// route that does not exist could not read why. This catch-all is the last
// route Next tries — every real route, the hosted overlay's included, wins
// over it — and answers the refusal every route gives, in the caller's error
// shape (server/error-shape.ts). It is no part of the API: the spec, the
// docs check and the route lists leave it out (scripts/gen-openapi.mjs
// FALLBACK_ROUTE). Optional ([[…]]), so a bare /v1 is answered too. A
// wrong method on a real route stays Next's 405.

import { NextRequest } from "next/server";
import { ApiError, errorResponse } from "@/server/api";
import { unservedSdkRoute } from "@/platform/gateway-boundary";

export const dynamic = "force-dynamic";

function noSuchRoute(req: NextRequest) {
  // An Anthropic SDK route foldrun does not serve: what to use instead (FOL-510).
  const unserved = unservedSdkRoute(req.nextUrl.pathname);
  const res = unserved
    ? errorResponse(Object.assign(new ApiError(unserved, 404), { code: "route_not_offered" }))
    : errorResponse(new ApiError(`no route ${req.method} ${req.nextUrl.pathname} — the routes are listed at /v1/openapi.json`, 404));
  if (unserved) res.headers.set("x-should-retry", "false");
  // Its body is in the caller's shape and its id the request's: no cache
  // may hand it to another caller (Codex).
  res.headers.set("cache-control", "no-store");
  return res;
}

export const GET = noSuchRoute;
export const POST = noSuchRoute;
export const PUT = noSuchRoute;
export const PATCH = noSuchRoute;
export const DELETE = noSuchRoute;
// Next answers OPTIONS on its own for a route that does not export it; here
// that would be a 204 for a path that is not there.
export const OPTIONS = noSuchRoute;
