// What a koder session's owner allowed, kept on the platform (messaging plan, designs 3 and 4; FOL-466): `in` — this
// session takes `with`'s messages without asking (into a running turn, in the cloud too); `out` — this session may
// write to `with` unasked (its cloud turn's session_send, and the answer the platform sends back). Granted and revoked
// by the session's owner alone, as the person signed in; checked when a message is delivered, not when it is sent.
// Revoked grants are kept, not deleted. Free, like every message.
//
// GET lists the grants this session holds. POST {with, direction: "in" | "out" | "both"} grants; DELETE ?with=&direction=
// revokes.

import { NextRequest, NextResponse } from "next/server";
import { cliLoginPerson, errorResponse, requirePermission, refuse } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { contextIdProblem } from "@/lib/conversation";
import { jsonObject } from "@/server/body";
import { grantTrust, listTrust, NotOwner, revokeTrust, sessionOwner } from "@/platform/code-sessions";
import { SessionMessagesUnavailable } from "@/platform/session-messages";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

function known(err: unknown): NextResponse | null {
  if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
  if (err instanceof NotOwner) return refuse(err.message, 403);
  return null;
}

/** The person asking, and that they own the session: a grant is its owner's alone, never a service key's. */
async function ownerOf(req: NextRequest, ctx: Ctx, permission: "workspace:read" | "run:start") {
  const { workspace, context } = await ctx.params;
  const { tenant, actor } = await requirePermission(req, permission);
  requireWorkspace(tenant, workspace);
  const problem = contextIdProblem(context);
  if (problem) return { refusal: refuse(problem, 400) };
  const person = actor.kind === "user" ? actor.id : (await cliLoginPerson(tenant, actor))?.id;
  if (!person) return { refusal: refuse("a session's grants are its owner's, as the person signed in — not a service key's", 403) };
  const owner = await sessionOwner(tenant, workspace, context);
  if (owner === null) return { refusal: refuse(`${context} is not registered (POST …/sessions/${context}/owner) — an unregistered id holds no grants`, 409) };
  if (owner !== person) return { refusal: refuse(`${context} belongs to someone else`, 403) };
  return { tenant, workspace, context, person };
}

function directionsOf(v: unknown): ("in" | "out")[] | null {
  if (v === undefined || v === null || v === "both") return ["in", "out"];
  if (v === "in" || v === "out") return [v];
  return null;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const o = await ownerOf(req, ctx, "workspace:read");
    if ("refusal" in o) return o.refusal;
    return NextResponse.json({ context: o.context, grants: await listTrust(o.tenant, o.workspace, o.context) });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const o = await ownerOf(req, ctx, "run:start");
    if ("refusal" in o) return o.refusal;
    const body = (await jsonObject(req, { optional: true })) as { with?: unknown; direction?: unknown };
    const other = body.with;
    const otherProblem = contextIdProblem(other);
    if (otherProblem) return refuse(`with: ${otherProblem}`, 400);
    if (other === o.context) return refuse("with: name another session, not this one", 400);
    const directions = directionsOf(body.direction);
    if (!directions) return refuse('direction: "in" (take its messages unasked), "out" (write to it unasked) or "both"', 400);
    for (const direction of directions) await grantTrust({ tenant: o.tenant, workspace: o.workspace, direction, holder: o.context, other: other as string, by: o.person });
    return NextResponse.json({ ok: true, context: o.context, grants: await listTrust(o.tenant, o.workspace, o.context) });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const o = await ownerOf(req, ctx, "run:start");
    if ("refusal" in o) return o.refusal;
    const other = req.nextUrl.searchParams.get("with");
    const otherProblem = contextIdProblem(other);
    if (otherProblem) return refuse(`with: ${otherProblem}`, 400);
    const directions = directionsOf(req.nextUrl.searchParams.get("direction"));
    if (!directions) return refuse('direction: "in", "out" or "both"', 400);
    let revoked = 0;
    for (const direction of directions) revoked += await revokeTrust({ tenant: o.tenant, workspace: o.workspace, direction, holder: o.context, other: other as string, by: o.person });
    return NextResponse.json({ ok: true, context: o.context, revoked, grants: await listTrust(o.tenant, o.workspace, o.context) });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}
