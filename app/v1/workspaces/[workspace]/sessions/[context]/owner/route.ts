// A koder session is registered when it is made, as the person signed in; its owner is fixed for good (messaging plan,
// design 1). POST registers (or renews) it; GET says who owns it. Registering an id someone else owns is refused.

import { NextRequest, NextResponse } from "next/server";
import { cliLoginPerson, errorResponse, requirePermission, requireTenant, refuse } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { contextIdProblem } from "@/lib/conversation";
import { NotOwner, registerSession, sessionOwner } from "@/platform/code-sessions";
import { SessionMessagesUnavailable } from "@/platform/session-messages";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

function known(err: unknown): NextResponse | null {
  if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
  if (err instanceof NotOwner) return refuse(err.message, 403);
  return null;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const tenant = await requireTenant(req);
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    return NextResponse.json({ context, registered: (await sessionOwner(tenant, workspace, context)) !== null });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const person = actor.kind === "user" ? actor.id : (await cliLoginPerson(tenant, actor))?.id;
    if (!person) return refuse("a session is registered by the person signed in, not by a service key", 403);
    const { created } = await registerSession({ tenant, workspace, context, owner: person, client: actor.kind === "key" ? actor.id : "dashboard" });
    return NextResponse.json({ ok: true, context, created }, { status: created ? 201 : 200 });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}
