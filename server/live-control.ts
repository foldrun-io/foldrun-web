import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { NextRequest, NextResponse } from "next/server";
import { readRun } from "@/lib/store";
import { platform } from "@/lib/platform";
import { billing } from "@/platform/billing";
import { sharedMember } from "@/platform/shared-agent";
import { controlSessions } from "@/platform/live-control-door";
import { liveControls as controls, liveId, LiveError, takeoverEnabled, validateLiveBody, clientId, counter } from "@/platform/live-control";
import type { LiveInputResponse, LiveStatus } from "@/platform/live-control-contract";
import { setting } from "@/platform/settings";
import { jsonObject } from "./body.ts";
import { tooManyAttempts } from "./limits.ts";
import { assertWorkspaceScope, errorResponse, requirePerson, refuseWith } from "./api.ts";
import { publicOrigin } from "./auth-flows.ts";
import { sharedRunRefusal } from "./shared-agent.ts";
import { sessionTurnRefusal } from "./session-turn-guard.ts";

export type LiveContext = { params: Promise<{ workspace: string; runId: string }> };
function query(req: NextRequest): Record<string, unknown> {
  const q = req.nextUrl.searchParams;
  const b = Object.fromEntries(q);
  if (q.size !== Object.keys(b).length || Object.keys(b).some(k => !["sessionId", "generation", "clientId"].includes(k)) ||
      (b.sessionId !== undefined && !liveId(b.sessionId)) || (b.clientId !== undefined && !clientId(b.clientId)) ||
      (b.generation !== undefined && (!b.sessionId || !/^\d+$/.test(b.generation) || !counter(Number(b.generation)))))
    throw new LiveError("Use sessionId, optional generation with sessionId, and a 16–128 character clientId.", 400);
  return b;
}

function failure(e: unknown, req: NextRequest) {
  if (!(e instanceof LiveError)) return errorResponse(e, req);
  if (e.status === 429) return tooManyAttempts(1, e.message, e.reason);
  return refuseWith(e.message, e.status, e.reason ? { reason: e.reason } : {});
}

