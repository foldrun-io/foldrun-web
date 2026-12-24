// `?wait=true` — turn a run into a request/response call.
//
// Starting a run and returning a receipt is right for a schedule and wrong for
// a caller putting an agent behind their own endpoint: they want the answer.
// One definition, shared by the flow and agent run routes, so the two cannot
// disagree about what a waited run returns.

import { versionedJson } from "./api-version.ts";
import { publicBody } from "./public-names.ts";
import { NextResponse, type NextRequest } from "next/server";
import { errorBody } from "./error-shape.ts";
import { runFor } from "./run-links.ts";
import type { Actor } from "@/server/auth";
import { costEstimatedOf } from "@/server/cost-estimated";
import { runResult } from "@/lib/runner";
import { attemptFailure, readRunAsync, runCost, runDisplayStatus, runFailure, runVerdict, stepFailure, type RunRecord } from "@/lib/store";
import { outcomeOf } from "@/lib/outcome";
import { personStopped } from "@/lib/failure";
import { stepWaitsFor } from "@/components/live-run-model";

/**
 * The longest one request waits, counted from when it arrived (9 Dec 2026).
 * What sits in front of the platform cuts a request that stays silent too
 * long — the hosted edge at about 120 s, answering its own plain-text 524
 * while the run went on and the caller never got the verdict (cloudhost:
 * `?wait=true&timeout=900` cut at ~120 s). Past this the answer is the 202
 * with the run's id and its Location, and the caller asks again
 * (GET …/runs/<id>?wait=true) — the CLI does, 25 s at a time. One number,
 * here; the docs and the API document say it.
 */
export const WAIT_MAX_S = 100;
/** A `timeout` not given waits the longest. */
const DEFAULT_TIMEOUT_S = WAIT_MAX_S;

export function wantsWait(req: NextRequest): boolean {
  const v = req.nextUrl.searchParams.get("wait");
  return v === "" || v === "1" || v === "true";
}

/** When each request arrived (markArrival), for the wait's budget. */
const arrived = new WeakMap<Request, number>();

/** Note that `req` arrived now — the first call counts. A route that may wait
 *  calls it first thing, so the time its sign-in check, the door and the
 *  start took comes out of the wait, not on top of it. */
export function markArrival(req: Request): void {
  if (!arrived.has(req)) arrived.set(req, Date.now());
}

/** How long this request may still wait, in ms: the caller's `timeout`
 *  (else the longest), at most WAIT_MAX_S, less what has passed since it
 *  arrived; never below zero. */
export function waitBudgetMs(req: NextRequest, now = Date.now()): number {
  const raw = Number(req.nextUrl.searchParams.get("timeout"));
  const secs = Number.isFinite(raw) && raw > 0 ? Math.min(raw, WAIT_MAX_S) : DEFAULT_TIMEOUT_S;
  const since = now - (arrived.get(req) ?? now);
  return Math.max(0, secs * 1000 - since);
}

const OUT_OF_TIME = Symbol("out of time");

const going = (r: RunRecord) => r.status === "running" || r.status === "queued";

/** Until the run stops or `budgetMs` has passed. The deadline is asked
 *  before every read, so a wait whose time is spent answers with what it
 *  last saw instead of reading again past what the edge allows (Codex r1 #8,
 *  r2 #8); the record the route already holds is the first thing seen. */
