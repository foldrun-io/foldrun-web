// One conversation of the project (FOL-264): name it, or take its name away.
// The name is kept with the project by the conversation's key, so a
// conversation moving between a person's computer and the cloud keeps one
// name; GET …/sessions lists it. Needs `run:start` — the right that works in
// a conversation.
//
// PUT registers it (FOL-461): a client starting a NEW session makes it its
// caller's for good, and says it alive the same way afterwards (heartbeat:
// `client`, `place`). An id used before owners existed is refused (409):
// legacy, never owned. GET answers who owns it, where it runs, whether it is
// live and — to its owner — what it trusts. Only the owner names it.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireCaller, requirePermission, refuse, refuseWith } from "@/server/api";
import { assertRegStill, assertSessionUse, owns, principalOf, projectStillThere } from "@/server/session-owner";
import { CLIENT_ID, PLACES, SessionOwnersUnavailable, SessionRefused, hasHistory, heartbeatLive, ownerOf, ownersKept, registerSession, trustAndEnforces, type Place } from "@/platform/session-owners";
import { requireWorkspace } from "@/lib/storage";
import { jsonObject } from "@/server/body";
import { contextIdProblem, contextKey, sessionNameProblem, setSessionName } from "@/lib/conversation";
import { listRunSummaries } from "@/lib/store";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const body = (await jsonObject(req)) as { name?: unknown };
    // Read before the id is used: a request refused for its body marks nothing legacy (Codex).
    if (!("name" in body)) return refuse("name: a few words, or null to take the name away", 400);
    if (body.name !== null) {
      const nameProblem = sessionNameProblem(body.name);
      if (nameProblem) return refuse(nameProblem, 400);
    }
    // A use of the id: registered, the owner's alone; otherwise marked legacy under the registration lock, so a
    // registration cannot slip in between this check and the name (Codex).
    await assertSessionUse(tenant, workspace, context, actor, "name it");
    const named = setSessionName(tenant, workspace, context, body.name as string | null, `${actor.kind}:${actor.id}`);
    return NextResponse.json({ context, name: named?.name ?? null });
  } catch (err) {
    return errorResponse(err);
  }
}

function known(err: unknown): NextResponse | null {
  if (err instanceof SessionOwnersUnavailable) return refuse(err.message, 503);
  // With its reason: a client moves to a fresh id for "another-owner" only, never for a 403 that means it lost
  // access to the project (Codex review).
  if (err instanceof SessionRefused) return refuseWith(err.message, err.status, err.reason ? { reason: err.reason } : {});
  return null;
}

/** Runs under `context` the database does not hold: a project that keeps its runs in files (Codex review). */
function fileHistory(tenant: string, workspace: string, context: string): boolean {
  const key = contextKey(context);
  // A turn the platform ended before admitting it is no history (Codex round 32 #7).
  return listRunSummaries(tenant, workspace).some((r) => r.context && !r.context.a2a && !r.context.unadmitted && r.context.key === key);
}

/** Register a new session as the caller's, or say it alive (FOL-461). */
export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const body = (await jsonObject(req)) as { client?: unknown; place?: unknown; enforces?: unknown };
    if (typeof body.client !== "string" || !CLIENT_ID.test(body.client)) return refuse("client: this client's own id, 8–64 letters, digits, - or _", 400);
    if (typeof body.place !== "string" || !(PLACES as readonly string[]).includes(body.place)) return refuse(`place: where this session runs — ${PLACES.join(" or ")}`, 400);
    // A person's key says "local"; "cloud" is the platform's to say (FOL-466).
    if (body.place === "cloud") return refuse("place: cloud — only the platform registers a cloud session", 403);
    if (body.enforces !== undefined && typeof body.enforces !== "boolean") return refuse("enforces: true when this client keeps the delivery rules (it asks before acting on an untrusted message)", 400);
    const who = await principalOf(tenant, actor, workspace, "run:start");
    if (who.stale) return refuse("this machine's sign-in no longer lets its person start sessions in this project — run `foldrun login` again, or ask an admin", 403);
    const { session, created } = await registerSession({
      tenant,
      workspace,
      context,
      owner: who.owner,
      ownerName: who.name,
      client: body.client,
      place: body.place as Place,
      enforces: body.enforces === true,
      // A project that keeps its runs in files: their history counts too (Codex review).
      historyElsewhere: () => fileHistory(tenant, workspace, context),
      stillThere: projectStillThere(tenant, workspace),
    });
    return NextResponse.json({ context, reg: session.reg, owner: session.ownerName, place: session.place, enforces: session.enforces, created }, { status: created ? 201 : 200 });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

/** Who owns it, where it runs, live or idle; to its owner, what it trusts. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const row = await ownerOf(tenant, workspace, context);
    // Not registered: from before sessions had owners when it has history, else simply not (yet) a session.
    if (!row) return NextResponse.json(ownersKept() && ((await hasHistory(tenant, workspace, context)) || fileHistory(tenant, workspace, context)) ? { context, registered: false, legacy: true } : { context, registered: false });
    const mine = await owns(tenant, workspace, actor, row);
    // Its owner's: whether its client keeps the rules and what it trusts, read together in one statement — a
    // client lets a message in on the pair, so never one from before a change and the other from after (Codex).
    const kept = mine ? await trustAndEnforces(tenant, workspace, context, row.reg) : null;
    if (mine && !kept) await assertRegStill(tenant, workspace, context, row.reg);
    return NextResponse.json({
      context,
      registered: true,
      // This registration's own id: what a person's yes to a grant names (the trust route), so a session made again
      // under the same name is not mistaken for this one.
      reg: row.reg,
      owner: row.ownerName,
      mine,
      place: row.place,
      live: heartbeatLive(row),
      seenAt: row.seenAt,
      createdAt: row.createdAt,
      ...(mine && kept ? { enforces: kept.enforces, trust: kept.trust.map(({ other, direction, grantedAt }) => ({ other, direction, grantedAt })) } : {}),
    });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}
