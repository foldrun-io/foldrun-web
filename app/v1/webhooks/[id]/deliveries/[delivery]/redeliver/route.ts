import { versionedJson } from "@/server/api-version";
// Send one of a subscription's deliveries again, now (FOL-683): the same
// X-Foldrun-Delivery id and body, signed afresh with the subscription's
// current secret, to its current url. The attempt joins the delivery's log;
// an accepted one switches a subscription foldrun had switched off back on.
// 200 either way, as the notify: redeliver.

import { NextRequest } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { requireWebhookAdmin, TESTS_PER_HOUR } from "@/server/webhook-subscriptions";
import { getSubscriptionDelivery, redeliverSubscription } from "@/platform/webhook-deliveries";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { refuseWhenLimited } from "@/server/limits";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ id: string; delivery: string }> }) {
  try {
    const { id, delivery: deliveryId } = await ctx.params;
    const { tenant } = await requireWebhookAdmin(req);
    // A test sent again counts against the same ten an hour as a new one
    // (Codex review): the limit is on test POSTs to the receiver.
    const row = await getSubscriptionDelivery(tenant, id, deliveryId);
    if (row?.event === "test") {
      const limited = await refuseWhenLimited(`webhook-test:${tenant}:${id}`, TESTS_PER_HOUR, 3600);
      if (limited) {
        // Not kept for the Idempotency-Key: the same key retried after the hour is a new try.
        limited.headers.set(NO_REPLAY_HEADER, "1");
        return limited;
      }
    }
    const done = await redeliverSubscription(tenant, id, deliveryId);
    if (!done) return refuse(`no delivery "${deliveryId}" for webhook subscription "${id}"`, 404);
    // This call's own attempt, not the log's last (another may have finished meanwhile).
    const { ok, ...attempt } = done.attempt;
    return versionedJson(req, { ok, attempt, delivery: done.delivery });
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
  // A replay answers before the access check, so it never repeats the
  // delivery (its body is a run's summary): it says how the attempt went,
  // with `delivery: null` (Codex review).
  return idempotent(args[0], () => postOnce(...args), { secretFields: ["delivery"] });
}