async function waitWithin(tenant: string, workspace: string, started: RunRecord, budgetMs: number): Promise<{ run: RunRecord | null; timedOut: boolean }> {
  const deadline = Date.now() + budgetMs;
  let seen: RunRecord = started;
  for (;;) {
    if (!going(seen)) return { run: seen, timedOut: false };
    if (Date.now() >= deadline) return { run: seen, timedOut: true };
    // The read itself is held to the deadline too: one the pool keeps
    // waiting answers the 202 with the record in hand, not a late 503 (Codex r3 #5).
    const read = readRunAsync(tenant, workspace, started.id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof OUT_OF_TIME>((r) => { timer = setTimeout(() => r(OUT_OF_TIME), deadline - Date.now()); });
    // A read that fails (a busy pool, a refused connection) after the run
    // exists answers the 202 with what is in hand too: an error here would
    // hide the run's id, and a keyed retry would start it again (Codex r6 #2, #3).
    const now = await Promise.race([read, late]).catch((): typeof OUT_OF_TIME => OUT_OF_TIME).finally(() => clearTimeout(timer));
    if (now === OUT_OF_TIME) {
      read.catch(() => undefined);
      return { run: seen, timedOut: true };
    }
    if (!now) return { run: null, timedOut: false };
    seen = now;
    if (!going(seen)) return { run: seen, timedOut: false };
    const left = deadline - Date.now();
    if (left <= 0) return { run: seen, timedOut: true };
    await new Promise((r) => setTimeout(r, Math.min(250, left)));
  }
}

/**
 * Block until the run stops, then answer with what it produced.
 *
 * A caller scripting against this needs to tell apart "the agent answered",
 * "the agent failed", "a person has to approve something", and "it is still
 * going". The first two are both a 200 — the call worked, and the answer is
 * the run's own `status` (with `ok` and, when it failed, `failure`); 202 is
 * "not finished". A run that failed on its own terms (no model key, a step's
 * error) used to answer 500 (FOL-106): that read as the platform breaking,
 * paged whoever watches 5xx, and made clients retry a run that had already
 * ended. A start that is refused before any run exists — paused, no such
 * agent, overlap — never reaches here and keeps its 4xx.
 */
export async function waitAndRespond(
  req: NextRequest,
  tenant: string,
  workspace: string,
  started: RunRecord,
  /** Who asks: the answer is redacted for them as GET …/runs/{id} is (a
   *  step's error, a try's failure or the result may quote a release link). */
  actor: Pick<Actor, "role">,
  /** Fields the route's own answer carries that a waited one must too. */
  extra: Record<string, unknown> = {},
) {
  // No time left (the start took it): answer with the record in hand, not
  // another read that could run past what the edge allows (Codex r1 #8).
  const { run, timedOut } = await waitWithin(tenant, workspace, started, waitBudgetMs(req));
  if (!run) {
    return NextResponse.json(errorBody("run vanished", 500, { ok: false, runId: started.id }), { status: 500 });
  }

  const body = runFor({
    ...extra,
    ok: run.status === "completed",
    runId: run.id,
    status: run.status,
    result: runResult(run),
    // Why it failed, in one line — the failing step and its last error, as
    // the runs list shows it. null for every other status.
    failure: runFailure(run),
    // The run in the words the runs list uses (core outcome.ts): a run a
    // person stopped is `stopped` here though its status is stored as failed.
    // The verdict as the list reads it (from the run's summary line, not the
    // stored verdict), so the two never disagree (Codex: a test run's stored
    // verdict differs) — read from the line alone, no scan of the steps.
    outcome: outcomeOf(runDisplayStatus(run), runVerdict({ summary: run.summary ?? null })),
    costUsd: runCost(run),
    ...costEstimatedOf(run),
    steps: run.steps.map((s) => ({
      agent: s.agent,
      status: s.status,
      skipReason: s.skipReason ?? null,
      // Why it has not started yet (9 Dec 2026): waiting for room in the
      // account's limits, or its sandbox waiting for a machine; else null.
      // The one it waits for now, as the run page reads it (stepWaitsFor): an
      // ended run waits for nothing; waiting for room comes before a machine.
      roomWait: stepWaitsFor(s, run.status) === "room" ? s.roomWait! : null,
      placementWait: stepWaitsFor(s, run.status) === "machine" ? s.placementWait! : null,
      // Why this step failed, in the run's fixed kinds (FOL-657); null otherwise.
      failure: stepFailure(s, { stopped: personStopped(run) }),
      // And each try: one that failed before a later one succeeded says why
      // here too, without a second read of the run.
      ...(s.tries?.length ? { tries: s.tries.map((t, i) => ({ n: i + 1, status: t.status, failure: attemptFailure(s, i, { stopped: personStopped(run) }) })) } : {}),
    })),
  }, actor);

  // 202: started, not finished. Both cases are the caller's to handle rather
  // than a failure of ours — the run is still on disk and still readable at
  // /runs/{id}, which is what makes this safe to return early.
  if (timedOut) {
    // Where to ask next: the run, in its workspace (RFC 9110 §10.2.2 for a 202).
    const location = `/v1/projects/${encodeURIComponent(workspace)}/runs/${encodeURIComponent(run.id)}`;
    return versionedJson(req, publicBody(req, { ...body, timedOut: true }), { status: 202, headers: { location } });
  }
  if (run.status === "awaiting-approval") {
    return versionedJson(req, publicBody(req, { ...body, awaitingApproval: true }), { status: 202 });
  }
  return versionedJson(req, publicBody(req, body), { status: 200 });
}
