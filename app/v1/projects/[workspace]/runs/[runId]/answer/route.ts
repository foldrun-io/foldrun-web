// Answer a question an agent asked mid-step (tools: [ask], ask_person). The
// agent is waiting in a live sandbox; the answer reaches it over the egress
// proxy on its next poll, and its trace records who answered and what.
// First answer wins: a second one is refused with the answer that stands.
// A question nobody is waiting on any more — closed when the ask timed out,
// marked unanswered on the record, or its step no longer running — is
// refused (409): an answer there would reach no one.

import { sharedRunRefusal } from "@/server/shared-agent";
import { sessionTurnRefusal } from "@/server/session-turn-guard";
import { NextRequest, NextResponse } from "next/server";
import { HANDBACK, type BrowserReply } from "@/platform/browser-ask";
import { sharedMember } from "@/platform/shared-agent";
import { publicOrigin } from "@/server/auth-flows";
import { actorOf, assertWorkspaceScope, requirePerson, errorResponse, requirePermission, refuse, refuseWith } from "@/server/api";
import { readRun } from "@/lib/store";
import { isQuestionStep } from "@/lib/approvals";
import { POST as approve } from "../approve/route";
import { ANSWER_MAX, answerQuestion, getQuestion } from "@/platform/operator-store";
import { approvalInput, askApprovalAfter, askApprovalBefore } from "@/lib/platform-hooks";
import { opsLog } from "@/lib/ops-log";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string; runId: string }> }) {
  try {
    const { workspace, runId } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "run:start");
    const body = (await jsonObject(req, { optional: true })) as Record<string, unknown>;
    const id = typeof body.question === "string" ? body.question : "";
    const handback = body.handback === true;
    const answer = handback ? HANDBACK : typeof body.answer === "string" ? body.answer.trim() : "";
    if (!id || !answer) return refuse("expected { question: <id>, answer }", 400);
    if (answer.length > ANSWER_MAX) return refuse(`an answer is at most ${ANSWER_MAX} characters`, 413);
    const run = readRun(tenant, workspace, runId);
    if (!run) return refuse("run not found", 404);
    const shared = await sharedRunRefusal(req, run, { write: true });
    if (shared) return shared;
    // A koder session's own cloud turn (FOL-466): only its owner answers what it asks the person.
    const notOwner = await sessionTurnRefusal(tenant, actor, run);
    if (notOwner) return notOwner;
    // A flow's `ask:` step waits at a gate (sg-…), not on a live question. The approval list gives its id beside
    // the others, so its answer was lost here with "no such question" (Claude Desktop, 25 Dec 2026). The approve
    // route takes it, under the same rules; a step that waits for a yes or no is never approved by typed text.
    if (/^sg-/.test(id) && !handback) {
      const asked = run.steps.find((s) => s.gate?.id === id);
      if (!asked) return refuse("no such question on this run — it may have expired", 404);
      if (!isQuestionStep(asked)) return refuse("this step is waiting for approval, not an answer — decide it with POST …/approve {decision, gate: <id>}", 409);
      const headers = new Headers(req.headers);
      for (const h of ["content-length", "idempotency-key"]) headers.delete(h);
      const res = await approve(new NextRequest(req.url.replace(/\/answer(?=\?|$)/, "/approve"), { method: "POST", headers, body: JSON.stringify({ decision: "approve", gate: id, note: answer }) }), ctx);
      return res.ok ? NextResponse.json({ ok: true, question: id, answer, by: await actorOf(req) }) : res;
    }
    const q = await getQuestion(tenant, runId, id);
    if (!q) return refuse("no such question on this run — it may have expired", 404);
    // FOL-167: an approval is decided, never answered: typed text here would
    // skip the approval rules (approvers:, a second person, a named person).
    if (q.kind === "approval") return refuse("this is a call waiting for approval — decide it with POST …/approve {decision, gate: <id>}", 409);
    if (handback && !q.browser) return refuse("handback requires an open browser question", 409);
    let reply: BrowserReply | undefined;
    if (q.browser) {
      const { actor: person } = await requirePerson(req, "run:start", { cliLogin: true });
      assertWorkspaceScope(person, workspace);
      if (!(await sharedMember(tenant, workspace, person.id))?.editor) return refuse("Project write access required", 403);
      if (!person.via?.cliLoginKey && req.headers.get("origin") !== publicOrigin(req)) return refuse("invalid origin", 403);
      if (q.project !== workspace || q.step === undefined || !q.attempt || run.steps[q.step]?.attemptId !== q.attempt ||
          run.billingRefused || run.budgetStop || run.test || Date.parse(q.browser.deadlineAt) <= Date.now())
        return refuse("this browser request has ended", 409);
      reply = { actor: person.id, handback };
    }
    if (q.answer === undefined) {
      const gone = (why: string) => refuse(`the agent is no longer waiting on this question — ${why}`, 409);
      if (q.closed) return gone("it stopped waiting (closed)");
      // The asking step: the one the lease named, else the one whose record
      // carries the question, else (not traced yet) any running step.
      const idx = typeof q.step === "number" ? q.step : run.steps.findIndex((s) => s.questions?.some((x) => x.id === id));
      const s = idx >= 0 ? run.steps[idx] : undefined;
      if (s?.questions?.find((x) => x.id === id)?.unanswered) return gone("it was marked unanswered");
      if (run.status !== "running") return gone(`the run is ${run.status}`);
      if (s ? s.status !== "running" : !run.steps.some((x) => x.status === "running")) {
        return gone(s ? `its step is ${s.status}` : "no step is running");
      }
    }
    const by = await actorOf(req);
    // approval.before: an answer is a person's decision too (core
    // platform-hooks.ts) — the project's code may refuse it; its lines ride
    // the answer onto the asking agent's trail. Only for an answer that would
    // be taken: one already given is answered below as before.
    const idx = typeof q.step === "number" ? q.step : run.steps.findIndex((s) => s.questions?.some((x) => x.id === id));
    const hookInput = approvalInput(tenant, workspace, run, {
      gate: { kind: "question", agent: idx >= 0 ? run.steps[idx]?.agent ?? null : null, at: idx >= 0 ? idx + 1 : null, id, question: q.question.slice(0, 1000) },
      decision: "answer",
      by: { email: actor.kind === "user" || !actor.name.startsWith("key:") ? actor.name : null, role: actor.role ?? null, via: "by a human" },
      answer,
    });
    let hookLines: { text: string; hook: NonNullable<import("@/lib/store").RunEvent["hook"]> }[] = [];
    if (q.answer === undefined) {
      const before = await askApprovalBefore(tenant, workspace, run, hookInput);
      if (!before.allow) {
        for (const e of before.events) opsLog("info", "approval.hook", { tenant, workspace, runId, text: e.text.slice(0, 300) });
        return refuse(`${before.refuse?.failed ? `the approval.before hook ${before.refuse.hook} failed, so the answer was not taken` : `hook ${before.refuse?.hook} refused the answer`}: ${before.refuse?.reason ?? ""}`, 403);
      }
      hookLines = before.events.filter((e) => e.hook).map((e) => ({ text: e.text, hook: e.hook! }));
    }
    const res = await answerQuestion(tenant, runId, id, answer, by, hookLines.length ? hookLines : undefined, reply);
    if (res?.conflict) return refuseWith("The browser changed or is held. Hand it back before answering.", 409, { reason: "busy" });
    if (!res) return refuse("no such question on this run — it may have expired", 404);
    if (res.approval) return refuse("this is a call waiting for approval — decide it with POST …/approve {decision, gate: <id>}", 409);
    if (res.closed) return refuse("the agent is no longer waiting on this question — it stopped waiting (closed)", 409);
    if (res.already) {
      return refuseWith("already answered", 409, { answer: res.question.answer, by: res.question.by ?? null, answeredAt: res.question.answeredAt });
    }
    // approval.after: the answer is taken; its hooks watch (lines in the answer and the ops log).
    const after = await askApprovalAfter(tenant, workspace, run, hookInput);
    for (const e of after) opsLog("info", "approval.hook", { tenant, workspace, runId, text: e.text.slice(0, 300) });
    return NextResponse.json({ ok: true, question: id, answer: res.question.answer, by, ...(after.length ? { hooks: after.map((e) => e.text) } : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
