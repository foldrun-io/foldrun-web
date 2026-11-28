// The readiness probe: has this copy finished starting (migrated, settings
// loaded, imports done)? It answers 503 until then and 200 for the rest of the
// process's life. It never asks the database: a probe that failed whenever
// Postgres was busy took every copy out of the load balancer together, and the
// autoscaler then added copies, each opening more connections (28 Nov 2026,
// FOL-479). A copy that cannot reach the database at boot stays not ready
// and keeps retrying (platform/boot.ts prepareWhenDatabaseAnswers); once
// ready it stays ready, and a request that needs the database answers its
// own error. Open, outside /v1: not part of the API.

import { NextResponse } from "next/server";
import { bootComplete } from "@/platform/boot";

export const dynamic = "force-dynamic";

export function GET() {
  const ready = bootComplete();
  return new NextResponse(ready ? "ready" : "starting", { status: ready ? 200 : 503, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });
}
