import { sharedRunRefusal } from "@/server/shared-agent";
import { NextRequest, NextResponse } from "next/server";
import { requireTenant, errorResponse, refuse } from "@/server/api";
import { readRun } from "@/lib/store";
import { getLiveFrame, liveSources } from "@/platform/live-view";

// The live view: what a step's browser shows while the step runs. The
// web tool's browse action streams frames through the step's egress lease
// (platform/live-view.ts); this hands the newest one to the run page.
//
//   GET …/live               → { agents: { <agent>: <last frame at> } }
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
    const session = req.nextUrl.searchParams.get("sessionId");
    const sources = await liveSources(tenant, runId, { project: workspace, agent, session, attempt: req.nextUrl.searchParams.get("attempt") });
    const sorted = Object.entries(sources).sort(([, a], [, b]) => b.at.localeCompare(a.at));
    if (!agent && !session) {
      const agents = Object.fromEntries(sorted.slice().reverse().map(([, s]) => [s.agent, s.at]));
      const sessions = sorted.filter(([, s]) => s.session).map(([, s]) => ({ agent: s.agent, sessionId: s.session, at: s.at, attempt: s.attempt, generation: s.generation, step: s.step }));
      return NextResponse.json({ agents, sessions }, { headers: { "cache-control": "no-store" } });
    }
    // Lifecycle changes advance a session's cursor without leaving a JPEG.
    let frame = null;
    for (const [name, source] of sorted) {
      frame = await getLiveFrame(tenant, source.key, name);
      if (frame) break;
    }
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
        ...(frame.meta.session ? {
          "x-live-session": frame.meta.session, "x-live-generation": String(frame.meta.generation),
          "x-live-attempt": frame.meta.attempt!, "x-live-step": String(frame.meta.step), "x-live-heartbeat-at": frame.meta.heartbeatAt!,
        } : {}),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
