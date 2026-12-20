import type { NextRequest } from "next/server";
import { liveRequest, type LiveContext } from "@/server/live-control";

// Input is transient, sensitive and bound to one frame and sequence. Never
// persist or replay it on retry. Read status and wait for a fresh frame.
export async function POST(req: NextRequest, ctx: LiveContext) {
  return liveRequest(req, ctx, "input");
}
