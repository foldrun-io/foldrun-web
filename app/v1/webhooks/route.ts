import { ownNames } from "@/server/body";
import { versionedJson } from "@/server/api-version";
// The account's webhook subscriptions (FOL-683): where foldrun POSTs the
// events each one lists, from every workspace or the ones it names, signed
// with a secret foldrun makes.
//
//   GET                       { subscriptions: [...], events: [{ name, about }], max }
//   POST { url, events, workspaces?, description? }
//                             201 { subscription, secret }   the secret is shown here only
//
// An admin over every workspace (server/webhook-subscriptions.ts).

import { NextRequest } from "next/server";
import { ApiError, errorResponse } from "@/server/api";
import { refuseUnknownWorkspaces, requireWebhookAdmin, withEndpoint } from "@/server/webhook-subscriptions";
import { createSubscription, listSubscriptions, subscriptionProblem, urlProblem, MAX_SUBSCRIPTIONS, SubscriptionLimit } from "@/platform/webhook-subscriptions";
import { WEBHOOK_EVENTS } from "@/lib/webhook-events";
import { idempotent } from "@/server/idempotency";
import { audit } from "@/server/audit";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireWebhookAdmin(req);
    const subscriptions = await Promise.all((await listSubscriptions(tenant)).map((s) => withEndpoint(tenant, s)));
    return versionedJson(req, {
      subscriptions,
      events: WEBHOOK_EVENTS.filter((e) => e.name !== "test").map(({ name, about }) => ({ name, about })),
      max: MAX_SUBSCRIPTIONS,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest) {
  try {
    const { tenant, actor } = await requireWebhookAdmin(req);
    const body = ownNames(req, (await req.json().catch(() => null)) as Record<string, unknown> | null);
    const problem = subscriptionProblem(body, { partial: false });
    if (problem) throw new ApiError(problem, 400);
    refuseUnknownWorkspaces(tenant, body);
    if (body!.rotateSecret !== undefined || body!.enabled !== undefined) throw new ApiError("a new subscription is enabled, with a new secret — rotateSecret and enabled are for PATCH", 400);
    const where = await urlProblem(body!.url as string);
    if (where) throw new ApiError(where, 400);
    let made;
    try {
      made = await createSubscription(
        tenant,
        {
          url: body!.url as string,
          events: body!.events as string[],
          workspaces: (body!.workspaces as string[] | null | undefined) ?? null,
          description: (body!.description as string | null | undefined) ?? null,
        },
        actor.name,
      );
    } catch (err) {
      if (err instanceof SubscriptionLimit) throw new ApiError(err.message, 409);
      throw err;
    }
    await audit("webhook.created", { actor: actor.name, tenant, subject: made.subscription.id, detail: { events: made.subscription.events, workspaces: made.subscription.workspaces } });
    // A new url has no history: no further read between the commit and the
    // answer, which could fail and lose the one copy of the secret (Codex review).
    const endpoint = { failingSince: null, lastSuccessAt: null, lastFailureAt: null, disabledAt: null, disabledReason: null };
    return versionedJson(req, { subscription: { ...made.subscription, endpoint }, secret: made.secret }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key: a retry gets the same subscription
 *  back rather than a second one — with `secret: null`, as the secret is
 *  answered once and never stored in the replay (rotate it if it was lost). */
export async function POST(req: NextRequest) {
  // Access first, then the replay: a caller who lost it gets no cached answer (Codex review).
  try {
    await requireWebhookAdmin(req);
  } catch (err) {
    return errorResponse(err);
  }
  return idempotent(req, () => postOnce(req), { secretFields: ["secret"] });
}
