// Gates and questions waiting on a person, across the workspaces a caller
// may see — what GET /v1/approvals answers and what the inbox lists. One
// function each, so the banner, the approvals list and the inbox never
// disagree about what is waiting (see app/v1/approvals/route.ts for why the
// unit is the waiting step, not the run).

import { hookGateOpen, listAllRunSummaries, readRun } from "@/lib/store";
import { isQuestionStep, startAskText } from "@/lib/approvals";
import { findMember, standingOf } from "@/server/users";
import { sessionTurnOf } from "@/platform/session-turns";
import { can, type Role } from "@/platform/permissions";
import { scopeAllows } from "@/platform/scope";
import { browserAvailable } from "@/platform/browser-ask";
import { openQuestions, type OpenQuestion } from "@/platform/operator-store";
import { opsError } from "@/lib/ops-log.ts";

export interface PendingGate {
  workspace: string;
  runId: string;
  flow: string;
  /** Index into the run's steps — what the approve route takes as `step`. */
  step: number;
  agent: string;
  /** The `ask:` text, when the flow wrote one; else the step's instruction. */
  question: string;
  /** It wants an answer to the flow's `ask:`, not a yes or no. */
  asked: boolean;
  /** An approval on a run the caller started: someone else must give it (the
   *  caller may still reject). Absent when they may decide, or on a question. */
  needsSecondPerson?: true;
  startedAt: string;
  /** When this gate started waiting — the last event's time, which is the
   *  "waiting for an answer" line the runner writes when it parks. */
  waitingSince: string;
  /** FOL-669: the run's budget holds this gate — one entry for the group it
   *  holds. Answered with POST …/runs/<id>/approve {decision, gate, raise?}. */
  budget?: { gate: string; spentUsd: number; ceilingUsd: number; steps: number; creditsPerUsd?: number };
  /** FOL-793: this opening's id (a `!` or `ask:` gate) — what POST
   *  …/runs/<id>/approve {decision, gate} names, so the answer reaches the
   *  gate the person saw and never one that opened since. Absent on a step
   *  that parked before gates had ids. */
  gate?: string;
  /** FOL-794: agent.before hooks ask a person before this agent starts: which,
   *  and why. `gate` (hg-…) must be named, by a person foldrun can name. */
  hooks?: { hook: string; reason: string }[];
}

/** A question an agent asked mid-step (tools: [ask]) — its sandbox is live
 *  and waiting. Answered with POST …/runs/<id>/answer {question: id}. */
export interface PendingQuestion {
  kind: "question";
  browser?: { available: boolean; deadlineAt: string };
  id: string;
  workspace: string;
  runId: string;
  flow: string;
  agent: string;
  /** The asking step's index in run.steps, when its lease said. */
  step?: number;
  question: string;
  options?: string[];
  askedAt: string;
  /** FOL-167: not a question to type into — a tool.before hook asked a person
   *  to approve one call. Decided with POST …/runs/<id>/approve {decision,
   *  gate: id}; `tool` and `hooks` are what the sandbox said about it. */
  approval?: { tool: string; hooks: string[] };
}

