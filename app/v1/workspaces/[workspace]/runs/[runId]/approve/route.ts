// Approve or reject the steps a run is paused on, from the dashboard or an
// API key.
//
// The decision itself lives in core (approvals.ts) because the emailed link
// route makes the same one; this route contributes the caller's identity and
// the JSON shape the dashboard expects.
//
// `payload` releases a step parked on `wait: event` with what the person
// typed, as the run's event URL would — recorded as delivered by them, not
// by "an external event". Only for such a step: anywhere else it is a 400.

import { sharedRunRefusal } from "@/server/shared-agent";
import { sessionTurnRefusal } from "@/server/session-turn-guard";
import { NextRequest, NextResponse } from "next/server";
import { assertWorkspaceScope, errorResponse, refuseWith, requirePermission, requirePerson, ApiError } from "@/server/api";
import { assertMayDecideApproval, decideApproval, deliverEvent } from "@/lib/approvals";
import { decideApprovalQuestion, getQuestion } from "@/platform/operator-store";
import { approvalInput, askApprovalAfter, askApprovalBefore } from "@/lib/platform-hooks";
import { opsLog } from "@/lib/ops-log";
import { readRun } from "@/lib/store";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string; runId: string }> },
) {
  try {
    const { workspace, runId } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    const sharedNo = await sharedRunRefusal(req, readRun(tenant, workspace, runId), { write: true });
    if (sharedNo) return sharedNo;
    const body = (await jsonObject(req, { optional: true })) as {
      decision?: unknown;
      reason?: string;
      note?: string;
      step?: number;
      payload?: unknown;
      gate?: unknown;
      raise?: unknown;
    };
    // Only the two words the docs name. Until 30 Oct 2026 anything but the
    // exact "reject" approved — `"deny"`, `"REJECT"`, a typo'd key — so a
    // script meaning to stop a risky step let it run. A payload alone still
    // means approve: releasing a wait: event step is the only thing it does.
    if (body.decision !== "approve" && body.decision !== "reject" && !(body.decision === undefined && body.payload !== undefined)) {
      throw new ApiError('decision must be "approve" or "reject"', 400);
    }
    if (body.step !== undefined && !(Number.isInteger(body.step) && (body.step as number) >= 0)) {
      throw new ApiError("step must be a step's index, a whole number from 0", 400);
    }
    const decision: "approve" | "reject" = body.decision === "reject" ? "reject" : "approve";
    // FOL-669: a budget gate is answered by naming it; raise continues with
    // more. Checked again, with the gate, in core's decision.
    if (body.gate !== undefined && !(typeof body.gate === "string" && /^[\w-]{1,80}$/.test(body.gate))) {
      throw new ApiError("gate is a budget gate's id, as the run's step or the inbox gives it", 400);
    }
    if (body.raise !== undefined && (typeof body.raise !== "number" || !Number.isFinite(body.raise))) {
      throw new ApiError("raise is an amount in USD", 400);
    }
    if (body.payload !== undefined && (body.gate !== undefined || body.raise !== undefined)) {
      throw new ApiError("a payload releases a wait: event step — it does not answer a budget gate", 400);
    }

    // FOL-167: a gate id that names a live approval — a tool.before hook asked
    // a person about one call, and the step is waiting on it right now. Its
    // own path: a person must decide (a key made by hand is not one), under
    // the flow's approvers: and the second-person rule, and the decision
    // reaches only the call that asked. Anything else named `gate` goes on to
    // core as before (a budget gate); a live approval never falls through.
    // Only an operator question's id (q_…) is looked up there, so a budget
    // gate (bg-…) never depends on the operator store being reachable.
    if (typeof body.gate === "string" && body.gate.startsWith("q_")) {
      const run = readRun(tenant, workspace, runId);
      if (!run) throw new ApiError("run not found", 404);
      const live = await getQuestion(tenant, runId, body.gate);
      if (live?.kind === "approval") {
        if (body.raise !== undefined) throw new ApiError("raise answers a budget gate — this gate is a call waiting for approval", 400);
        if (body.step !== undefined && body.step !== live.step) throw new ApiError(`step ${body.step} is not the step waiting on that approval`, 409);
        const { actor: person } = await requirePerson(req, "run:start", { cliLogin: true });
        // A login's key keeps the scope it was made with; the person's own
        // may have narrowed since (removed from this project).
        assertWorkspaceScope(person, workspace);
        const notOwner = await sessionTurnRefusal(tenant, person, run);
        if (notOwner) return notOwner;
        // The asking step must still be running: an answer to a step that
        // ended reaches no call.
        // The step must still be running and its trace must not already say
        // the call gave up waiting (a timeout writes that before the close).
        const s = typeof live.step === "number" ? run.steps[live.step] : undefined;
        const traced = s?.questions?.find((x) => x.id === body.gate);
        // And it must be the try that is running now: the attempt the question
        // says it came from (sandbox-supplied) against the one the runner
        // recorded on the step (trusted). A retry's sandbox cannot run an
        // earlier try's call, so a decision for it would reach nothing.
        const stale = !live.attempt || !s?.attemptId || live.attempt !== s.attemptId;
        if (run.status !== "running" || !s || s.status !== "running" || traced?.unanswered || stale) {
          throw new ApiError(`the step is no longer waiting on this approval — the run is ${run.status}${s ? `, its step ${s.status}${traced?.unanswered ? ", the call stopped waiting" : stale ? ", and the try that asked has ended" : ""}` : ""}`, 409);
        }
        assertMayDecideApproval(tenant, workspace, run, decision, { email: person.name, role: person.role });
        const reason = (typeof body.reason === "string" ? body.reason.trim() : "") || (typeof body.note === "string" ? body.note.trim() : "");
        // approval.before: the project's own code may refuse this decision
        // (core platform-hooks.ts); its lines ride the decision onto the
        // asking agent's trail — the run's record is its runner's to write.
        const hookInput = approvalInput(tenant, workspace, run, {
          gate: { kind: "hook", agent: s.agent ?? null, at: typeof live.step === "number" ? live.step + 1 : null, id: body.gate, ...(live.approval?.tool ? { tool: live.approval.tool } : {}), question: live.question.slice(0, 1000) },
          decision,
          by: { email: person.name, role: person.role ?? null, via: "by a human" },
          ...(reason ? { note: reason } : {}),
        });
        const before = await askApprovalBefore(tenant, workspace, run, hookInput);
        if (!before.allow) {
          for (const e of before.events) opsLog("info", "approval.hook", { tenant, workspace, runId, text: e.text.slice(0, 300) });
          throw new ApiError(`${before.refuse?.failed ? `the approval.before hook ${before.refuse.hook} failed, so the decision was not taken` : `hook ${before.refuse?.hook} refused the ${decision === "approve" ? "approval" : "rejection"}`}: ${before.refuse?.reason ?? ""}`, 403);
        }
        const hookLines = before.events.filter((e) => e.hook).map((e) => ({ text: e.text, hook: e.hook! }));
        const out = await decideApprovalQuestion(tenant, runId, body.gate, { decision, by: person.name, ...(reason ? { reason } : {}), ...(hookLines.length ? { hookLines } : {}) });
        if (!out.ok) {
          if (out.why === "already") {
            return refuseWith("that approval was already decided", 409, { decision: out.question?.decision ?? null, by: out.question?.by ?? null });
          }
          if (out.why === "expired") throw new ApiError("this approval expired: the call stopped waiting for a decision and did not run — it reads \"expired\", and a decision now reaches nothing", 409);
          throw new ApiError(out.why === "closed" ? "the step stopped waiting on this approval (it timed out, or its try ended)" : "that approval is not waiting any more", out.why === "gone" ? 404 : 409);
        }
        // approval.after: the decision is taken; its hooks watch. The agent
        // may already have read the decision, so their lines are said in the
        // answer and the ops log, not on the agent's trail.
        const after = await askApprovalAfter(tenant, workspace, run, hookInput);
        for (const e of after) opsLog("info", "approval.hook", { tenant, workspace, runId, text: e.text.slice(0, 300) });
        return NextResponse.json({ ok: true, decision, gate: body.gate, ...(typeof live.step === "number" ? { steps: [live.step] } : { steps: [] }), ...(after.length ? { hooks: after.map((e) => e.text) } : {}) });
      }
    }

    if (body.payload !== undefined) {
      if (decision !== "approve") throw new ApiError("a payload releases a wait: event step — it cannot go with a reject", 400);
      const run = readRun(tenant, workspace, runId);
      if (!run) throw new ApiError("run not found", 404);
      const onEvent = run.steps
        .map((s, i) => ({ s, i }))
        .filter(({ s, i }) => s.status === "awaiting-approval" && s.waitFor === "event" && (body.step === undefined || body.step === i));
      if (onEvent.length === 0) {
        throw new ApiError(
          body.step === undefined
            ? "a payload is for a step waiting on wait: event, and this run has none waiting"
            : `step ${body.step} is not waiting on wait: event — a payload is only for such a step`,
          400,
        );
      }
      const text = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload);
      if (text.length > 20_000) throw new ApiError("payload is at most 20000 characters", 400);
      const { steps } = await deliverEvent(tenant, workspace, runId, text, { by: `by ${actor.name}`, step: body.step });
      return NextResponse.json({ ok: true, decision, steps });
    }

    const { steps } = await decideApproval(tenant, workspace, runId, {
      decision,
      note: body.note,
      reason: body.reason,
      step: body.step,
      ...(body.gate !== undefined ? { gate: body.gate as string } : {}),
      ...(body.raise !== undefined ? { raise: body.raise as number } : {}),
      // Who answered a budget gate, by name, for its record.
      who: actor.name,
      by: "by a human",
      // Who is deciding, so the flow's `approvers:` and the rule against
      // approving your own run have someone to check. A key is a caller,
      // not a person: it carries a role but no address, so it passes the
      // self-approval rule and only an `approvers:` list can stop it.
      // A key minted by a person carries their address as its name: it
      // decides as them, so their own run cannot be approved with their key.
      actor: actor.kind === "user" || !actor.name.startsWith("key:") ? { email: actor.name, role: actor.role } : { email: null, role: actor.role },
    });

    return NextResponse.json({ ok: true, decision, steps });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
