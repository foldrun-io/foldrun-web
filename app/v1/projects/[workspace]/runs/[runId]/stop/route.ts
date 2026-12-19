// Stop a run in flight: drop its queued job, destroy the sandbox the current
// step is spending in, and mark the record stopped. Finished steps keep
// their results and their costs — they ran.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePermission } from "@/server/api";
import { mayStopRun, SHARED_STOP_REFUSED } from "@/server/shared-agent";
import { stopRun } from "@/platform/queue";
import { idempotent } from "@/server/idempotency";

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  try {
    const { workspace, runId } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    // A shared-agent turn is stopped by its starter or an admin of the project (FOL-550), never another editor.
    if (!(await mayStopRun(tenant, workspace, runId, actor))) return refuse(SHARED_STOP_REFUSED, 403);
    const run = stopRun(tenant, workspace, runId, { by: actor.name });
    return NextResponse.json({ ok: true, runId: run.id, status: run.status });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
