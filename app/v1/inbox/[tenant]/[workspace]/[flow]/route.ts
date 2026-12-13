// A flow's inbox. An inbound-email service (Resend, Postmark, Mailgun,
// SendGrid, a Cloudflare Email Worker — anything that POSTs a received
// message) points at this URL, and the message starts the flow as its task:
// from, to, subject, then the text. Flows opt in with `trigger: email`.
//
// The same derived token as a webhook guards it; the two differ only in
// what the body is understood to be. An email flow is how "reply to this
// address and an agent handles it" exists without the platform becoming a
// mail client.

import { arrivalNow } from "@/lib/arrival";
import { deliveryRevision } from "@/lib/delivery-revision";
import { flowStartHooks } from "@/lib/start-hooks";
import { busyDelivery, errorResponse, refuse, refuseWith } from "@/server/api";
import { NextRequest, NextResponse } from "next/server";
import { loadFlow } from "@/lib/runner";
import { enqueueFlowRun } from "@/platform/queue";
import { startDelivery, TriggerRefused } from "@/platform/trigger-gate";
import { webhookToken, recordDelivery } from "@/lib/webhook";
import { clientIp, refuseWhenLimited, sameToken, BAD_CALLBACK_TOKENS } from "@/server/limits";
import { normaliseInboundEmail, emailTask, withTask, deliveryKey } from "@/lib/triggers";
import { platform } from "@/lib/platform";
import { refusalCode } from "@/lib/trigger-log";
import { admitted, Busy } from "@/platform/admission";
import { checkStart, StartHooksBusy, StartRefused } from "@/server/start-hooks";

/** Wrong tokens one caller may present in a window before a 429 — shared
 *  with the inbox and event URLs (server/limits.ts). */
