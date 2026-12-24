import { versionedJson } from "@/server/api-version";
// Session messages (19 Nov 2026): send one conversation of this project a
// message, or read what it was sent. A message waits until the person in
// that conversation includes it in a turn (POST …/agents/<agent>/run with
// `messages`); it is never put into a running step — that is
// POST …/runs/<id>/message. platform/session-messages.ts says why.
//
// Sending needs `run:start` in the project: the same right that already
// lets a caller join the conversation by its id. Reading needs a member; a read
// by one who may send makes the id known, so others can write to it.

import { NextRequest, NextResponse } from "next/server";
import { cliLoginPerson, errorResponse, requireCaller, requirePermission, refuse, refuseWith } from "@/server/api";
import { can } from "@/platform/permissions";
import { NoRecipient, noteInboxRead, recipientOf, sessionOwner } from "@/platform/code-sessions";
import { memberNames } from "@/server/member-names";
import { requireWorkspace } from "@/lib/storage";
import { workspaceDir } from "@/lib/store";
import fs from "node:fs";
import { opsError } from "@/lib/ops-log.ts";
import { jsonObject } from "@/server/body";
import { idempotent } from "@/server/idempotency";
import { contextIdProblem } from "@/lib/conversation";
import {
  KEEP_DAYS,
  listSentSessionMessages,
  listSessionThread,
  listSessionMessages,
  messageTextProblem,
  sendSessionMessage,
  SessionMessagesUnavailable,
  TooManyWaiting,
} from "@/platform/session-messages";

type Ctx = { params: Promise<{ workspace: string; context: string }> };

function known(err: unknown): NextResponse | null {
  if (err instanceof SessionMessagesUnavailable) return refuse(err.message, 503);
  if (err instanceof TooManyWaiting) return refuse(err.message, 409);
  if (err instanceof NoRecipient) return refuseWith(err.message, err.status, { code: err.code });
  return null;
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace, context } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const problem = contextIdProblem(context);
    if (problem) return refuse(problem, 400);
    const waiting = req.nextUrl.searchParams.get("waiting");
    const limitRaw = req.nextUrl.searchParams.get("limit");
    const limit = limitRaw && /^\d+$/.test(limitRaw) ? Number(limitRaw) : undefined;
    // The thread with another conversation, both ways (FOL-307).
    const other = req.nextUrl.searchParams.get("with");
    if (other !== null) {
      const otherProblem = contextIdProblem(other);
      if (otherProblem) return refuse(`with: ${otherProblem}`, 400);
      if (other === context) return refuse("with: name another conversation, not this one", 400);
      return versionedJson(req, { context, with: other, messages: await listSessionThread(tenant, workspace, context, other, { limit }) });
    }
    const sent = req.nextUrl.searchParams.get("sent");
    if (sent === "1" || sent === "true") return versionedJson(req, { context, sent: true, messages: await listSentSessionMessages(tenant, workspace, context, { limit }) });
    const messages = await listSessionMessages(tenant, workspace, context, { waiting: waiting === "1" || waiting === "true", limit });
    // FOL-466 (design 4): whether each came from a session of this session's own owner. Material from another person's
    // session counts as outside for whoever reads it, whatever its sender reported: a client marks its conversation so.
    const receiver = await sessionOwner(tenant, workspace, context);
    // Nobody registered it, but someone who could take its messages reads them here: from now on a message to it is
    // taken in, not refused as unknown (FOL-611). A read is answered whether or not that could be kept.
    if (receiver === null && can(actor.role, "run:start")) await noteInboxRead(tenant, workspace, context).catch((err) => opsError("session_messages.read_not_noted", err, { tenant, workspace }));
    const owners = new Map<string, string | null>();
    for (const m of messages) if (m.fromContext && !owners.has(m.fromContext)) owners.set(m.fromContext, await sessionOwner(tenant, workspace, m.fromContext));
    return versionedJson(req, { context, messages: messages.map((m) => ({ ...m, sameOwner: receiver !== null && !!m.fromContext && owners.get(m.fromContext) === receiver })) });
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
    const body = (await jsonObject(req, { optional: true })) as { text?: unknown; from?: unknown; outside?: unknown };
    const textProblem = messageTextProblem(body.text);
    if (textProblem) return refuse(textProblem, 400);
    let fromContext: string | undefined;
    if (body.from !== undefined && body.from !== null) {
      const fromProblem = contextIdProblem(body.from);
      if (fromProblem) return refuse(`from: ${fromProblem}`, 400);
      fromContext = body.from as string;
    }
    // FOL-466 (design 4): what the sending client reports of its conversation — false only when it took in nothing from
    // outside its owner's own files and sessions. Reported, never verified: left out, it counts as outside.
    if (body.outside !== undefined && body.outside !== null && typeof body.outside !== "boolean") return refuse("outside: true or false — whether the sending conversation took in content from outside", 400);
    if (body.outside === false && !fromContext) return refuse("outside: only with from — a message sent from no session counts as outside", 400);
    // Speaking as a session that has an owner is the owner's alone (messaging plan, design 1). An id nobody registered
    // is a legacy id: it keeps today's behaviour, for now.
    // A clean report is kept only from a session its sender owns: an id nobody registered proves nothing about who sent
    // it, so a later registration never makes an earlier message eligible for unasked delivery (FOL-466, Codex).
    let ownSession = false;
    const person = actor.kind === "user" ? actor.id : (await cliLoginPerson(tenant, actor))?.id;
    if (fromContext) {
      const owner = await sessionOwner(tenant, workspace, fromContext);
      if (owner) {
        if (person !== owner) return refuse(`from: session ${fromContext} belongs to someone else`, 403);
        ownSession = true;
      }
    }
    // Who would read it here (FOL-611): refused, and nothing stored, when nobody could.
    const reader = await recipientOf(tenant, workspace, context);
    const message = await sendSessionMessage({
      tenant,
      workspace,
      context,
      sender: `${actor.kind}:${actor.id}`,
      senderName: actor.name,
      fromContext,
      // Sent with a person's or key's credential: it proves who called, not which computer.
      fromPlace: "local",
      ...(body.outside === false && ownSession ? { outside: false } : {}),
      text: (body.text as string).trim(),
      stillThere: () => fs.existsSync(workspaceDir(tenant, workspace)),
    });
    // Stored is not read: who it waits for, and until when. `run` or `usedAt` on the message (?sent=1) says it was read.
    const delivery = {
      state: "waiting" as const,
      for: reader.owner === null ? null : { name: await memberNames(tenant)(reader.owner), you: reader.owner === person },
      until: new Date(Date.parse(message.at) + KEEP_DAYS * 86_400_000).toISOString(),
    };
    return versionedJson(req, { ok: true, message, delivery }, { status: 201 });
  } catch (err) {
    return known(err) ?? errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
