import type { NextRequest } from "next/server";
import { idempotent } from "@/server/idempotency";
import { liveRequest, type LiveContext } from "@/server/live-control";

export async function GET(req: NextRequest, ctx: LiveContext) {
  return liveRequest(req, ctx, "status");
}
export async function POST(req: NextRequest, ctx: LiveContext) {
  // Only take/release are replayable. Renew extends a moving heartbeat:
  // after uncertainty read status and wait for a fresh frame.
  return liveRequest(req, ctx, "control", (run, bytes) => {
    return idempotent(req, run, { fingerprint: async () => bytes });
  });
}