const BAD_TOKENS = BAD_CALLBACK_TOKENS;

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ tenant: string; workspace: string; flow: string }> },
) {
  // When the door received it, before any await: a held burst's newest event is by this.
  const receivedAt = arrivalNow();
  try {
    const { tenant, workspace, flow: flowName } = await ctx.params;
    const log = (outcome: "accepted" | "invalid-token" | "not-webhook" | "no-flow" | "error" | "dropped" | "hook-refused", extra: object = {}) =>
      recordDelivery(tenant, workspace, { t: new Date().toISOString(), flow: flowName, outcome, ...extra });

    // The same three channels a hook takes (hooks/route.ts), so a sender
    // that can put the token in a header need not leave it in a URL.
    const header = req.headers.get("authorization") ?? "";
    const presented =
      (/^Bearer\s+(.+)$/i.exec(header)?.[1] ?? req.headers.get("x-foldrun-token") ?? req.nextUrl.searchParams.get("token") ?? "").trim();
    const expected = webhookToken(tenant, workspace, flowName);
    if (!sameToken(presented, expected)) {
      // Counted per caller, and only when refused: a sender with the right
      // token never meets this, so a stranger cannot throttle a real hook.
      const ip = clientIp(req);
      const limited = ip ? await refuseWhenLimited(`hook-refused:${ip}`, BAD_TOKENS.limit, BAD_TOKENS.windowSec) : null;
      if (limited) return limited;
      log("invalid-token");
      return refuse("invalid token", 401);
    }
    const flow = loadFlow(tenant, workspace, flowName);
    if (!flow) {
      log("no-flow");
      return refuse("flow not found", 404);
    }
    if (flow.trigger !== "email") {
      log("not-webhook", { detail: "not email-triggered" });
      return refuse(`flow ${flowName} is not email-triggered (set trigger: email)`, 400);
    }
    if (flow.steps.length === 0) {
      log("error", { detail: "flow has no steps" });
      return refuse("flow has no steps", 400);
    }
    const raw = (await req.text()).slice(0, 200_000);
    const mail = normaliseInboundEmail(req.headers.get("content-type"), raw);
    if (!mail) {
      log("error", { detail: "no message in the body" });
      return refuse("no message found — post JSON (from, subject, text) or a form-encoded inbound-parse body", 400);
    }
    const task = emailTask(mail);
    // A mail provider that retries a delivery, or a thread that arrives
    // twice, is one message. `idempotency: body:message_id` is the usual
    // shape here; a plain header works too.
    const key = deliveryKey(flow.idempotency, (n) => req.headers.get(n), raw);
    // The address rotated while the body was read: this message came to the
    // old one, and must not join (and spoil) a burst held from the new (Codex).
    // The same retryable answer the gate gives for it: a mail provider that
    // gives up on a 401 must not lose a message timing alone decided (Codex).
    // (Only a message that would be held: one started now was let in by the
    // address it came to, and is.)
    if (typeof flow.debounce === "number" && flow.debounce > 0 && webhookToken(tenant, workspace, flowName) !== expected) {
      log("dropped", { detail: "door-changed: the inbox address changed while this message arrived", bytes: raw.length });
      return refuseWith("the inbox address changed while this message arrived — send it again", 503, { code: "door_changed" }, { headers: { "retry-after": "2" } });
    }
    let gate: Awaited<ReturnType<typeof platform.admitTrigger>>;
    try {
      gate = await platform.admitTrigger(tenant, workspace, flow, {
        arrivedAt: receivedAt,
        deliveryKey: key,
        body: task,
        tag: "email",
        // What `filter:` reads: the message as normalised, not the provider's shape.
        fields: { from: mail.from, to: mail.to, subject: mail.subject, text: mail.text },
        // A throttled flow's window starts with its run, below (FOL-729).
        startsThroughGate: true,
        // What this message passed (the flow's door settings, the token its address carries): a held
        // burst is dropped at fire if they differ by then, e.g. a rotated address (In/Out S3).
        ...(typeof flow.debounce === "number" && flow.debounce > 0 ? { deliveryRevision: deliveryRevision(flow, [], [], { token: expected }) } : {}),
      });
    } catch (err) {
      // The flow's door changed (a deploy, a rotation) while this delivery was
      // checked: nothing was held; the sender sends it again (In/Out S3).
      if ((err as { code?: unknown } | null)?.code === "door_changed") {
        log("dropped", { detail: `door-changed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500), bytes: raw.length });
        return refuseWith(err instanceof Error ? err.message : "the flow's door changed — send it again", 503, { code: "door_changed" }, { headers: { "retry-after": "2" } });
      }
      throw err;
    }
    if (!gate.admit) {
      log("dropped", { detail: `${gate.reason}: ${gate.detail}`, bytes: raw.length });
      return NextResponse.json({ ok: true, started: false, reason: gate.reason, detail: gate.detail });
    }
    let run;
    try {
      // A run start, so the run-start door (FOL-477) — only where a run is made.
      // In/Out S3: the run.before hooks first, only for a message that makes a new
      // run (a duplicate is answered inside startDelivery and never asks).
      // The caller is the flow's token: the From line is the message's, not who sent it.
      // Asked inside admission, after foldrun's own refusals (Codex S3 r3).
      const beforeAdmit = () => checkStart({ tenant, workspace, door: "email", target: { kind: "flow", name: flow.name }, targetHooks: flowStartHooks(flow), caller: { kind: "flow-token" }, task });
      const make = (id?: string) => admitted("run_start", tenant, async () =>
        enqueueFlowRun(tenant, workspace, withTask(flow.steps, "email", task), flow.name, flow.model, ["email"], null, { ...(id && gate.request ? { id, request: gate.request } : {}), beforeAdmit }),
      );
      if (gate.request) {
        // idempotency: — at most one run per message (the run is the claim, FOL-686).
        const r = await startDelivery(tenant, workspace, flow, gate.request, (id) => make(id), key);
        if ("pending" in r) {
          log("dropped", { detail: "in-progress: this message is still being started", bytes: raw.length });
          return NextResponse.json({ ok: false, started: false, reason: "in-progress", detail: "this message is still being started — try again shortly" }, { status: 503, headers: { "retry-after": "30" } });
        }
        if (!("made" in r)) {
          const runId = "replayed" in r ? r.replayed.id : r.gone;
          const detail = `already handled this ${flow.idempotency} (run ${runId}) — no run started`;
          log("dropped", { detail: `duplicate: ${detail}`, bytes: raw.length });
          return NextResponse.json({ ok: true, started: false, reason: "duplicate", detail, runId });
        }
        run = r.made;
      } else run = await make();
    } catch (err) {
      // Throttled at the start (a keyed delivery, under the flow's lock): the
      // sender hears it as any gate refusal, and nothing was made.
      if (err instanceof TriggerRefused) {
        log("dropped", { detail: `${err.reason}: ${err.detail}`, bytes: raw.length });
        return NextResponse.json({ ok: true, started: false, reason: err.reason, detail: err.detail });
      }
      await platform.rollbackTrigger(tenant, workspace, flow, {
        deliveryKey: deliveryKey(flow.idempotency, (n) => req.headers.get(n), raw),
        reason: err instanceof Error ? err.message : String(err),
        // The account's waiting cap is logged as queue-full (FOL-100).
        code: refusalCode(err),
        // The window this admission started, and no other (FOL-729).
        ...(gate.admit && gate.window ? { window: gate.window } : {}),
      });
      if (err instanceof StartRefused) {
        log("hook-refused", { detail: err.message.slice(0, 500), bytes: raw.length });
        return refuse(err.message, 403);
      }
      if (err instanceof StartHooksBusy) {
        log("dropped", { detail: "start-hooks-busy: too many run.before hooks running at once", bytes: raw.length });
        return NextResponse.json({ error: err.message }, { status: 503, headers: { "retry-after": "2" } });
      }
      // Too many runs waiting: a 503 the sender retries, written down here.
      const busy = busyDelivery(err);
      if (busy) {
        log("dropped", { detail: `queue-full: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500), bytes: raw.length });
        return busy;
      }
      // The door is full (FOL-477): 429 or 503 with Retry-After, nothing started.
      if (err instanceof Busy) {
        log("dropped", { detail: `${err.code}: ${err.message}`.slice(0, 500), bytes: raw.length });
        return errorResponse(err);
      }
      throw err;
    }
    log("accepted", { runId: run.id, bytes: raw.length, detail: `from ${mail.from}: ${mail.subject}`.slice(0, 200) });
    return NextResponse.json({ ok: true, runId: run.id });
  } catch (err) {
    return errorResponse(err);
  }
}
