// GET /v1/mcp/connections/<id> — one connected app, inspected (FOL-682): the
// app, where its answers go, whose approval, its scopes and projects, when it
// was connected and last used, and how many of its tokens are live now.
// DELETE — end it: the grant is marked revoked and every token it issued
// stops at once (server/mcp-oauth.ts). Your own (by your user id), or any
// with keys:manage. Revoking one already revoked is a 404.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requireCaller } from "@/server/api";
import { connectionView, getGrant, liveTokensOf, revokeGrant } from "@/server/mcp-oauth";
import { ownsConnection, personIdOf } from "@/server/connection-owner";
import { can } from "@/platform/permissions";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    const grant = await getGrant(tenant, id);
    // Someone else's reads as absent to a caller who may not manage it.
    if (!grant || (!ownsConnection(grant, await personIdOf(tenant, actor)) && !can(actor.role, "keys:manage"))) return refuse("no such connection", 404);
    return NextResponse.json({ connection: { ...connectionView(grant), revokedBy: grant.revokedBy ?? null, liveTokens: grant.revokedAt ? { access: 0, refresh: 0 } : await liveTokensOf(tenant, id) } });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    const grant = await getGrant(tenant, id);
    if (!grant || grant.revokedAt) return refuse("no such connection", 404);
    if (!ownsConnection(grant, await personIdOf(tenant, actor)) && !can(actor.role, "keys:manage")) return refuse(`this is ${grant.email}'s connection — revoking another person's needs admin`, 403);
    await revokeGrant(tenant, id, actor.name);
    return NextResponse.json({ ok: true, id, revoked: true });
  } catch (err) {
    return errorResponse(err);
  }
}
