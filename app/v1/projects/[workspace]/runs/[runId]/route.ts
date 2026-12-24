import { costEstimatedOf } from "@/server/cost-estimated";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { creditsRate } from "@/lib/run-budget";
import { sharedRunRefusal } from "@/server/shared-agent";
import { NextRequest, NextResponse } from "next/server";
import { runMoneyWithSteps } from "@/server/run-charges";
import { requireCaller, errorResponse, requirePermission, refuse } from "@/server/api";
import { runFor } from "@/server/run-links";
import { sendingSteps } from "@/server/run-sends";
import { readRunAsync, runCost, runDisplayStatus, runFailure, runVerdict, withStepFailures } from "@/lib/store";
import { outcomeOf } from "@/lib/outcome";
import { eraseRun } from "@/server/run-erase";
import { markArrival, wantsWait, waitAndRespond } from "@/server/wait";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  markArrival(req);
  try {
    const { workspace, runId } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    // Off the event loop where the records are in the database.
    const run = await readRunAsync(tenant, workspace, runId);
    if (!run) return refuse("run not found", 404);
    const shared = await sharedRunRefusal(req, run, { actor });
    if (shared) return shared;
    // ?wait=true[&timeout=N] on a run already started: the same verdict
    // shape the run routes give, so a caller can keep waiting in short
    // requests instead of one long one. Anything in front of the platform
    // cuts a silent request (server/wait.ts WAIT_MAX_S) and a flow can run
    // for many minutes; `foldrun invoke --wait` asks in 25-second pieces and
    // comes back here for each one.
    if (wantsWait(req)) return await waitAndRespond(req, tenant, workspace, run, actor);
    // Why it failed, as the runs list and the run page say it (FOL-124).
    // Its money (FOL-157): the charge once the ledger settles it, the
    // list-price estimate until then, and which is final.
    // A caller who may not run things is not handed the link that releases a parked step (run-links.ts).
    // Each failed step and failed attempt says why in the same fixed kinds (FOL-657).
    // Each step's money too (FOL-658), merged into the steps this caller may
    // read: its part of the estimate, and of the charge once settled.
    const { money, steps } = await runMoneyWithSteps(tenant, run);
    // sends: true on each place whose agent holds a tool marked outward (run-sends.ts).
    const sends = sendingSteps(tenant, workspace, run.steps);
    const shown = runFor({ ...withStepFailures(run), failure: runFailure(run) }, actor);
    // creditsPerUsd: the console's rate, so a client shows these USD amounts
  // as credits without a rate of its own (FOL-660; null: show dollars).
  // outcome: the run in the runs list's words — `stopped` for a run a person
  // stopped, whose status is stored as failed (9 Dec 2026); its verdict read
  // from the run's summary, as the list reads it.
  // costUsd: the run's token cost at the models' list prices, the figure its
  // wait verdict and the runs list give (9 Dec 2026: it was missing here, so a
  // waived run read as costUsd null beside chargedUsd 0). Not the bill:
  // chargedUsd and coveredUsd are.
  return versionedJson(req, publicBody(req, { ...shown, steps: shown.steps.map((s, i) => ({ ...s, ...(steps[i] ?? {}), ...(sends[i] ? { sends: true } : {}) })), outcome: outcomeOf(runDisplayStatus(run), runVerdict({ summary: run.summary ?? null })), costUsd: runCost(run), ...costEstimatedOf(run), ...money, creditsPerUsd: creditsRate() }));
  } catch (err) {
    return errorResponse(err);
  }
}

// Erase a run from history — its record and its archived outputs. A run
// still in flight is stopped first: deleting the record out from under a
// live driver would leave a sandbox running with nothing to report to.
// The ledger line stays; money is not deleted because a trace was.
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  try {
    const { workspace, runId } = await ctx.params;
    // Erasing what happened is not running things: project:manage (an
    // admin), not run:start — an editor could wipe the trail of a run they
    // started that sent mail or made a bad change (30 Oct 2026).
    const tenant = (await requirePermission(req, "project:manage")).tenant;
    // The same erase POST …/runs/bulk { action: "delete" } does (run-erase.ts).
    if (!(await eraseRun(tenant, workspace, runId))) return refuse("run not found", 404);
    return NextResponse.json({ ok: true, deleted: runId });
  } catch (err) {
    return errorResponse(err);
  }
}
