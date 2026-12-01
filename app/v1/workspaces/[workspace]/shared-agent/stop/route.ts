// Stop the shared agent's running turn (FOL-550): its starter, or an admin
// of the project. Any other editor waits for it. The turn's code does not
// become a revision.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePerson } from "@/server/api";
import { can } from "@/platform/permissions";
import { stopRun } from "@/platform/queue";
import { currentShared, finishShared, projectOf, sharedRefusal } from "@/server/shared-agent";
import { idempotent } from "@/server/idempotency";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requirePerson(req, "run:start", { cliLogin: true });
    tenant = who.tenant;
    projectOf(workspace, tenant);
    const state = await currentShared(tenant, workspace, who.actor.id, 1);
    if (!state.busy) return refuse("no turn of the shared agent is running", 409);
    if (!state.busy.mine && !can(who.actor.role, "workspace:manage")) return refuse(`${state.busy.by} started this turn — only they or an admin of the project can stop it`, 403);
    try {
      stopRun(tenant, workspace, state.busy.runId);
    } catch {
      /* it ended meanwhile: the finish below says how */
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
