// Rotate one webhook's URL. The old token stops working the moment this
// returns; the response carries the new path. Storage is a generation
// counter, not a token — see core/src/webhook.ts.

import { assertActorConfirmed } from "@/server/email-confirmed";
import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission } from "@/server/api";
import { withDeliveryFence } from "@/lib/flow-rename-state";
import { recoverSourceIfNeeded } from "@/lib/source-lock";
import { rotateWebhook } from "@/lib/webhook";
import { idempotent } from "@/server/idempotency";
import { requireWebhookFlow } from "@/server/webhook-flow";

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; flow: string }> },
) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:manage");
    // The path carries the token, which outlives a password reset (FOL-317).
    await assertActorConfirmed(tenant, actor);
    const { workspace, flow } = await ctx.params;
    // 404 for no such flow, 409 for one that is not a webhook or email flow,
    // as GET …/hooks/<flow> answers, rather than a URL nothing will ever call.
    await recoverSourceIfNeeded(tenant, workspace);
    return await withDeliveryFence(tenant, workspace, async () => {
      const door = requireWebhookFlow(tenant, workspace, flow);
      const path = rotateWebhook(tenant, workspace, flow, door);
      return NextResponse.json({ ok: true, path });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. The new path
 *  carries the token, so a replay answers it as null. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args), { secretFields: ["path"] });
}
