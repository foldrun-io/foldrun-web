// Event-based trigger: POST here and the flow runs, with the request body
// delivered as the run's task. Flows must opt in with `trigger: webhook`.
//
// The token is per-flow, derived from the install's secret key, so there is
// nothing extra to store and rotating the key rotates every hook. It may
// arrive as `Authorization: Bearer <token>`, as `X-Foldrun-Token`, or in the
// URL's `?token=` — in that order. The URL is the leakier channel and stays
// supported because most webhook senders have nowhere to put a header; a
// caller that does should use one.
//
// A flow may additionally demand a provider's signature (`signature:` in its
// frontmatter — github, stripe, slack or a plain hmac): then the token says
// where the delivery was meant to land and the signature says who sent it,
// and both have to hold. Slack's url_verification handshake is answered
// here without starting anything, because a URL that cannot answer it is
// never saved on their side.
//
// A sender foldrun has no scheme for (Twilio, Svix/Resend, Shopify…) is
// checked by the customer's own code instead: `delivery: file` hands the
// first step the whole request — method, public URL, headers, exact bytes —
// at inputs/webhook.json, held for the run like any input (FOL-163).
//
// Or before any run: `hooks:` on the flow names webhook.before hooks (on:
// webhook.before, core door.ts) — the customer's code at the door, in a
// WebAssembly engine on a throwaway thread. Each reads the request and
// answers refuse, respond (a handshake echoing a challenge, the reply a
// sender expects), start, or respond and start. A GET reaches a flow only
// through one: a sender that verifies its URL with a GET is answered by the
// customer's code, never by a rule of ours per sender.

import { arrivalNow } from "@/lib/arrival";
import { flowStartHooks } from "@/lib/start-hooks";
import { busyDelivery, errorResponse, refuse, refuseWith } from "@/server/api";
import { NextRequest, NextResponse } from "next/server";
import { loadFlow } from "@/lib/runner";
import { enqueueFlowRun } from "@/platform/queue";
import { startDelivery, TriggerRefused } from "@/platform/trigger-gate";
import { webhookToken, recordDelivery } from "@/lib/webhook";
import { clientIp, refuseWhenLimited, sameToken, BAD_CALLBACK_TOKENS } from "@/server/limits";
import { verifyWebhookSignature, withTask, deliveryKey, webhookDeliveryFile, WEBHOOK_DELIVERY_FILE, lowerHeaders, publicUrl, senderHeaders, doorSecrets } from "@/lib/triggers";
import { runDoorHooks, doorRequest, DOOR_LIMITS, type DoorResponse } from "@/lib/door";
import { resolveHooks, type HookDef } from "@/lib/hooks";
import { hookOnOf, deliveryRevision, signingUsed, hookSecretsUsed, type DoorUsed } from "@/lib/delivery-revision";
import { libraryDir } from "@/lib/library";
import { readRun, workspaceDir } from "@/lib/store";
import { holdRunInputBytes, releaseRunInputs } from "@/lib/storage";
import { newRunId } from "@/lib/runner";
import { platform } from "@/lib/platform";
import { webhookFilterPayload } from "@/lib/trigger-filter";
import { refusalCode } from "@/lib/trigger-log";
import { admitted, Busy } from "@/platform/admission";
import { checkStart, StartHooksBusy, StartRefused } from "@/server/start-hooks";

/** Wrong tokens one caller may present in a window before a 429 — shared
 *  with the inbox and event URLs (server/limits.ts). */
const BAD_TOKENS = BAD_CALLBACK_TOKENS;

/** Deliveries one flow with webhook.before hooks takes a minute: each costs a
 *  thread on the web server, and its token is in a URL anyone it leaks to
 *  can send to. One account's share of the engine (door.ts perKey) is the
 *  other half. */
const DOOR_DELIVERIES = { limit: 300, windowSec: 60 } as const;

