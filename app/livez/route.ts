// The liveness probe: this process answers. It reads nothing — no database,
// no Redis, no session, no settings — so it cannot fail because something
// else is busy, and a copy is only ever restarted for being stuck itself.
// Before this the cluster had no liveness probe on the dashboard, and its
// readiness probe was the one that took copies out when Postgres was full
// (28 Nov 2026, FOL-479). Open, outside /v1: not part of the API.

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return new NextResponse("ok", { headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });
}
