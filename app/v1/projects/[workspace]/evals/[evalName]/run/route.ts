import { checkLaunchCaps } from "@/platform/queue";
// Run one eval. Synchronous by default: an eval is something you wait for —
// in CI, or watching the page — and its whole value is the verdict at the
// end, not a live trace. Each case's underlying agent run is recorded
// normally, so the detail is still there if you want it.
//
//   POST                     run it and answer with the result
//   POST { async: true }     202 { runId, startedAt } at once; the eval runs on
//   GET ?run=<id>            that run: running | done (its result) | failed | lost | unavailable
//   GET                      who holds the eval now, and the latest result
//
// Async because an eval of slow cases outlives a proxy: Cloudflare answers
// 524 after its read timeout (125 s by default) while the eval goes on, and
// the caller learned nothing. server/eval-runs.ts has the run records.

import { opsError } from "@/lib/ops-log.ts";
import { NextRequest, NextResponse, after } from "next/server";
import { requireTenant, errorResponse, requirePermission, refuse, refuseWith } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { jsonObject } from "@/server/body";
import { listEvals, runEval, evalCapTarget, evalBudgetOverride, writeEvalResult, readEvalResult } from "@/lib/evals";
import { claimEvalRun, readEvalRun, currentEvalRun } from "@/server/eval-runs";
import { idempotent } from "@/server/idempotency";
import { admit, type Permit } from "@/platform/admission";

export const maxDuration = 800;

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; evalName: string }> },
) {
  let permit: Permit | undefined;
  let handedOff = false;
  try {
    const { workspace, evalName } = await ctx.params;
    const tenant = (await requirePermission(req, "run:start")).tenant;

    const info = listEvals(tenant, workspace).find((e) => e.name === evalName);
    if (!info) return refuse(`eval ${evalName} not found`, 404);
    if (info.inputs) {
      return refuse(`${evalName} is a file of saved inputs, not an eval — run its flow with one instead`, 400);
    }
    if (info.trigger === "runs") {
      return refuse(`${evalName} grades real runs (trigger: runs) — it has no cases to run; POST …/evals/${evalName}/grade { run } grades one now`, 400);
    }
    if (info.cases.length === 0) {
      return refuse(`eval ${evalName} has no cases`, 400);
    }

    // Its cases start runs, so the run-start door first (FOL-477): full, the
    // eval is not claimed and starts nothing. One permit for the whole eval,
    // however many cases it starts (as a bulk rerun takes one), given back
    // when it ends — or at the permit's expiry, for a long one.
    const held = await admit("run_start", tenant);
    permit = held;
    // Read before the claim: nothing between taking it and the run may throw.
    const body = await jsonObject(req, { optional: true });
    const wantsAsync = body.async === true;
    const receipt = body.budget !== undefined || body.caps !== undefined ? { launchCapsHeld: true } : {};
    const budget = evalBudgetOverride(tenant, workspace, info, body.budget);
    if (body.caps !== undefined) {
      const { flow, steps } = evalCapTarget(tenant, workspace, info);
      await checkLaunchCaps(tenant, workspace, steps, flow, body.caps);
    }
    const claim = await claimEvalRun(tenant, workspace, evalName);
    if (!claim) {
      const holder = await currentEvalRun(tenant, workspace, evalName);
      return refuseWith(`${evalName} is already running${holder ? ` (run ${holder.runId}, since ${holder.startedAt})` : ""} — poll GET …/evals/${evalName}/run${holder ? `?run=${holder.runId}` : ""}`, 409, { ...(holder ?? {}) });
    }
    const run = async () => {
      try {
        const result = await runEval(tenant, workspace, info, { budget, caps: body.caps });
        writeEvalResult(tenant, workspace, result);
        await claim.finish({ result });
        return result;
      } catch (err) {
        await claim.finish({ error: err instanceof Error ? err.message : String(err) });
        throw err;
      } finally {
        await held.release();
      }
    };
    if (wantsAsync) {
      // after(): tracked by the server, so a graceful shutdown lets it finish
      // (Next.js self-hosting docs) — a bare promise would not be waited for.
      after(() => run().catch((err) => opsError("eval.run_failed", err, { tenant, workspace, eval: evalName })));
      handedOff = true;
      return versionedJson(req, { started: true, eval: evalName, runId: claim.runId, startedAt: claim.startedAt, ...receipt }, { status: 202 });
    }
    return versionedJson(req, { ...await run(), ...receipt });
  } catch (err) {
    return errorResponse(err);
  } finally {
    // The async eval gives it back when it ends.
    if (!handedOff) await permit?.release();
  }
}

/** One run by id (what an async caller polls), or the eval's current holder and latest result. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string; evalName: string }> }) {
  try {
    const { workspace, evalName } = await ctx.params;
    const tenant = await requireTenant(req);
    if (!listEvals(tenant, workspace).some((e) => e.name === evalName)) return refuse(`eval ${evalName} not found`, 404);
    const runId = req.nextUrl.searchParams.get("run");
    if (runId) {
      const view = await readEvalRun(tenant, workspace, evalName, runId);
      return NextResponse.json({ ...view, running: view.state === "running" });
    }
    const holder = await currentEvalRun(tenant, workspace, evalName);
    return NextResponse.json({
      running: !!holder,
      ...(holder ?? {}),
      result: readEvalResult(tenant, workspace, evalName),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
