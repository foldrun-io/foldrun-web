// Stop the shared agent's running turn (FOL-550): its starter, or an admin
// of the project. Any other editor waits for it. The turn's code does not
// become a revision. With `{turn}` (FOL-690): take back a waiting turn
// instead — one's own, or anyone's for an admin; it never ran, so nothing
// was charged.

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, refuse, requirePerson } from "@/server/api";
import { can } from "@/platform/permissions";
import { stopRun } from "@/platform/queue";
import { cancelWaitingTurn, stopSharedTurn } from "@/platform/shared-agent";
import { currentShared, finishShared, projectOf, sharedRefusal } from "@/server/shared-agent";
import { idempotent } from "@/server/idempotency";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "run:start", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    let body: Record<string, unknown> = {};
    try {
      const raw = await req.text();
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      throw new ApiError("the body is not JSON — nothing was stopped", 400);
    }
    if (body.turn !== undefined && body.turn !== null) {
      if (typeof body.turn !== "string" || !/^st-[A-Za-z0-9-]{1,80}$/.test(body.turn)) throw new ApiError("turn: the id of a waiting turn (`waiting[].turn` in GET …/shared-agent)", 400);
      await cancelWaitingTurn(tenant, workspace, body.turn, { author: who.actor.id, admin: can(who.actor.role, "project:manage") });
      return NextResponse.json({ ok: true, cancelled: body.turn, ...(await currentShared(tenant, workspace, who.actor.id)) });
    }
    const state = await currentShared(tenant, workspace, who.actor.id, 1);
    if (!state.busy) return refuse("no turn of the shared agent is running", 409);
    if (!state.busy.mine && !can(who.actor.role, "project:manage")) return refuse(`${state.busy.by} started this turn — only they or an admin of the project can stop it`, 403);
    // Under the agent's row lock (the lock a start holds while it makes the run): with no run yet, the turn ends
    // stopped there and the start is refused, so nothing runs or is charged; with one, it is stopped (review r3).
    const how = await stopSharedTurn(tenant, workspace, state.busy.runId);
    if (how === "run") {
      try {
        stopRun(tenant, workspace, state.busy.runId, { by: who.actor.name });
      } catch {
        /* it ended meanwhile: the finish below says how */
      }
    }
    await finishShared(tenant, workspace);
    return NextResponse.json({ ok: true, ...(await currentShared(tenant, workspace, who.actor.id)) });
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
