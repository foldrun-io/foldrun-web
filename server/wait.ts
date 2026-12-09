// `?wait=true` — turn a run into a request/response call.
//
// Starting a run and returning a receipt is right for a schedule and wrong for
// a caller putting an agent behind their own endpoint: they want the answer.
// One definition, shared by the flow and agent run routes, so the two cannot
// disagree about what a waited run returns.

import { NextResponse, type NextRequest } from "next/server";
import { errorBody } from "./error-shape.ts";
import { runFor } from "./run-links.ts";
import type { Actor } from "@/server/auth";
import { waitForRun, runResult } from "@/lib/runner";
import { attemptFailure, runCost, runDisplayStatus, runFailure, runVerdict, stepFailure, type RunRecord } from "@/lib/store";
import { outcomeOf } from "@/lib/outcome";
import { personStopped } from "@/lib/failure";

/** Long enough for a real multi-step flow, short enough to not hold forever. */
const DEFAULT_TIMEOUT_S = 300;
const MAX_TIMEOUT_S = 900;

export function wantsWait(req: NextRequest): boolean {
  const v = req.nextUrl.searchParams.get("wait");
  return v === "" || v === "1" || v === "true";
}

function timeoutMs(req: NextRequest): number {
  const raw = Number(req.nextUrl.searchParams.get("timeout"));
  const secs = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_TIMEOUT_S) : DEFAULT_TIMEOUT_S;
  return secs * 1000;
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
  const { run, timedOut } = await waitForRun(tenant, workspace, started.id, timeoutMs(req));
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
    steps: run.steps.map((s) => ({
      agent: s.agent,
      status: s.status,
      skipReason: s.skipReason ?? null,
      // Why it has not started yet (9 Dec 2026): waiting for room in the
      // account's limits, or its sandbox waiting for a machine; else null.
      // An ended run waits for nothing, whatever a step it stopped still says.
      roomWait: run.status !== "completed" && run.status !== "failed" && (s.status === "pending" || s.status === "running") && s.roomWait ? s.roomWait : null,
      placementWait: run.status !== "completed" && run.status !== "failed" && (s.status === "running" || (s.status === "pending" && s.sandbox)) && s.placementWait ? s.placementWait : null,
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
    return NextResponse.json({ ...body, timedOut: true }, { status: 202 });
  }
  if (run.status === "awaiting-approval") {
    return NextResponse.json({ ...body, awaitingApproval: true }, { status: 202 });
  }
  return NextResponse.json(body, { status: 200 });
}
