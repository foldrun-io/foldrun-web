// Session messages (19 Nov 2026): send one conversation of this project a
// message, or read what it was sent. A message waits until the person in
// that conversation includes it in a turn (POST …/agents/<agent>/run with
// `messages`); it is never put into a running step — that is
// POST …/runs/<id>/message. platform/session-messages.ts says why.
//
// Sending needs `run:start` in the project: the same right that already
// lets a caller join the conversation by its id. Reading needs a member.
//
// Owners (FOL-461, foldrun-infra docs/session-messaging-plan.md): a session
// a client registered is its owner's alone — only they read its inbox, what
// it sent and its threads, and only they send as it (`from`). The platform
// stamps where the sender ran (`fromPlace`), never the body: "local" for a
// registered session its owner sends from with their own key; nothing for a
// legacy or absent `from`. `outside: false` is believed only from such a
// session whose client enforces the rules; anything else is outside. Each
// waiting message says whether it may be taken in without asking (`auto`).

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission, requireCaller, refuse } from "@/server/api";
import { assertRegStill, assertSessionOwner, assertSessionUse, projectStillThere } from "@/server/session-owner";
import { ownersOf, markSessionUsed } from "@/platform/session-owners";
import { requireWorkspace } from "@/lib/storage";
import { workspaceDir } from "@/lib/store";
import fs from "node:fs";
import { jsonObject } from "@/server/body";
import { idempotent } from "@/server/idempotency";
import { contextIdProblem } from "@/lib/conversation";
import {
  listSentSessionMessages,
  listSessionThread,
  listSessionMessages,
  messageTextProblem,
  sendSessionMessage,
  SessionMessagesUnavailable,
  TooManyWaiting,
  OutboundNotGranted,
} from "@/platform/session-messages";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

function known(err: unknown): NextResponse | null {
  if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
  if (err instanceof TooManyWaiting) return refuse(err.message, 409);
  if (err instanceof OutboundNotGranted) return refuse(err.message, 409);
  return null;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const own = await assertSessionOwner(tenant, workspace, context, actor, "read its messages", "workspace:read");
    // Every read below is guarded, in its own statement, by the registration the caller was checked on (nobody's,
    // when none): a session registered or made again meanwhile gives this caller nothing (Codex).
    const reg = own?.reg ?? null;
    const stillOurs = async (rows: unknown[]) => {
      if (!rows.length) await assertRegStill(tenant, workspace, context, reg);
    };
    const waiting = req.nextUrl.searchParams.get("waiting");
    const limitRaw = req.nextUrl.searchParams.get("limit");
    const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number(limitRaw) : undefined;
    // The thread with another conversation, both ways (FOL-307).
    const other = req.nextUrl.searchParams.get("with");
    if (other !== null) {
      const otherProblem = contextIdProblem(other);
      if (otherProblem) return refuse(`with: ${otherProblem}`, 400);
      if (other === context) return refuse("with: name another conversation, not this one", 400);
      const thread = await listSessionThread(tenant, workspace, context, other, { limit, reg });
      await stillOurs(thread);
      return NextResponse.json({ context, with: other, messages: thread });
    }
    const sent = req.nextUrl.searchParams.get("sent");
    if (sent === "1" || sent === "true") {
      const out = await listSentSessionMessages(tenant, workspace, context, { limit, reg });
      await stillOurs(out);
      return NextResponse.json({ context, sent: true, messages: out });
    }
    const messages = await listSessionMessages(tenant, workspace, context, { waiting: waiting === "1" || waiting === "true", limit, reg });
    await stillOurs(messages);
    // Taken in without asking only when every condition holds (design 4):
    // this session registered and enforcing, its owner trusts the sender's
    // session, the sender's owner allowed it to write here, and the sender
    // had read nothing from outside. A legacy session gets nothing automatic.
    // `autoAdmit` is read in the list's own statement, by the same condition the claim enforces (AUTO_ADMIT_SQL).
    // Sent by another of the same person's sessions? What another person's session wrote is outside content to
    // the one that reads it, however it came in (design 4, Codex review).
    const senders = own ? await ownersOf(tenant, workspace, messages.flatMap((m) => (m.fromContext ? [m.fromContext] : []))) : new Map();
    const sameOwner = (m: { fromContext?: string }) => !!own && !!m.fromContext && senders.get(m.fromContext)?.owner === own.owner;
    return NextResponse.json({
      context,
      // Not registered (legacy, or never a session): nothing it is sent comes in by itself.
      ...(own ? { owner: own.ownerName } : { registered: false }),
      messages: messages.map(({ autoAdmit, ...m }) => ({ ...m, auto: !!own && autoAdmit === true, sameOwner: sameOwner(m) })),
    });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

async function postOnce(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const body = (await jsonObject(req, { optional: true })) as { text?: unknown; from?: unknown; outside?: unknown; auto?: unknown };
    const textProblem = messageTextProblem(body.text);
    if (textProblem) return refuse(textProblem, 400);
    let fromContext: string | undefined;
    // A send nobody said yes to (an answer going back by itself) says so inside `from`, as {context, auto: true}:
    // refused unless the sender may write here unasked. Inside `from`, so a platform from before FOL-461 refuses
    // it (400, nothing stored) rather than store it unchecked (Codex).
    let auto = false;
    if (body.from !== undefined && body.from !== null) {
      const f = body.from as { context?: unknown; auto?: unknown };
      const id = typeof body.from === "object" && f.auto === true ? f.context : body.from;
      const fromProblem = contextIdProblem(id);
      if (fromProblem) return refuse(`from: ${fromProblem} — a session's id, or {context, auto: true} for a send nobody said yes to`, 400);
      fromContext = id as string;
      auto = typeof body.from === "object";
    }
    if (body.outside !== undefined && typeof body.outside !== "boolean") return refuse("outside: true when the sending session read content from outside its owner's own files and sessions", 400);
    if (body.auto !== undefined) return refuse("auto: say it in `from`, as {context, auto: true}", 400);
    // Speaking as a session is its owner's alone; a legacy one is unverified.
    // Both ids are used from here on: one nobody registered becomes legacy for good.
    const sender = fromContext ? await assertSessionUse(tenant, workspace, fromContext, actor, "send as it") : null;
    if (auto && !sender) return refuse("auto: only a registered session sends by itself", 409);
    await markSessionUsed(tenant, workspace, context, projectStillThere(tenant, workspace));
    const message = await sendSessionMessage({
      tenant,
      workspace,
      context,
      sender: `${actor.kind}:${actor.id}`,
      senderName: actor.name,
      fromContext,
      // The registration the sender was checked as owning, and what that registration says (where it ran, whether
      // it keeps the rules, what its owner lets it write) are read together inside the send, so none is an earlier
      // registration's (Codex). Slice 1: every send with a person's key is from their computer or app ("local");
      // "cloud" is stamped only for an admitted cloud turn (FOL-466).
      ...(fromContext ? { fromReg: sender?.reg ?? null, claimsClean: body.outside === false } : {}),
      requireOutbound: auto,
      text: (body.text as string).trim(),
      stillThere: () => fs.existsSync(workspaceDir(tenant, workspace)),
    });
    return NextResponse.json({ ok: true, message }, { status: 201 });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
