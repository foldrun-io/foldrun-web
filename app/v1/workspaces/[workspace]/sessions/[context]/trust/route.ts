// What a session takes in, or sends, without asking (FOL-461; foldrun-infra
// docs/session-messaging-plan.md design 3–4). Its owner alone gives or takes
// back a grant towards another session of the project:
//
//   direction "in"  — this session takes `other`'s messages without asking
//   direction "out" — this session may write to `other` without asking
//
// A message is taken in by itself only when both grants are there, the
// sender read nothing from outside and this session's client enforces the
// rules. Granting trusts any program using the other session owner's foldrun
// login, wherever it is used. A legacy session cannot hold grants.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission, refuse } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { jsonObject } from "@/server/body";
import { idempotent } from "@/server/idempotency";
import { contextIdProblem } from "@/lib/conversation";
import { assertRegStill, assertSessionOwner, projectStillThere } from "@/server/session-owner";
import { SessionOwnersUnavailable, listTrust, ownerOf, setTrust } from "@/platform/session-owners";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

async function postOnce(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const body = (await jsonObject(req)) as { other?: unknown; direction?: unknown; on?: unknown; reg?: unknown; otherReg?: unknown };
    const otherProblem = contextIdProblem(body.other);
    if (otherProblem) return refuse(`other: ${otherProblem}`, 400);
    const other = body.other as string;
    if (other === context) return refuse("other: name another session, not this one", 400);
    if (body.direction !== "in" && body.direction !== "out") return refuse('direction: "in" (take its messages without asking) or "out" (write to it without asking)', 400);
    if (typeof body.on !== "boolean") return refuse("on: true to give the grant, false to take it back", 400);
    // The registrations the person's yes was about, as the session lookup gave them (FOL-461, Codex): a session
    // made again under the same name since is another registration, and nothing is changed for it.
    const regOk = (v: unknown) => typeof v === "string" && /^reg-[A-Za-z0-9_-]{8,64}$/.test(v);
    if (!regOk(body.reg)) return refuse("reg: this session's registration, as GET …/sessions/<id> gave it (what you confirmed)", 400);
    if (body.on && !regOk(body.otherReg)) return refuse("otherReg: the other session's registration, as GET …/sessions/<id> gave it (what you confirmed)", 400);
    if (body.otherReg !== undefined && !regOk(body.otherReg)) return refuse("otherReg: a registration as GET …/sessions/<id> gave it", 400);
    const mine = await assertSessionOwner(tenant, workspace, context, actor, "change what it trusts");
    if (!mine) return refuse(`session ${context} was used before sessions had owners — start a new session to trust others`, 409);
    // The row the caller was checked as owning is the registration the person's yes named.
    if (mine.reg !== body.reg) return refuse(`session ${context} changed since it was confirmed — nothing was changed; ask again`, 409);
    // A grant names a registered session: a legacy one speaks for nobody.
    const them = await ownerOf(tenant, workspace, other);
    if (body.on && !them) return refuse(`other: ${other} is not a registered session — nothing it says can be verified`, 409);
    if (body.on && them && them.reg !== body.otherReg) return refuse(`session ${other} changed since it was confirmed — nothing was changed; ask again`, 409);
    // The two sessions checked above, checked again under the project's lock (Codex).
    const expect = { session: { reg: body.reg as string }, other: body.on ? { reg: body.otherReg as string } : null };
    await setTrust({ tenant, workspace, context, other, direction: body.direction, by: mine.owner, on: body.on, stillThere: projectStillThere(tenant, workspace), expect });
    const trustNow = async () => {
      const list = (await listTrust(tenant, workspace, context, body.reg as string)).map(({ other, direction, grantedAt }) => ({ other, direction, grantedAt }));
      if (!list.length) await assertRegStill(tenant, workspace, context, body.reg as string);
      return list;
    };
    return NextResponse.json({
      context,
      ...(them ? { other, otherOwner: them.ownerName } : { other }),
      direction: body.direction,
      on: body.on,
      trust: await trustNow(),
    });
  } catch (err) {
    if (err instanceof SessionOwnersUnavailable) return refuse(err.message, 503);
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
