import { ownNames } from "@/server/body";
import { versionedJson } from "@/server/api-version";
// One account webhook subscription (FOL-683).
//
//   GET                         { subscription }   (its endpoint's state in subscription.endpoint)
//   PATCH { url?, events?, workspaces?, description?, enabled?, rotateSecret? }
//                               { subscription, secret? }   a rotated secret is shown here only
//   DELETE                      { deleted: true }   its delivery log goes with it

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, refuse } from "@/server/api";
import { refuseUnknownWorkspaces, requireWebhookAdmin, withEndpoint, withEndpointAfterWrite } from "@/server/webhook-subscriptions";
import { getSubscription, subscriptionProblem, updateSubscription, urlProblem } from "@/platform/webhook-subscriptions";
import { deleteSubscription } from "@/platform/webhook-deliveries";
import { audit } from "@/server/audit";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    const { tenant } = await requireWebhookAdmin(req);
    const s = await getSubscription(tenant, id);
    if (!s) return refuse(`no webhook subscription "${id}"`, 404);
    return versionedJson(req, { subscription: await withEndpoint(tenant, s) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requireWebhookAdmin(req);
    const body = ownNames(req, (await req.json().catch(() => null)) as Record<string, unknown> | null);
    const problem = subscriptionProblem(body, { partial: true });
    if (problem) throw new ApiError(problem, 400);
    refuseUnknownWorkspaces(tenant, body);
    if (Object.keys(body!).length === 0) throw new ApiError("nothing to change: url, events, projects, description, enabled or rotateSecret", 400);
    if (typeof body!.url === "string") {
      const where = await urlProblem(body!.url);
      if (where) throw new ApiError(where, 400);
    }
    const out = await updateSubscription(tenant, id, body as Parameters<typeof updateSubscription>[2]);
    if (!out) return refuse(`no webhook subscription "${id}"`, 404);
    await audit("webhook.updated", { actor: actor.name, tenant, subject: id, detail: { changed: Object.keys(body!) } });
    return versionedJson(req, { subscription: await withEndpointAfterWrite(tenant, out.subscription), ...(out.secret ? { secret: out.secret } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requireWebhookAdmin(req);
    if (!(await deleteSubscription(tenant, id))) return refuse(`no webhook subscription "${id}"`, 404);
    await audit("webhook.deleted", { actor: actor.name, tenant, subject: id });
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}
