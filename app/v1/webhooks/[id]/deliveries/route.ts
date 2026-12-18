import { versionedJson } from "@/server/api-version";
// One subscription's delivery log (FOL-683), newest first: each event sent,
// its status and every attempt — as a workspace's notify/deliveries.
//
//   GET ?status=pending|delivered|failed|skipped&event=failed&limit=50&offset=0
//   → { deliveries, total, limit, offset, endpoint }

import { NextRequest } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { intParam } from "@/server/query";
import { requireWebhookAdmin, withEndpoint } from "@/server/webhook-subscriptions";
import { getSubscription } from "@/platform/webhook-subscriptions";
import { listSubscriptionDeliveries } from "@/platform/webhook-deliveries";

const STATUSES = new Set(["pending", "delivered", "failed", "skipped"]);

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant } = await requireWebhookAdmin(req);
    const s = await getSubscription(tenant, id);
    if (!s) return refuse(`no webhook subscription "${id}"`, 404);
    const q = req.nextUrl.searchParams;
    const status = q.get("status") || undefined;
    if (status && !STATUSES.has(status)) return refuse(`status is one of ${[...STATUSES].join(", ")}`, 400);
    const limit = intParam(q.get("limit"), 50, 1, 200);
    const offset = intParam(q.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const { deliveries, total } = await listSubscriptionDeliveries(tenant, id, { status, event: q.get("event") || undefined, limit, offset });
    return versionedJson(req, { deliveries, total, limit, offset, endpoint: (await withEndpoint(tenant, s)).endpoint });
  } catch (err) {
    return errorResponse(err);
  }
}
