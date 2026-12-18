import { versionedJson } from "@/server/api-version";
// Send one `test` event to a subscription now and say what came back
// (FOL-683): recorded in its delivery log, attempted once. An accepted test
// switches a subscription foldrun had switched off back on. 200 either way:
// whether the receiver took it is the answer, not an error of ours.
//
//   POST   { ok, deliveryId, statusCode, detail, delivery }

import { NextRequest } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { requireWebhookAdmin, TESTS_PER_HOUR } from "@/server/webhook-subscriptions";
import { testSubscription } from "@/platform/webhook-deliveries";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { refuseWhenLimited } from "@/server/limits";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant } = await requireWebhookAdmin(req);
    const limited = await refuseWhenLimited(`webhook-test:${tenant}:${id}`, TESTS_PER_HOUR, 3600);
    if (limited) {
      // Not kept for the Idempotency-Key: the same key retried after the hour is a new try.
      limited.headers.set(NO_REPLAY_HEADER, "1");
      return limited;
    }
    const r = await testSubscription(tenant, id);
    if (!r) return refuse(`no webhook subscription "${id}"`, 404);
    return versionedJson(req, { ok: r.ok, deliveryId: r.deliveryId, statusCode: r.statusCode, detail: r.detail.replace(/\s+/g, " ").slice(0, 400), delivery: r.delivery });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(...args: Parameters<typeof postOnce>) {
  // Access first, then the replay: a caller who lost it gets no cached answer (Codex review).
  try {
    await requireWebhookAdmin(args[0]);
  } catch (err) {
    return errorResponse(err);
  }
  return idempotent(args[0], () => postOnce(...args));
}
