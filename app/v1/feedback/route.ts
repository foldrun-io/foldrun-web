// Feedback, bug reports and crash reports for the foldrun team (4 Dec 2026). koder sends them on its own (a crash)
// or when the person asks it to; the operator console reads them (foldrun-admin, feedback.list).
//
//   POST { kind: feedback | bug | crash, text?, client: { name, version, os?, runtime? }, context?, requestId? }
//        → 201 { id, receivedAt }
//        text is required for feedback and bug (≤ 4,000 characters), optional for a crash; context is free-form JSON,
//        at most 16 KiB serialized (413 past it); 30 reports per person an hour (429 with Retry-After).
//   GET  ?limit= (1–100, default 20) → { feedback: [{ id, kind, text, client, status, receivedAt }] }, newest first:
//        what the caller sent, never anyone else's, and without the context they sent with it.
//
// Any signed-in caller of any role: a session, a `foldrun login` key, a key a person made (theirs), an AI app's
// connection. A support view is not the person who sent it: refused. Free: nothing here is metered.

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, requireCaller } from "@/server/api";
import type { Actor } from "@/server/auth";
import { findMember } from "@/server/users";
import { idempotent } from "@/server/idempotency";
import { refuseWhenLimited } from "@/server/limits";
import { opsLog } from "@/lib/ops-log.ts";
import { addFeedback, feedbackInput, FeedbackError, listOwnFeedback, type FeedbackSender } from "@/platform/feedback";

/** Reports one person may send an hour. */
export const FEEDBACK_PER_HOUR = 30;
/** The most a body may be: the limits of every field together, with room for JSON's quoting. */
const BODY_MAX = 64 * 1024;

/** Who is sending, or reading what they sent: the person when the credential names one, and the credential. */
async function senderOf(tenant: string, actor: Actor): Promise<FeedbackSender> {
  if (actor.readOnly) throw new ApiError("a support view is not the person who sends feedback — sign in as yourself", 403);
  if (actor.kind === "user") return { tenant, userId: actor.id, person: actor.name, actor: `user:${actor.id}` };
  const credential = actor.credential as { user?: string } | undefined;
  const email = actor.name.includes("@") ? actor.name.trim().toLowerCase() : null;
  // An AI app's connection names its person; a key names the address that made it.
  const userId = credential?.user ?? (email ? ((await findMember(tenant, { email }))?.id ?? null) : null);
  return { tenant, userId, person: email, actor: `key:${actor.id}` };
}

async function readBody(req: NextRequest): Promise<unknown> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > BODY_MAX) throw new ApiError(`a report is at most ${BODY_MAX} bytes`, 413);
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > BODY_MAX) throw new ApiError(`a report is at most ${BODY_MAX} bytes`, 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError("the body is not JSON", 400);
  }
}

async function postOnce(req: NextRequest): Promise<Response> {
  try {
    const { tenant, actor } = await requireCaller(req);
    const from = await senderOf(tenant, actor);
    let input;
    try {
      input = feedbackInput(await readBody(req));
    } catch (err) {
      if (err instanceof FeedbackError) throw new ApiError(err.message, err.status);
      throw err;
    }
    // Counted after the body is read as a report: a client's malformed body is its bug, not a report it sent.
    const limited = await refuseWhenLimited(`feedback:${tenant}:${from.userId ? `user:${from.userId}` : from.actor}`, FEEDBACK_PER_HOUR, 3600);
    if (limited) return limited;
    const rec = await addFeedback(from, input);
    // The ops log takes only its closed set of fields (ids, words, numbers): the console's Logs page shows a crash
    // as a warning; the report itself is in the console's Feedback page.
    opsLog(input.kind === "crash" ? "warn" : "info", "feedback.received", { tenant, kind: rec.kind, client: rec.client.name, clientVersion: rec.client.version });
    return NextResponse.json({ id: rec.id, receivedAt: rec.receivedAt }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  return idempotent(req, () => postOnce(req));
}

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const raw = req.nextUrl.searchParams.get("limit");
    const limit = raw === null || raw === "" ? 20 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError("limit is a whole number from 1 to 100", 400);
    const from = await senderOf(tenant, actor);
    return NextResponse.json({ feedback: await listOwnFeedback(from, limit) });
  } catch (err) {
    return errorResponse(err);
  }
}
