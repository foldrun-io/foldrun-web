"use client";

// The one banner that follows you around the dashboard.
//
// A run parked at an approval gate is waiting on a person, and every minute it
// waits is a flow stopped after money was already spent on the steps before
// the gate. The email notification exists, but an email can be missed; the
// per-workspace runs page says so, but only to someone already looking at it.
// So this renders above every dashboard page, polls quietly, and disappears
// entirely when there is nothing to approve — a banner that is usually absent
// is one that still means something when it shows.
//
// The unit is the GATE — a step waiting on a person — grouped by run. A run
// with two `!` steps in one group shows both, each with what it is asking,
// each decidable here without opening the run. A decision removes its gate
// in the same frame; the refetch confirms it against the step's own status,
// so the gate cannot come back while the worker is still picking the run up.

import { dashboardJson } from "@/components/dashboard-response";
import { sendGateDecision } from "@/components/gate-decision";
import { moneyAt } from "@/components/money";
import { toPublic } from "@/server/public-names";
import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Tag } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";

interface Question {
  id: string;
  workspace: string;
  runId: string;
  flow: string;
  agent: string;
  question: string;
  options?: string[];
  askedAt: string;
  /** FOL-167: a call a hook holds for a person — decided on the run page, where the whole call shows. */
  approval?: { tool: string; hooks: string[] };
}

/** One gate of GET /v1/approvals, in the API's names: `at` is the waiting
 *  agent's index in the run (from 0). */
interface Gate {
  workspace: string;
  runId: string;
  flow: string;
  at: number;
  agent: string;
  question: string;
  asked: boolean;
  /** An approval on a run the reader started: someone else must give it. */
  needsSecondPerson?: boolean;
  startedAt: string;
  waitingSince: string;
  /** FOL-669: the run's budget holds this gate — answered by naming it. */
  budget?: { gate: string; spentUsd: number; ceilingUsd: number; agents: number; creditsPerUsd?: number };
  /** FOL-793: this opening's id — named, so the answer reaches this gate and
   *  never one that opened at the same agent since. */
  gate?: string;
  /** FOL-794: the agent.before hooks that ask before this agent starts, and why. */
  hooks?: { hook: string; reason: string }[];
}

// Every 20 s while the tab is looked at; every 60 s while it is not. A
// dashboard left open in a background tab all day was the single largest
// caller of /v1/approvals, and it was asking on behalf of nobody.
const POLL_MS = 20_000;
const HIDDEN_POLL_MS = 60_000;

/** Fired by whoever decides a gate (the run page's approve, reject and stop),
 *  with `{ runId, step? }` in `detail`. Without a step, every gate of that run
 *  is dropped — a stop ends them all. */
export const DECIDED_EVENT = "foldrun:approval-decided";

export function announceDecision(runId: string, step?: number) {
  window.dispatchEvent(new CustomEvent(DECIDED_EVENT, { detail: { runId, step } }));
}

/** Why a row's answer or decision did not go through. */
export function RowRefusal({ why }: { why?: string }) {
  return why ? <span role="alert" className="basis-full text-xs text-danger">{why}</span> : null;
}

/** The banner's headline: whose move it is. Approvals of the reader's own runs
 *  are someone else's, and a question wants an answer, not an approval. */
export function gatesTitle(gates: Pick<Gate, "asked" | "needsSecondPerson">[], runs: number): string {
  const n = gates.length;
  if (gates.every((g) => g.asked)) return n === 1 ? $t("components.pending-approvals.aRunWaitsForYourAnswer") : $t("components.pending-approvals.questionsWaitForYourAnswer", { n: String(n) });
  if (gates.every((g) => g.needsSecondPerson)) return n === 1 ? $t("components.pending-approvals.yourRunWaitsForSomeoneElse") : $t("components.pending-approvals.yourRunsWaitForSomeoneElse", { n: String(n) });
  if (gates.some((g) => g.asked || g.needsSecondPerson)) return $t("components.pending-approvals.gatesAreWaiting", { n: String(n) });
  return n === 1
    ? $t("components.pending-approvals.aRunIsWaitingForYour")
    : runs === 1
      ? $t("components.pending-approvals.gatesInOneRunAreWaiting", { length: String(n) })
      : $t("components.pending-approvals.gatesInRunsAreWaitingFor", { length: String(n), length1: String(runs) });
}