/** Every gate and question waiting on a person in the workspaces `scope` allows. */
export async function pendingForPeople(tenant: string, scope: string[] | null, viewer?: { email: string; role?: string | null }): Promise<{ approvals: PendingGate[]; questions: PendingQuestion[] }> {
  const actor = { workspaces: scope };
  const me = viewer?.email.trim().toLowerCase();
    const approvals: PendingGate[] = [];
    for (const r of listAllRunSummaries(tenant)) {
      if (!r.awaitingApproval) continue;
      if (!scopeAllows(actor.workspaces, r.workspace)) continue;
      const budgetGates = new Set<string>();
      r.steps.forEach((s, i) => {
        if (s.status !== "awaiting-approval") return;
        const second = me && r.startedBy === me ? { needsSecondPerson: true as const } : {};
        // FOL-669: a budget gate is one question for its whole group, a
        // person's whatever the steps also say (wait: event included).
        const bg = s.budgetGate && !s.budgetGate.answeredAt ? s.budgetGate : null;
        if (bg) {
          if (budgetGates.has(bg.id)) return;
          budgetGates.add(bg.id);
          approvals.push({
            workspace: r.workspace,
            runId: r.id,
            flow: r.flow,
            step: i,
            agent: s.agent,
            question: s.instruction || "",
            asked: false,
            startedAt: r.startedAt,
            waitingSince: s.waitingSince ?? r.startedAt,
            budget: { gate: bg.id, spentUsd: bg.spentUsd, ceilingUsd: bg.ceilingUsd, steps: bg.steps, ...(bg.creditsPerUsd ? { creditsPerUsd: bg.creditsPerUsd } : {}) },
          });
          return;
        }
        // FOL-794: a hook holds the agent's start — a person's to answer,
        // whatever the step waited on before (wait: event included).
        if (hookGateOpen(s)) {
          approvals.push({
            workspace: r.workspace,
            runId: r.id,
            flow: r.flow,
            step: i,
            agent: s.agent,
            question: startAskText(s.gate!),
            asked: false,
            startedAt: r.startedAt,
            waitingSince: s.gate!.openedAt,
            gate: s.gate!.id,
            hooks: (s.gate!.asks ?? []).map(({ hook, reason }) => ({ hook, reason })),
            ...second,
          });
          return;
        }
        // wait: event steps park with the same status but wait on a webhook,
        // not a person; a banner asking someone to approve them would be
        // asking for a thing no button can do.
        if (s.waitFor === "event") return;
        const asked = isQuestionStep(s);
        approvals.push({
          workspace: r.workspace,
          runId: r.id,
          flow: r.flow,
          step: i,
          agent: s.agent,
          question: (s.ask ?? "").trim() || s.instruction || "",
          asked,
          ...(asked ? {} : second),
          startedAt: r.startedAt,
          waitingSince: s.waitingSince ?? r.startedAt,
          ...(s.gate && !s.gate.answer ? { gate: s.gate.id } : {}),
        });
      });
    }
    approvals.sort((a, b) => (a.waitingSince < b.waitingSince ? -1 : 1));
    // Questions asked mid-step, for steps still running — a question left
    // open by a step that ended has nobody waiting for its answer, and one
    // closed (its ask timed out) never comes back from openQuestions.
    const runs = new Map(listAllRunSummaries(tenant).map((r) => [r.id, r]));
    const questions: PendingQuestion[] = [];
    // Questions live in Redis. One that cannot be read lists none here and
    // says so in the log, rather than failing the banner, the approvals list
    // and the inbox with it (FOL-134); gates come from the run records.
    let open: OpenQuestion[] = [];
    try {
      open = await openQuestions(tenant);
    } catch (err) {
      opsError("inbox.questions_unreadable", err);
    }
    for (const q of open) {
      const r = runs.get(q.runId);
      if (!r || r.status !== "running" || !scopeAllows(actor.workspaces, r.workspace)) continue;
      const named = typeof q.step === "number" ? r.steps[q.step] : undefined;
      if (typeof q.step === "number" && named?.status !== "running") continue;
      const step = named ?? r.steps.find((s) => s.status === "running");
      if (!step) continue;
      // FOL-167: a call held by an earlier try of a step that is retrying
      // reaches nothing; the approve route refuses it, so it is not listed.
      if (q.kind === "approval" || q.browser) {
        const run = readRun(tenant, r.workspace, r.id);
        if (q.browser && (q.project !== r.workspace || run?.context?.shared)) continue;
        const live = typeof q.step === "number" ? run?.steps[q.step] : undefined;
        if (!q.attempt || !live?.attemptId || live.attemptId !== q.attempt) continue;
      }
      if (q.browser) {
        if (!viewer || Date.parse(q.browser.deadlineAt) <= Date.now()) continue;
        const member = await findMember(tenant, { email: viewer.email });
        const standing = member && await standingOf(tenant, member.id);
        if (!standing || !can(standing.role, "run:start") || (viewer.role && !can(viewer.role as Role, "run:start")) ||
            !scopeAllows(standing.workspaces, r.workspace)) continue;
        if (readRun(tenant, r.workspace, q.runId)?.context?.session) {
          const turn = await sessionTurnOf(tenant, q.runId);
          if (turn && turn.owner !== standing.person.id) continue;
        }
      }
      questions.push({
        kind: "question",
        id: q.id,
        workspace: r.workspace,
        runId: r.id,
        flow: r.flow,
        agent: step.agent,
        ...(typeof q.step === "number" ? { step: q.step } : {}),
        question: q.question,
        ...(q.options?.length ? { options: q.options } : {}),
        askedAt: q.askedAt,
        ...(q.browser ? { browser: { available: await browserAvailable(q), deadlineAt: q.browser.deadlineAt } } : {}),
        ...(q.kind === "approval" && q.approval ? { approval: { tool: q.approval.tool, hooks: [...q.approval.hooks] } } : {}),
      });
    }
  return { approvals, questions };
}
