import { atConflict, atOf, publicBody } from "@/server/public-names";
import { NO_STEP_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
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
import { NextRequest } from "next/server";
import { assertWorkspaceScope, errorResponse, refuseWith, versionedRefusal, requirePermission, requirePerson, ApiError } from "@/server/api";
import { assertMayDecideApproval, decideApproval, deliverEvent, isHookGateId } from "@/lib/approvals";
import { decideApprovalQuestion, getQuestion } from "@/platform/operator-store";
import { approvalInput, askApprovalAfter, askApprovalBefore } from "@/lib/platform-hooks";
import { opsLog } from "@/lib/ops-log";
import { hookGateOpen, readRun } from "@/lib/store";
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
      at?: number;
      step?: number;
      payload?: unknown;
      gate?: unknown;
      raise?: unknown;
      all?: unknown;
    };
    // Only the two words the docs name. Until 30 Oct 2026 anything but the
    // exact "reject" approved — `"deny"`, `"REJECT"`, a typo'd key — so a
    // script meaning to stop a risky step let it run. A payload alone still
    // means approve: releasing a wait: event step is the only thing it does.
    if (body.decision !== "approve" && body.decision !== "reject" && !(body.decision === undefined && body.payload !== undefined)) {
      throw new ApiError('decision must be "approve" or "reject"', 400);
    }
    // `at`: which waiting agent, its index in the run from 0; the older `step` is still read.
    const conflict = atConflict(body);
    if (conflict) throw new ApiError(conflict, 400);
    const at = atOf(body) as number | undefined;
    // `all: true` decides every agent waiting on a person at once — said, never
    // assumed (Codex review, 13 Dec 2026): a page that lost its selector (one
    // loaded before a deploy reads `step` where the answer now says `at`)
    // would otherwise decide them all.
    if (body.all !== undefined && typeof body.all !== "boolean") throw new ApiError("all is true or false: true decides every agent waiting on a person", 400);
    if (body.all === true && (at !== undefined || body.gate !== undefined || body.payload !== undefined)) {
      throw new ApiError("all decides every waiting agent — it does not go with at, gate or payload", 400);
    }
    if (at !== undefined && !(Number.isInteger(at) && at >= 0)) {
      throw new ApiError("at must be an agent's index in the run, a whole number from 0", 400);
    }
    const decision: "approve" | "reject" = body.decision === "reject" ? "reject" : "approve";
    // FOL-669: a budget gate is answered by naming it; raise continues with
    // more. FOL-793: a `!` / `ask:` gate's opening may be named too (sg-…),
    // and then only that opening is decided. Checked again in core.
    if (body.gate !== undefined && !(typeof body.gate === "string" && /^[\w-]{1,80}$/.test(body.gate))) {
      throw new ApiError("gate is a gate's id, as the run's agent or the inbox gives it: an approval gate (sg-…), an agent a hook holds (hg-…), a budget gate (bg-…) or a call waiting for approval (q_…)", 400);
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
        if (at !== undefined && at !== live.step) throw new ApiError(`the agent at ${at} is not the one waiting on that approval`, 409);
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
        return versionedJson(req, publicBody(req, { ok: true, decision, gate: body.gate, ...(typeof live.step === "number" ? { steps: [live.step] } : { steps: [] }), ...(after.length ? { hooks: after.map((e) => e.text) } : {}) }));
      }
    }

    // FOL-794: agent.before hooks hold this agent's start. Decided by core on
    // the one path every gate takes; here, by a person — signed in, or with
    // their own `foldrun login` — never by a key made by hand.
    let person = actor;
    if (typeof body.gate === "string" && isHookGateId(body.gate)) {
      person = (await requirePerson(req, "run:start", { cliLogin: true })).actor;
      assertWorkspaceScope(person, workspace);
      const run = readRun(tenant, workspace, runId);
      const notOwner = run ? await sessionTurnRefusal(tenant, person, run) : null;
      if (notOwner) return notOwner;
    }

    if (body.payload !== undefined) {
      if (decision !== "approve") throw new ApiError("a payload releases a wait: event step — it cannot go with a reject", 400);
      const run = readRun(tenant, workspace, runId);
      if (!run) throw new ApiError("run not found", 404);
      const onEvent = run.steps
        .map((s, i) => ({ s, i }))
        .filter(({ s, i }) => s.status === "awaiting-approval" && s.waitFor === "event" && !hookGateOpen(s) && (at === undefined || at === i));
      if (onEvent.length === 0) {
        throw new ApiError(
          at === undefined
            ? "a payload is for an agent waiting on wait: event, and this run has none waiting"
            : `the agent at ${at} is not waiting on wait: event — a payload is only for such an agent`,
          400,
        );
      }
      const text = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload);
      if (text.length > 20_000) throw new ApiError("payload is at most 20000 characters", 400);
      const { steps } = await deliverEvent(tenant, workspace, runId, text, { by: `by ${actor.name}`, step: at });
      return versionedJson(req, publicBody(req, { ok: true, decision, steps }));
    }

    // Nothing named: one agent waiting on a person is decided; several are
    // refused with the list unless the caller said `all: true`. A caller
    // pinned before 2026-12-14 keeps what its version promised: nothing
    // named decides every one.
    //
    // The one found here is what is decided, by its index: the decision
    // reads the run again, and a gate that parked in between must not be
    // decided with it (Codex r2, 13 Dec 2026). None found: an index no agent
    // has, so the decision finds nothing and says why (a budget gate, or
    // nothing waiting) rather than deciding whatever parked since.
    //
    // `all: false`, said out loud, asks for the same at any pin: the MCP tool
    // sends it, so its one contract holds whatever version the caller is on.
    // The refusal is kept for an Idempotency-Key like any answer: a retry
    // after one of the two was decided elsewhere is told the same, and
    // decides nothing (Codex r3, 13 Dec 2026).
    let target = at;
    if (at === undefined && body.gate === undefined && body.all !== true && (body.all === false || !pinnedBefore(req, NO_STEP_VERSION))) {
      const run = readRun(tenant, workspace, runId);
      const waiting = (run?.steps ?? []).flatMap((s, i) =>
        s.status === "awaiting-approval" && s.waitFor !== "event" && !hookGateOpen(s) && !(s.budgetGate && !s.budgetGate.answeredAt) ? [{ at: i, agent: s.agent, ...(s.gate && !s.gate.answer ? { gate: s.gate.id } : {}) }] : [],
      );
      if (waiting.length > 1) {
        return versionedRefusal(
          req,
          `${waiting.length} agents are waiting on a person — name one with { at }${waiting.some((w) => w.gate) ? " or { gate }" : ""}, or decide every one with { all: true }: ${waiting.map((w) => `${w.at} (${w.agent}${w.gate ? `, gate ${w.gate}` : ""})`).join(", ")}`,
          400,
          publicBody(req, { waiting }) as Record<string, unknown>,
        );
      }
      // FOL-794: only a start a hook holds is waiting: named here, so core's
      // refusal says which gate to name (an unnamed decision never decides it).
      target = waiting.length === 1 ? waiting[0].at : (run?.steps ?? []).findIndex(hookGateOpen);
    }

    const { steps } = await decideApproval(tenant, workspace, runId, {
      decision,
      note: body.note,
      reason: body.reason,
      step: target,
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
      actor: person.kind === "user" || !person.name.startsWith("key:") ? { email: person.name, role: person.role } : { email: null, role: person.role },
    });

    return versionedJson(req, publicBody(req, { ok: true, decision, steps }));
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