/** A gate row's controls. A question is answered on the run page, where there
 *  is room to type; the starter of a run is never offered its approval. */
export function GateRowActions({ gate: g, href, busy, onDecide }: {
  gate: Pick<Gate, "asked" | "needsSecondPerson" | "budget">;
  href: string;
  busy: boolean;
  onDecide: (decision: "approve" | "reject") => void;
}) {
  return (
    <>
      {g.needsSecondPerson && <span className="text-xs text-fg-secondary">{$t("components.pending-approvals.someoneElseMustApprove")}</span>}
      {!g.asked && !g.needsSecondPerson && (
        <Button size="xs" variant="primary" disabled={busy} onClick={() => onDecide("approve")}>
          {g.budget ? $t("components.pending-approvals.budgetContinueOnce") : $t("components.pending-approvals.approve2")}
        </Button>
      )}
      {!g.asked && (
        <Button size="xs" variant="danger-outline" disabled={busy} onClick={() => onDecide("reject")}>
          {g.budget ? $t("components.pending-approvals.budgetStop") : $t("components.pending-approvals.reject")}
        </Button>
      )}
      <Link href={href} className="text-xs font-medium text-fg-secondary hover:text-fg hover:underline">
        {g.asked ? $t("components.pending-approvals.answer") : $t("components.pending-approvals.review")}
      </Link>
    </>
  );
}

const key = (g: { runId: string; at: number }) => `${g.runId}#${g.at}`;
const openingKey = (g: Gate) => `${key(g)}#${g.budget?.gate ?? g.gate ?? ""}`;
/** An agent's index in a run: a whole number from 0. */
const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