type Replay = (run: () => Promise<Response>, bytes: Uint8Array) => Promise<Response>;
const json = (value: unknown) => NextResponse.json(value, { headers: { "cache-control": "no-store" } });
export async function liveRequest(req: NextRequest, ctx: LiveContext, kind: "status" | "control" | "input", replay?: Replay) {
  try {
    const { workspace: project, runId } = await ctx.params;
    const { tenant, actor } = await requirePerson(req, "run:start", { cliLogin: true });
    assertWorkspaceScope(actor, project);
    if (!(await sharedMember(tenant, project, actor.id))?.editor) return refuseWith("Ask a Project editor for write access to control this browser.", 403);
    if (kind !== "status" && !actor.via?.cliLoginKey && req.headers.get("origin") !== publicOrigin(req)) return refuseWith("Submit the request from the signed-in dashboard origin.", 403);
    let bytes: Uint8Array = new Uint8Array();
    const body = kind === "status" ? undefined : await jsonObject(req, { maxBytes: 16384, capture: raw => { bytes = raw; } });
    if (body) validateLiveBody(body, kind === "input");
    const run = readRun(tenant, project, runId);
    if (!run) return refuseWith("Run not found. Check the Project and runId.", 404);
    const denied = await sharedRunRefusal(req, run, { write: true }) ?? await sessionTurnRefusal(tenant, actor, run);
    if (denied) return denied;
    const b = body ?? query(req);
    const client = typeof b.clientId === "string" ? b.clientId : "";
    const base = { tenant, project, runId };
    const respond = async (sessionId: string): Promise<LiveStatus | LiveInputResponse> => {
      const s = { ...base, sessionId };
      if (!takeoverEnabled()) throw new LiveError("Control is disabled. Continue watching the live stream.", 409, "disabled");
      let r = await controls.read(s, takeoverEnabled());
      if (b.generation !== undefined && Number(b.generation) !== r.generation) throw new LiveError("Read status for the current generation.", 409, "stale");
      const step = run.steps[r.step], held = step?.holding;
      const release = kind === "control" && b.action === "release";
      if (run.test || run.status !== "running" || (!release && (run.billingRefused || run.budgetStop)) || step?.status !== "running" ||
          !held || step.attemptId !== r.attempt || step.sandbox?.ref !== r.pod || step.sandbox.kind !== "k8s") {
        await controls.revoke(s, r.epoch);
        throw new LiveError("This attempt ended. Refresh the session list.", 409, "expired");
      }
      if (r.holder && r.holder.actor !== actor.id && !(await sharedMember(tenant, project, r.holder.actor))?.editor) {
        await controls.revoke(s, r.epoch);
        throw new LiveError("Control was revoked. Refresh the session list.", 409, "expired");
      }
      // A handback needs no remaining credit. Release before consulting the
      // wallet and quote its resulting status exactly as a subsequent GET.
      if (release) r = await controls.write(s, actor.id, b, 0);
      const bill = billing(), pricing = run.pricing;
      const usd = bill.price({ tokenCostUsd: 0, steps: 1, computeSecs: 3600, compute: { coreSecs: held.cpus * 3600,
        gibSecs: held.memGiB * 3600, diskGibSecs: (held.diskGiB ?? 0) * 3600, busyCpuSecs: 0, flatSecs: 0 } },
        await bill.waive(tenant, pricing), pricing).computeUsd / 3600;
      const rate = platform.creditsPerUsd?.();
      if (usd && !rate) throw new LiveError("Pricing is unavailable. Continue watching and ask the operator to check billing.", 409, "disabled");
      let seconds = Math.max(0, Number(setting("runner.browser_wait_sec")) - (step.waitedSec ?? 0));
      if (usd > 0) {
        const wallet = await bill.accountCredits?.(tenant);
        const budget = run.budgetUsd == null ? Infinity : run.budgetUsd - (platform.budgetSpend?.(run) ?? run.budgetUsd);
        seconds = Math.max(0, Math.min(seconds, Math.min(wallet?.pots.boughtUsd ?? 0, budget) / usd));
      }
      if (kind !== "status") {
        if (seconds <= 0 && !release) { await controls.revoke(s, r.epoch); throw new LiveError("Paid waiting time is exhausted. Continue watching the stream.", 409, "expired"); }
        try { if (!release) r = await controls.write(s, actor.id, b, seconds, kind === "input"); }
        catch (e) {
          if (kind === "control" && b.action === "take") await controls.audit(s, actor.id, "refusal", "take refused", 0, randomUUID());
          throw e;
        }
        if (kind === "input") {
          const batch = r.batch!;
          return { input: { batchId: batch.batchId, accepted: batch.end - batch.firstSeq + 1, status: "queued" } };
        }
        const epoch = r.epoch;
        while (r.state === "claiming" || r.state === "releasing") {
          await sleep(80);
          r = await controls.read(s, takeoverEnabled());
          if (r.epoch !== epoch) throw new LiveError("Control changed. Read status before continuing.", 409, "stale");
        }
        if (b.action === "take" && r.state !== "held") throw new LiveError("The browser is busy. Wait for idle status.", 409, "busy");
      }
      return controls.status(r, actor.id, client, seconds, usd * (rate ?? 0));
    };
    if (kind === "status" && b.sessionId === undefined) {
      const sessions: LiveStatus[] = [];
      if (run.status !== "running" || run.test || !takeoverEnabled()) return json({ sessions });
      for (const id of await controlSessions(base)) {
        try { const status = await respond(id); if ("state" in status && status.state !== "closed") sessions.push(status); }
        catch (e) { if (!(e instanceof LiveError && [404, 409].includes(e.status))) throw e; }
      }
      return json({ sessions });
    }
    const runAction = async () => {
      try {
        const result = await respond(b.sessionId as string);
        return json("input" in result ? result : { control: result });
      } catch (e) { return failure(e, req); }
    };
    if (replay && (b.action === "take" || b.action === "release")) return await replay(runAction, bytes);
    return await runAction();
  } catch (e) { return failure(e, req); }
}
