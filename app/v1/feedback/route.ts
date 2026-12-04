// Feedback, bug reports and crash reports for the foldrun team (4 Dec 2026). koder sends them on its own (a crash)
// or when the person asks it to; the operator console reads them (foldrun-admin, feedback.list).
//
//   POST { kind: feedback | bug | crash, text?, client: { name, version, os?, runtime? }, context?, requestId? }
//        → 201 { id, receivedAt }
//        text is required for feedback and bug (≤ 4,000 characters), optional for a crash; context is free-form JSON,
//        at most 16 KiB serialized (413 past it); 30 reports per person an hour (429 with Retry-After).
//   GET  ?limit= (1–100, default 20) → { feedback: [{ id, kind, text, client, status, receivedAt }] }, newest first:
//        what the calling credential sent, never anyone else's, and without the context it sent.
//
// Any signed-in caller of any role. GET lists what the CALLING CREDENTIAL sent: a person's sessions together, each key by
// itself — never by an address or a person read from one, since an address moves between people and a credential's id
// does not. The person behind a key (its maker, while a member) is recorded for the operator and decides the hour:
// 30 a person, across their keys and teams; keys with no person share 30 a team. A support view is not the person who
// sent it: refused. Free: nothing here is metered.

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse, requireCaller } from "@/server/api";
import type { Actor } from "@/server/auth";
import { idempotent, NO_REPLAY_HEADER } from "@/server/idempotency";
import { refuseWhenLimited } from "@/server/limits";
import { opsLog } from "@/lib/ops-log.ts";
import { memberIdOf } from "@/platform/member-payer";
import { addFeedback, feedbackInput, FeedbackError, listOwnFeedback, type FeedbackSender } from "@/platform/feedback";

/** Reports one person may send an hour, whichever team they send from. */
const FEEDBACK_PER_HOUR = 30;
/** The most a body may be: the limits of every field together, with room for JSON's quoting. */
const BODY_MAX = 64 * 1024;

/** Who is sending, or reading what they sent: the credential, and the person behind it as best known now. */
async function senderOf(tenant: string, actor: Actor): Promise<FeedbackSender> {
  if (actor.readOnly) throw new ApiError("a support view is not the person who sends feedback — sign in as yourself", 403);
  if (actor.kind === "user") return { tenant, userId: actor.id, person: actor.name, actor: `user:${actor.id}` };
  const email = actor.name.includes("@") ? actor.name.trim().toLowerCase() : null;
  const grantUser = (actor.credential as { user?: string } | undefined)?.user ?? null;
  // A `foldrun login` key's maker only while their stay began before the key (as FOL-595's payer is read); a key made
  // by hand names its maker's address. Attribution for the operator and the hour only: it never decides what is read.
  const userId = grantUser ?? (email ? await memberIdOf(tenant, email, actor.keyCreatedAt) : null);
  return { tenant, userId, person: email, actor: `key:${actor.id}` };
}

/** A declared length past the limit, refused before anything reads the body (the Idempotency-Key's hash included). */
const declaredTooBig = (req: NextRequest) => {
  const n = Number(req.headers.get("content-length"));
  return Number.isFinite(n) && n > BODY_MAX;
};
const tooBig = () => new ApiError(`a report is at most ${BODY_MAX} bytes`, 413);

async function readBody(req: NextRequest): Promise<unknown> {
  if (declaredTooBig(req)) throw tooBig();
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > BODY_MAX) throw tooBig();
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
    // Counted after the body is read as a report: a client's malformed body is its bug, not a report it sent. A person
    // is counted by their id alone (one person in three teams, or with five keys, has one hour); keys with no person
    // behind them share one hour per team.
    const limited = await refuseWhenLimited(from.userId ? `feedback:user:${from.userId}` : `feedback:${tenant}:keys`, FEEDBACK_PER_HOUR, 3600);
    if (limited) {
      // Never kept under the Idempotency-Key: the same report retried after Retry-After is taken then.
      if (req.headers.get("idempotency-key")?.trim()) limited.headers.set(NO_REPLAY_HEADER, "1");
      return limited;
    }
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
  if (declaredTooBig(req)) return errorResponse(tooBig());
  return idempotent(req, () => postOnce(req));
}

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const raw = req.nextUrl.searchParams.get("limit");
    const limit = raw === null || raw === "" ? 20 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError("limit is a whole number from 1 to 100", 400);
    if (actor.readOnly) throw new ApiError("a support view is not the person who sent feedback — sign in as yourself", 403);
    return NextResponse.json({ feedback: await listOwnFeedback({ tenant, actor: `${actor.kind}:${actor.id}` }, limit) });
  } catch (err) {
    return errorResponse(err);
  }
}