function waitedFor(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (min < 1) return $t("components.pending-approvals.justNow");
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

export function PendingApprovals() {
  const params = useSearchParams();
  const account = params.get("tenant") ?? "default";
  const [gates, setGates] = useState<Gate[]>([]);
  // Questions agents asked mid-step (tools: [ask]): their sandboxes are live
  // and waiting, which costs more by the minute than a parked gate.
  const [questions, setQuestions] = useState<Question[]>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  // Why an answer did not go through, per question — a refusal must be seen,
  // not swallowed (a viewer's click used to do nothing at all).
  const [answerError, setAnswerError] = useState<Record<string, string>>({});
  // The same per gate, by its opening: a refusal is not shown at the next one.
  const [gateError, setGateError] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/v1/approvals", { headers: { "x-foldrun-organization": account } })
        .then((r) => (r.ok ? dashboardJson(r) : { approvals: [] }))
        .then((raw) => {
          if (!live) return;
          // Today's names whichever server answered: one a release behind
          // (a rolling deploy) still says `step` where this one says `at`.
          const d = toPublic("GET", "/v1/approvals", raw) as { approvals?: Gate[]; questions?: Question[] };
          // A gate this banner cannot name (no index, not a budget gate) is
          // not offered: a decision without its index would reach every gate.
          setGates((d.approvals ?? []).filter((g) => g.budget || isIndex(g.at)));
          setQuestions(d.questions ?? []);
        })
        .catch(() => {});
    load();
    // The interval follows the tab: slow while hidden, and a fetch the
    // moment it is shown again, so a person coming back is not looking at
    // a banner up to a minute stale.
    let timer = setInterval(load, document.visibilityState === "hidden" ? HIDDEN_POLL_MS : POLL_MS);
    const onVisibility = () => {
      clearInterval(timer);
      const hidden = document.visibilityState === "hidden";
      if (!hidden) load();
      timer = setInterval(load, hidden ? HIDDEN_POLL_MS : POLL_MS);
    };
    document.addEventListener("visibilitychange", onVisibility);
    const onDecided = (e: Event) => {
      const { runId, step } = (e as CustomEvent<{ runId?: string; step?: number }>).detail ?? {};
      if (runId) setGates((cur) => cur.filter((g) => g.runId !== runId || (step !== undefined && g.at !== step)));
      load();
    };
    window.addEventListener(DECIDED_EVENT, onDecided);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(DECIDED_EVENT, onDecided);
    };
  }, [account]);

  // Gates of one run sit together, runs in the order their first gate
  // started waiting — the oldest ask is the one costing the most.
  const runs = useMemo(() => {
    const byRun = new Map<string, Gate[]>();
    for (const g of gates) byRun.set(g.runId, [...(byRun.get(g.runId) ?? []), g]);
    return [...byRun.values()];
  }, [gates]);

  const decide = async (g: Gate, decision: "approve" | "reject") => {
    // Never a decision without its gate: a budget gate by its id, any other by its index.
    if (!g.budget && !isIndex(g.at)) return;
    const k = key(g);
    setBusy((b) => new Set(b).add(k));
    // A budget gate is answered by naming it (FOL-669): continue once, or stop.
    // `step` beside `at` while a deploy rolls: a server that reads only `step`
    // must still decide this one gate, never every waiting one.
    const refused = await sendGateDecision(
      `/v1/projects/${g.workspace}/runs/${g.runId}/approve`,
      account,
      g.budget ? { decision, gate: g.budget.gate } : g.gate ? { decision, gate: g.gate, at: g.at } : { decision, at: g.at, step: g.at },
    );
    setGateError(({ [openingKey(g)]: _gone, ...rest }) => (refused ? { ...rest, [openingKey(g)]: refused } : rest));
    if (!refused) announceDecision(g.runId, g.at);
    setBusy((b) => {
      const n = new Set(b);
      n.delete(k);
      return n;
    });
  };

  const answer = async (q: Question, text: string) => {
    const k = `q:${q.id}`;
    if (busy.has(k)) return;
    setBusy((b) => new Set(b).add(k));
    const fail = (msg: string) => setAnswerError((e) => ({ ...e, [q.id]: msg }));
    try {
      const res = await fetch(`/v1/projects/${q.workspace}/runs/${q.runId}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": account },
        body: JSON.stringify({ question: q.id, answer: text }),
      });
      const body = res.ok ? {} : await res.json().catch(() => ({}));
      const conflict = (body.error?.reason ?? body.reason) === "busy";
      if (res.ok || (res.status === 409 && !conflict)) {
        setQuestions((cur) => cur.filter((x) => x.id !== q.id));
        setAnswerError((e) => {
          const n = { ...e };
          delete n[q.id];
          return n;
        });
      } else if (res.status === 403) fail($t("components.pending-approvals.youCannotAnswerItNeedsPermission"));
      else {
        fail((typeof body.error === "string" ? body.error : body.error?.message) ?? $t("components.pending-approvals.couldNotAnswer", { status: String(res.status) }));
      }
    } catch (err) {
      fail($t("components.pending-approvals.couldNotAnswer2", { v0: String(err instanceof Error ? err.message : String(err)) }));
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(k);
        return n;
      });
    }
  };

  if (gates.length === 0 && questions.length === 0) return null;
  const tenantParam = account !== "default" ? `&tenant=${account}` : "";
  const shown = runs.slice(0, 3);
  const hiddenGates = gates.length - shown.reduce((n, r) => n + r.length, 0);

  return (
    <div className="border-b border-warning-line bg-warning-soft px-4 py-3 sm:px-6">
      <div className="mx-auto max-w-5xl text-[13px] text-fg">
        {questions.length > 0 && (
          <div className="mb-2">
            <div className="flex items-center gap-2 font-medium">
              <span className="inline-flex size-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden />
              {questions.length === 1 ? $t("components.pending-approvals.anAgentIsAskingYouSomething") : $t("components.pending-approvals.agentsAreAskingYouSomething", { length: String(questions.length) })}
            </div>
            <ul className="mt-1.5 space-y-1">
              {questions.slice(0, 3).map((q) => (
                <li key={q.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link href={`/dashboard/${q.workspace}/runs/${q.runId}${tenantParam.replace("&", "?")}`} className="w-44 shrink-0 truncate font-medium hover:underline">
                    {q.workspace} · {q.flow}
                  </Link>
                  <Tag mono className="h-5">{q.agent}</Tag>
                  <Tooltip label={q.question}>
                    <span className="min-w-0 flex-1 truncate text-fg-secondary">
                      {q.approval ? $t("components.pending-approvals.callWaitsForApproval", { tool: q.approval.tool }) : q.question}
                    </span>
                  </Tooltip>
                  <span className="text-xs text-fg-muted">{waitedFor(q.askedAt)}</span>
                  {(q.approval ? [] : q.options ?? []).slice(0, 4).map((o) => (
                    <Button key={o} size="xs" disabled={busy.has(`q:${q.id}`)} onClick={() => answer(q, o)}>
                      {o}
                    </Button>
                  ))}
                  <Link href={`/dashboard/${q.workspace}/runs/${q.runId}${tenantParam.replace("&", "?")}`} className="text-xs font-medium text-fg-secondary hover:text-fg hover:underline">
                    {q.approval ? $t("components.pending-approvals.review") : $t("components.pending-approvals.answer")}
                  </Link>
                  <RowRefusal why={answerError[q.id]} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {gates.length > 0 && (
        <div className="flex items-center gap-2 font-medium">
          <span className="inline-flex size-2 shrink-0 animate-pulse rounded-full bg-warning" aria-hidden />
          {gatesTitle(gates, runs.length)}
        </div>
        )}
        <ul className="mt-1.5 space-y-1">
          {shown.map((group) =>
            group.map((g, i) => (
              <li key={key(g)} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {/* The run is named once; its other gates hang under it. */}
                <Link
                  href={`/dashboard/${g.workspace}/runs/${g.runId}${tenantParam.replace("&", "?")}`}
                  className={`w-44 shrink-0 truncate font-medium hover:underline ${i > 0 ? "invisible" : ""}`}
                  aria-hidden={i > 0}
                >
                  {g.workspace} · {g.flow}
                </Link>
                <Tag mono className="h-5">{g.agent}</Tag>
                {g.budget ? (
                  <span className="min-w-0 flex-1 truncate text-fg-secondary">
                    {$t("components.pending-approvals.budgetSpent", { spent: moneyAt(g.budget.spentUsd, g.budget.creditsPerUsd), budget: moneyAt(g.budget.ceilingUsd, g.budget.creditsPerUsd), steps: g.budget.agents })}
                  </span>
                ) : (
                  <Tooltip label={g.question}>
                    <span className="min-w-0 flex-1 truncate text-fg-secondary">
                      {g.hooks ? $t("components.pending-approvals.hookHoldsStart", { why: g.question }) : g.asked ? g.question : $t("components.pending-approvals.approve", { question: String(g.question) })}
                    </span>
                  </Tooltip>
                )}
                <span className="text-xs text-fg-muted">{waitedFor(g.waitingSince)}</span>
                <GateRowActions
                  gate={g}
                  href={`/dashboard/${g.workspace}/runs/${g.runId}${tenantParam.replace("&", "?")}`}
                  busy={busy.has(key(g))}
                  onDecide={(decision) => void decide(g, decision)}
                />
                <RowRefusal why={gateError[openingKey(g)]} />
              </li>
            )),
          )}
        </ul>
        {hiddenGates > 0 && (
          <Link href={`/dashboard/runs?status=awaiting-approval${tenantParam}`} className="mt-1 inline-block text-xs text-fg-secondary hover:underline">
            {$t("components.pending-approvals.andMoreSeeAll", { hiddenGates: String(hiddenGates) })}
          </Link>
        )}
      </div>
    </div>
  );
}