type Ctx = { params: Promise<{ tenant: string; workspace: string; flow: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}

/** A GET reaches a flow only through its webhook.before hooks (a URL check). */
export async function GET(req: NextRequest, ctx: Ctx) {
  return handle(req, ctx);
}

/** The reply a webhook.before hook chose, as it chose it (core door.ts has
 *  already held it to data types, its own x- headers and the fixed ones). */
function doorReply(r: DoorResponse) {
  return new NextResponse(r.body, { status: r.status, headers: r.headers });
}

async function handle(req: NextRequest, ctx: Ctx) {
  // When the door received it, before any await: a held burst's newest event is by this.
  const receivedAt = arrivalNow();
  try {
    const { tenant, workspace, flow: flowName } = await ctx.params;
    // Every delivery is written down, refused ones especially: a hook that
    // "never fires" and a hook firing into a refusal look identical from
    // the sender's side, and the log is what tells them apart.
    const log = (
      outcome: "accepted" | "invalid-token" | "invalid-signature" | "not-webhook" | "no-flow" | "error" | "dropped" | "hook-refused" | "answered",
      extra: object = {},
    ) => recordDelivery(tenant, workspace, { t: new Date().toISOString(), flow: flowName, outcome, ...extra });

    // The header first, the query string second. Both are accepted because
    // the two kinds of caller cannot be served by one: Stripe, GitHub and
    // every other service that takes a URL in a form field has nowhere to
    // put a header, while anything scripted does — and a URL is the leakier
    // channel, turning up in proxy logs, access logs, browser history and
    // screenshots long after the request. So senders that can use the
    // safer one now may, and the ones that cannot are unaffected.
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
    if (flow.trigger !== "webhook") {
      log("not-webhook");
      return refuse(flow.trigger === "email"
              ? `flow ${flowName} is email-triggered — its address is /v1/inbox/…, not /v1/hooks/…`
              : `flow ${flowName} is not webhook-triggered (set trigger: webhook)`, 400);
    }
    if (flow.steps.length === 0) {
      log("error", { detail: "flow has no steps" });
      return refuse("flow has no steps", 400);
    }
    // In/Out S3: a flow's hooks: may name run.before hooks too (on: run.before), asked
    // where the run is made, below. Only the others are this door's delivery
    // hooks — a GET, the rate and body limits and the hook run read those.
    const named = flow.hooks ?? [];
    // Cheap: each name's hook.md `on:` only (the project's over the library's), never its code, before the rate check (Codex S3 r4).
    // A hook folder that cannot be looked at is a passing fault: the sender is asked again.
    let startOnes: Set<string>;
    // run.after and failure.before hooks on a flow are the runner's, not this door's (Codex).
    let runnerOnes: Set<string>;
    try {
      const onOf = new Map(named.map((n) => [n, hookOnOf(workspaceDir(tenant, workspace), libraryDir(tenant), n)] as const));
      startOnes = new Set(named.filter((n) => onOf.get(n) === "run.before"));
      runnerOnes = new Set(named.filter((n) => onOf.get(n) === "run.after" || onOf.get(n) === "failure.before"));
    } catch (err) {
      log("error", { detail: err instanceof Error ? err.message : String(err) });
      return refuseWith("a hook of this flow could not be read — send it again", 503, { code: "hooks_unreadable" }, { headers: { "retry-after": "2" } });
    }
    const doorNames = named.filter((n) => !startOnes.has(n) && !runnerOnes.has(n));
    if (req.method === "GET" && !doorNames.length) {
      return refuse(`a GET reaches flow ${flowName} only through a webhook.before hook — name one in its hooks: (on: webhook.before)`, 405);
    }

    // Whatever was posted becomes context for the first step. Read whole
    // before any signature check: every scheme signs the exact bytes. The
    // signature, idempotency: body:<field> and filter: read the WHOLE body
    // (the proxy's body limit bounds it); only what the run is handed is cut
    // to 20,000 characters. Until 30 Oct 2026 the cut came first, so every
    // signed delivery over 20 KB failed its HMAC with a 401 — a GitHub push
    // or a Stripe invoice event is often that big.
    if (doorNames.length) {
      const limited = await refuseWhenLimited(`hook-door:${tenant}:${workspace}:${flowName}`, DOOR_DELIVERIES.limit, DOOR_DELIVERIES.windowSec);
      if (limited) {
        log("dropped", { detail: "rate-limited: too many deliveries a minute to a flow with webhook.before hooks" });
        return limited;
      }
    }
    const bytes = Buffer.from(await req.arrayBuffer());
    if (doorNames.length && bytes.length > DOOR_LIMITS.bodyBytes) {
      log("error", { detail: `body of ${bytes.length} bytes — a flow with webhook.before hooks takes at most ${DOOR_LIMITS.bodyBytes}` });
      return refuse(`a flow with webhook.before hooks takes a body of at most ${DOOR_LIMITS.bodyBytes / 1048576} MB`, 413);
    }
    const full = bytes.toString("utf8");
    const raw = full.slice(0, 20_000);
    // A GET is a URL check answered by the flow's webhook.before hooks: it has no
    // body for a signature: to sign, so the built-in check is for POSTs.
    // A flow that debounces holds deliveries for a later run: what each check
    // here used is recorded beside it (the token verified above, the signing
    // value read with the check, each webhook.before hook's grant), so the burst
    // keeps their fingerprint, and read again after the checks (below).
    const debounced = typeof flow.debounce === "number" && flow.debounce > 0;
    // The signing value is read once: the check verifies with it and the
    // fingerprint records it (Codex).
    const signing = req.method === "GET" && !debounced ? {} : signingUsed(tenant, workspace, flow);
    const used: DoorUsed = debounced ? { token: expected, ...signing } : {};
    const verdict = req.method === "GET"
      ? { ok: true, reason: "a GET is the webhook.before hooks'", challenge: undefined }
      : verifyWebhookSignature(tenant, workspace, flow, full, (name) => req.headers.get(name), Date.now(), flow.signingSecret ? (signing[`sign:${flow.signingSecret}`] ?? null) : undefined);
    if (verdict.challenge) {
      log("accepted", { detail: "slack url_verification" });
      return NextResponse.json({ challenge: verdict.challenge });
    }
    if (!verdict.ok) {
      log("invalid-signature", { detail: verdict.reason });
      return refuse(verdict.reason, 401);
    }

    // webhook.before hooks: the customer's code at the door. Anything wrong with
    // them — missing, not on: webhook.before, a secret they may not hold, a throw,
    // a timeout — refuses the delivery: a guard that breaks is not a door
    // left open. The sender hears a plain sentence; the log has the detail.
    let door: Awaited<ReturnType<typeof runDoorHooks>> | null = null;
    // The webhook.before hooks this delivery passed, as they were run: their fingerprint goes with a held burst.
    let doorHooks: HookDef[] = [];
    if (doorNames.length) {
      const r = resolveHooks({ workspaceRoot: workspaceDir(tenant, workspace), libraryRoot: libraryDir(tenant), names: doorNames });
      doorHooks = r.hooks;
      const notDoor = r.hooks.filter((h) => h.on !== "webhook.before").map((h) => `hook ${h.name} is on: ${h.on}, not on: webhook.before`);
      const secrets: Record<string, Record<string, string>> = {};
      const bad = [...r.missing.map((n) => `no hook named ${n} in hooks/ or the library`), ...r.errors, ...notDoor];
      for (const h of r.hooks) {
        const got = doorSecrets(tenant, workspace, h.secrets ?? []);
        if ("error" in got) bad.push(`hook ${h.name}: ${got.error}`);
        else {
          secrets[h.name] = got.secrets;
          if (debounced) used[`hook:${h.name}`] = JSON.stringify(got);
        }
      }
      if (bad.length) {
        log("error", { detail: `webhook.before hooks: ${bad.join("; ")}`.slice(0, 500) });
        return refuse("this flow's webhook.before hooks cannot run — its delivery log says why", 500);
      }
      const all = lowerHeaders(req.headers.entries());
      const url = publicUrl(req.url, all);
      const headers = senderHeaders(all, expected);
      door = await runDoorHooks(r.hooks, (h) => doorRequest({ method: req.method, url, headers, body: bytes }, secrets[h.name] ?? {}), { key: tenant });
      if (door.busy) {
        log("dropped", { detail: "door-busy: too many webhook.before hooks running at once" });
        return NextResponse.json({ error: "busy — try again" }, { status: 503, headers: { "retry-after": "2" } });
      }
      if (!door.ok) {
        // What a hook threw may quote a secret it held: never into the log.
        let why = String(door.failure ?? "failed");
        for (const v of Object.values(secrets).flatMap((m) => Object.values(m))) if (v.length >= 4) why = why.split(v).join("[secret]");
        log("error", { detail: `webhook.before hook ${door.hook}: ${why}`.slice(0, 500) });
        return refuse("a webhook.before hook failed — this flow's delivery log says why", 500);
      }
      if (door.refuse) {
        log("hook-refused", { detail: `${door.hook}: ${door.refuse.reason}`.slice(0, 500) });
        return refuse(door.refuse.reason, door.refuse.status);
      }
      if (!door.start) {
        log("answered", { detail: `${req.method} answered ${door.respond?.status ?? 200}, no run` });
        return doorReply(door.respond!);
      }
    }
    // What the run is handed: the body, or what a webhook.before hook chose.
    const task = door?.input ?? raw;
    // The token, a signing value or a hook's grant changed while this delivery
    // was checked: which one it passed is not known, so it is asked again.
    if (debounced) {
      const now: DoorUsed = { token: webhookToken(tenant, workspace, flowName), ...signingUsed(tenant, workspace, flow) };
      for (const h of doorHooks) Object.assign(now, hookSecretsUsed(tenant, workspace, h));
      if (Object.keys({ ...used, ...now }).some((k) => used[k] !== now[k])) {
        log("dropped", { detail: "the flow's token, signing secret or a webhook.before hook's secrets changed while this delivery was checked" });
        return refuseWith("busy — try again", 503, { code: "door_changed" }, { headers: { "retry-after": "2" } });
      }
    }

    // idempotency:, throttle:, debounce:, disable_after: — whether this
    // delivery becomes a run. A drop is a 200: the delivery arrived and was
    // understood, and the flow's own file says one run is enough. Anything
    // else and a sender with retries would hammer the hook forever trying
    // to deliver a duplicate we deliberately ignored.
    const key = deliveryKey(flow.idempotency, (n) => req.headers.get(n), full);
    let gate: Awaited<ReturnType<typeof platform.admitTrigger>>;
    try {
      gate = await platform.admitTrigger(tenant, workspace, flow, {
        arrivedAt: receivedAt,
        deliveryKey: key,
        // What the run is handed — a webhook.before hook's input when it chose one —
        // so a debounced burst fires with what an immediate start would (Codex S3 r4).
        body: task,
        tag: "webhook_payload",
        // Which of its hooks this door took as run.before hooks: a debounced burst asks them again at fire and
        // waits if a deploy changed them meanwhile, so no hook is run by neither stage (Codex S3 r4).
        startHooks: [...startOnes],
        // What this delivery was checked against (signature and its secret, filter:, idempotency:, these
        // webhook.before hooks as run): a held burst is dropped at fire if the flow's door differs by then.
        ...(debounced ? { deliveryRevision: deliveryRevision(flow, startOnes, doorHooks, used) } : {}),
        // A throttled flow's window starts with its run, below (FOL-729).
        startsThroughGate: true,
        // What `filter:` reads: the body as JSON (null when it is not, which
        // no filter matches). Only parsed when the flow has a filter.
        ...(flow.filter != null ? { fields: webhookFilterPayload(full) } : {}),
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
      // The sender still hears the reply its hook chose: it expects that
      // shape, whether or not this delivery became a run.
      if (door?.respond) return doorReply(door.respond);
      return NextResponse.json({ ok: true, started: false, reason: gate.reason, detail: gate.detail });
    }

    // delivery: file — the request held for the run before it is queued,
    // under the id it will have; let go again when it does not start.
    // A run start, so it takes the run-start door (FOL-477) — only where a
    // run is made: a duplicate delivery is still answered when it is full.
    const make = (runId: string | null) => admitted("run_start", tenant, async () => {
      // In/Out S3: the run.before hooks, only for a delivery that makes a new run
      // (a duplicate is answered inside startDelivery and never asks), asked
      // inside admission after foldrun's own refusals (a full waiting room
      // stays a 503 to retry, Codex S3 r3); refused, held bytes are let go
      // below. The caller is the flow's token.
      const beforeAdmit = () => checkStart({ tenant, workspace, door: "webhook", target: { kind: "flow", name: flow.name }, targetHooks: flowStartHooks(flow), caller: { kind: "flow-token" }, expectTargetStart: [...startOnes], task, inputs: runId && flow.delivery === "file" ? [WEBHOOK_DELIVERY_FILE] : [] });
      try {
        const inputs = runId && flow.delivery === "file"
          ? [await holdRunInputBytes(tenant, workspace, runId, WEBHOOK_DELIVERY_FILE, webhookDeliveryFile({ method: req.method, url: req.url, headers: req.headers.entries(), body: bytes, token: expected }))]
          : null;
        return await enqueueFlowRun(
          tenant, workspace, withTask(flow.steps, "webhook_payload", task), flow.name,
          undefined, [], null,
          { ...(runId ? { id: runId } : {}), ...(inputs ? { inputs } : {}), ...(gate.request ? { request: gate.request } : {}), beforeAdmit },
        );
      } catch (err) {
        // Only when no run kept the bytes: a run that exists owns them.
        if (runId && flow.delivery === "file" && !readRun(tenant, workspace, runId)) await releaseRunInputs(tenant, workspace, runId).catch(() => {});
        throw err;
      }
    });
    let run;
    try {
      if (gate.request) {
        // idempotency: — at most one run per delivery, whichever copy of it
        // gets here first (the run is the claim, FOL-686).
        const r = await startDelivery(tenant, workspace, flow, gate.request, (id) => make(id), key);
        if ("pending" in r) {
          log("dropped", { detail: "in-progress: this delivery is still being started", bytes: raw.length });
          return NextResponse.json({ ok: false, started: false, reason: "in-progress", detail: "this delivery is still being started — try again shortly" }, { status: 503, headers: { "retry-after": "30" } });
        }
        if (!("made" in r)) {
          const runId = "replayed" in r ? r.replayed.id : r.gone;
          const detail = `already handled this ${flow.idempotency} (run ${runId}) — no run started`;
          log("dropped", { detail: `duplicate: ${detail}`, bytes: raw.length });
          if (door?.respond) return doorReply(door.respond);
          return NextResponse.json({ ok: true, started: false, reason: "duplicate", detail, runId });
        }
        run = r.made;
      } else {
        run = await make(flow.delivery === "file" ? newRunId() : null);
      }
    } catch (err) {
      // Throttled at the start (a keyed delivery, under the flow's lock): the
      // sender hears it as any gate refusal, and nothing was made.
      if (err instanceof TriggerRefused) {
        log("dropped", { detail: `${err.reason}: ${err.detail}`, bytes: raw.length });
        if (door?.respond) return doorReply(door.respond);
        return NextResponse.json({ ok: true, started: false, reason: err.reason, detail: err.detail });
      }
      // The gate started the throttle window. Not true if the run could not
      // start — undo it, so the sender's retry is a fresh event.
      await platform.rollbackTrigger(tenant, workspace, flow, {
        deliveryKey: deliveryKey(flow.idempotency, (n) => req.headers.get(n), full),
        reason: err instanceof Error ? err.message : String(err),
        // The account's waiting cap is logged as queue-full (FOL-100).
        code: refusalCode(err),
        // The window this admission started, and no other (FOL-729).
        ...(gate.admit && gate.window ? { window: gate.window } : {}),
      });
      if (err instanceof StartRefused) {
        log("hook-refused", { detail: `run.before hook ${err.message}`.slice(0, 500), bytes: raw.length });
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
    log("accepted", { runId: run.id, bytes: raw.length, ...(flow.signature ? { detail: verdict.reason } : door ? { detail: "webhook.before hooks: start" } : {}) });
    if (door?.respond) return doorReply(door.respond);
    return NextResponse.json({ ok: true, runId: run.id });
  } catch (err) {
    return errorResponse(err);
  }
}
