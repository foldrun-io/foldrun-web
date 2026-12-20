import { sharedRunRefusal } from "@/server/shared-agent";
import { NextRequest, NextResponse } from "next/server";
import { requireTenant, errorResponse, refuse } from "@/server/api";
import { readRun } from "@/lib/store";
import { getLiveFrame, liveAgents } from "@/platform/live-view";

// The live view: what a step's browser shows while the step runs. The
// web tool's browse action streams frames through the step's egress lease
// (platform/live-view.ts); this hands the newest one to the run page.
//
//   GET …/live               → { agents: { <agent>: <last frame at> }, browsers: { <agent>: <launch> } }
//   GET …/live?agent=<name>  → image/jpeg, or 204 when there is none,
//                              with the page's address and state in headers
//
// A frame is only ever read back for the run it was posted under, which the
// lease pinned, and the run must be this workspace's.

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  try {
    const { workspace, runId } = await ctx.params;
    const tenant = await requireTenant(req);
    const run0 = readRun(tenant, workspace, runId);
    if (!run0) return refuse("run not found", 404);
    const shared = await sharedRunRefusal(req, run0);
    if (shared) return shared;
    const agent = req.nextUrl.searchParams.get("agent");
    if (!agent) {
      const browsers = Object.fromEntries(run0.steps.flatMap(step => {
        const b = step.events?.findLast((e, i) =>
          i >= (step.tryEventsFrom ?? 0) && e.browser?.kind === "browser.launch")?.browser;
        return b ? [[step.agent, b]] : [];
      }));
      return NextResponse.json({ agents: await liveAgents(tenant, runId), browsers }, { headers: { "cache-control": "no-store" } });
    }
    const frame = await getLiveFrame(tenant, runId, agent);
    if (!frame) return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
    return new NextResponse(new Uint8Array(frame.jpeg), {
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(frame.jpeg.length),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-live-url": encodeURIComponent(frame.meta.url),
        "x-live-at": frame.meta.at,
        "x-live-ended": frame.meta.ended ? "1" : "0",
        "x-live-engine": frame.meta.engine,
        ...(frame.meta.browser ? { "x-live-version": frame.meta.browser.version } : {}),
        ...(frame.meta.browser?.fallbackReason ? { "x-live-fallback-reason": frame.meta.browser.fallbackReason } : {}),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
