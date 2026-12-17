import { atConflict, atOf, publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { readRun } from "@/lib/store";
// Re-run a finished flow from one of its steps, as a new run. The body picks
// the point: { agent: "emailer" } for the first step running that agent, or
// { step: 2 } by the trace's own 1-based numbering. Steps before it are
// carried with their results as context and never billed again; the chosen
// step and everything after runs fresh — later steps consumed the earlier
// ones' results, so re-running only the middle would ship stale work.

import { sharedRunRefusal } from "@/server/shared-agent";
import { NextRequest } from "next/server";
import { admit, type Permit } from "@/platform/admission";
import { errorResponse, payerOf, starterOf, requirePermission, ApiError, refuse } from "@/server/api";
import { rerunFrom } from "@/platform/queue";
import { markArrival, wantsWait, waitAndRespond } from "@/server/wait";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { callerOf, doorOf, rerunCheck } from "@/server/start-hooks";

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  let permit: Permit | undefined;
  try {
    const { workspace, runId } = await ctx.params;
    // When this request was let in (plan limits slice 1b).
    const authorizedAt = Date.now();
    const { tenant, actor } = await requirePermission(req, "run:start");
    const sharedNo = await sharedRunRefusal(req, readRun(tenant, workspace, runId), { write: true });
    if (sharedNo) return sharedNo;
    permit = await admit("run_start", tenant);
    const body = (await jsonObject(req, { optional: true })) as { agent?: string; at?: number; step?: number; instruction?: string; budget?: unknown; caps?: unknown; allowedHosts?: unknown };
    // `at` (1-based, the number in the run); the older `step` is still read.
    const conflict = atConflict(body);
    if (conflict) return refuse(conflict, 400);
    const at = atOf(body);
    // A number that was sent is used or refused, before any agent fallback:
    // `{ agent, at: "2" }` must not quietly start at that agent's first place
    // (Codex r3). A null was refused before 2026-12-14 too.
    if (at !== undefined && !(Number.isInteger(at) && (at as number) >= 1)) {
      return refuse(`at is where in the run to start, a whole number from 1 — not ${JSON.stringify(at)}`, 400);
    }
    if (!body.agent && typeof at !== "number") {
      return refuse("expected { agent } or { at } — where to re-run from", 400);
    }
    if (body.instruction !== undefined && typeof body.instruction !== "string") throw new ApiError("instruction is text: what the agent it starts from is told this once", 400);
    // FOL-595: whoever asks for the re-run pays for it, never the source
    // run's payer (a person, or their own `foldrun login` key; else none).
    const payer = await payerOf(tenant, actor);
    const run = await rerunFrom(tenant, workspace, runId, { agent: body.agent, step: typeof at === "number" ? at : undefined }, starterOf(actor), { instruction: body.instruction, budget: body.budget, caps: body.caps, allowedHosts: body.allowedHosts, authorizedAt, ...(payer ? { payer } : {}), beforeCreate: rerunCheck(tenant, workspace, doorOf(req), callerOf(tenant, actor)) });
    await permit?.release();
    const receipt = {
      ...(body.budget !== undefined || body.caps !== undefined ? { launchCapsHeld: true } : {}),
      ...(run.allowedHosts ? { allowedHosts: run.allowedHosts } : {}),
    };
    if (wantsWait(req)) return await waitAndRespond(req, tenant, workspace, run, actor, receipt);
    return versionedJson(req, publicBody(req, { ok: true, ...receipt, runId: run.id, from: runId, steps: run.steps.length }));
  } catch (err) {
    return errorResponse(err, req);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  // A ?wait is counted from here (server/wait.ts WAIT_MAX_S).
  markArrival(args[0]);
  return idempotent(args[0], () => postOnce(...args));
}
