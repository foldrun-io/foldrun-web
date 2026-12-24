// A flow and its runs, as data — no React, no DOM, so every rule here is
// testable with node --test and the builder only draws what this returns:
// the badges and gates a card shows, what a move to another place would be
// and whether the grammar allows it, undo, and which run record each agent
// line is. The spine itself is flow-spine-model.ts.
//
// What each gesture WRITES is core's (src/flow-patterns.ts), shared with the
// CLI, and runs on the server.

import { $t } from "@/i18n";
import { REMOVED_SETTINGS } from "@/lib/frontmatter-fields";
import type { FlowWarning } from "@/lib/flow-lint";
import type { FlowInfo, FlowStep } from "@/lib/store";
import { joinGroup, splitToRail, type Groups } from "@/lib/arrange.ts";
import { limitsChip } from "./step-limits-model.ts";

// ---------- inputs ----------

/** What the canvas needs of an agent file — a slice of core's AgentInfo. */
export interface AgentTeam {
  name: string;
  description: string;
  model: string;
  /** Its own `model:` as written; absent when it inherits. The agent sheet edits this. */
  declaredModel?: string;
  effort: string | null;
  tools: string[];
  consults: string[];
  subagents: string[];
  skills?: string[] | null;
  /** Its step hooks that may hold a tool call for a person (`can: [ask]`,
   *  core `askingStepHooks`); `bash`: its `tool:` matches a `run:` step's
   *  command. Unset or empty: none. */
  askingHooks?: { name: string; bash: boolean; on?: string }[];
}

export interface CanvasWarning {
  step: number | null;
  message: string;
  level?: "error" | "warn";
}

export interface Chip {
  label: string;
  tone: "default" | "warning" | "info" | "success" | "error";
  title?: string;
}

/** A person (or a wait) stands before the agent runs: approval, a question,
 *  a pause, a hook that may hold a call. Drawn as one strip on the card's
 *  top edge, where the run reaches it. */
export interface Gate {
  kind: "approve" | "ask" | "wait" | "hook";
  label: string;
  title?: string;
}

/** "3 · writer" — the place a person reads: the line's number in the flow
 *  (its group), and a letter only when the same agent appears twice in one
 *  group ("3a · writer", "3b · writer", in file order). Display only: edits
 *  address the line by its index. */
export function placeLabel(steps: Pick<FlowStep, "agent" | "subflow" | "group">[], index: number): string {
  const s = steps[index];
  if (!s) return "";
  const order = [...new Set(steps.map((x) => x.group))].sort((a, b) => a - b);
  const n = order.indexOf(s.group) + 1;
  const name = s.subflow ? `flow:${s.subflow}` : s.agent;
  const twins = steps.map((x, i) => ({ x, i })).filter(({ x }) => x.group === s.group && (x.subflow ? `flow:${x.subflow}` : x.agent) === name);
  const letter = twins.length > 1 ? String.fromCharCode(97 + twins.findIndex(({ i }) => i === index)) : "";
  return `${n}${letter} · ${name}`;
}

// ---------- chips ----------

/** Seconds as the flow file would write them. */
export function humanWait(secs: number): string {
  if (secs % 86400 === 0) return `${secs / 86400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

const clip = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A model id as a person reads it: no provider prefix. */
export const shortModel = (m: string) => m.replace(/^[a-z0-9-]+\//i, "");

/** The badges a card shows: the rules this flow line sets, one each.
 *  Routing (case/else), the loop and the rescue are connections; the gates
 *  (approve, ask, wait) are the card's gate strip (stepGates). */
export function stepChips(s: FlowStep): Chip[] {
  const out: Chip[] = [];
  // run: (FOL-667) — the command, first: it is what this line does in place of a model.
  if (s.run) out.push({ label: `run: ${clip(s.run, 22)}`, tone: "info", title: s.run });
  if (s.optional) out.push({ label: $t("components.flow-canvas-model.badgeOptional"), tone: "default" });
  if (s.when) out.push({ label: `when: ${clip(s.when, 18)}`, tone: "info", title: s.when });
  if (s.each) {
    const what = s.each === "rows" ? `rows${s.eachPath ? ` of ${clip(s.eachPath, 16)}` : ""}` : s.each;
    out.push({ label: $t("components.flow-canvas-model.badgeFanOut", { what: `${what}${s.max != null ? ` ×${s.max}` : ""}` }), tone: "info", title: s.eachPath });
  }
  if (s.verify) {
    // A kind written in the file is shown as written; a shell command has no prefix, so it is named.
    const kind = s.verify.match(/^(judge|contains|not-contains|matches|file):/)?.[1];
    out.push({ label: kind ? $t("components.flow-canvas-model.badgeCheck", { kind }) : $t("components.flow-canvas-model.badgeCheckCommand"), tone: "success", title: s.verify });
  }
  if (s.retry && !s.subflow) {
    const settings = s.run ? "" : [s.retryModels?.map(shortModel).join(" → "), s.retryEffort].filter(Boolean).join(" · ");
    const count = $t("components.flow-canvas-model.retry", { retry: String(s.retry) });
    out.push({ label: settings ? `${count} · ${clip(settings, 30)}` : count, tone: "default", title: settings ? [s.retryModels?.join(" → "), s.retryEffort].filter(Boolean).join(" · ") : undefined });
  }
  if (s.delegate?.length) out.push({ label: `delegate → ${clip(s.delegate.join(", "), 18)}`, tone: "info", title: s.delegate.join(", ") });
  if (s.output === "json") out.push({ label: "output: json", tone: "default" });
  if (s.timeout != null) out.push({ label: `timeout ${humanWait(s.timeout)}`, tone: "default" });
  if (s.maxTurns != null) out.push({ label: `max_turns ${s.maxTurns}`, tone: "default" });
  const limits = limitsChip(s.limits);
  if (limits) out.push({ label: limits, tone: "default", title: Object.entries(s.limits ?? {}).map(([k, n]) => `${k}: ${n}`).join(", ") });
  return out;
}

/** What stands before the agent runs: approval, a question, a wait, a hook
 *  of its agent that may hold a call for a person. */
export function stepGates(s: FlowStep, agent: AgentTeam | null): Gate[] {
  const out: Gate[] = [];
  if (s.approve) out.push({ kind: "approve", label: $t("components.flow-canvas-model.needsApproval") });
  if (s.ask) out.push({ kind: "ask", label: $t("components.flow-canvas-model.gateAsk", { question: clip(s.ask, 26) }), title: s.ask });
  if (s.waitFor === "event") out.push({ kind: "wait", label: $t("components.flow-canvas-model.gateWaitEvent") });
  else if (s.waitSecs != null) out.push({ kind: "wait", label: $t("components.flow-canvas-model.gateWait", { wait: humanWait(s.waitSecs) }) });
  for (const c of askingHookChips(agent, s.run !== undefined)) out.push({ kind: "hook", label: c.label, title: c.title });
  return out;
}

/** A step whose agent runs a hook that may hold a call for a person
 *  (FOL-792): the run can wait mid-step, its sandbox held, until someone
 *  approves. Shown on the step, beside the gates the flow file sets. */
export function askingHookChips(agent: AgentTeam | null, command = false): Chip[] {
  // A run: step's one call is its command, as Bash: only hooks that match Bash can hold it.
  const asking = agent?.askingHooks ?? [];
  const hooks = asking.filter((h) => h.on !== "agent.before" && (!command || h.bash)).map((h) => h.name);
  // FOL-794: a hook on the agent's start holds a command's start too, and the run waits with nothing rented.
  const starts = asking.filter((h) => h.on === "agent.before").map((h) => h.name);
  const held: Chip[] = starts.length ? [{ label: $t("components.flow-canvas-model.hookMayHoldStart"), tone: "warning", title: $t("components.flow-canvas-model.hookMayHoldStartTitle", { hooks: starts.join(", ") }) }] : [];
  if (!hooks.length) return held;
  return [...held, { label: $t("components.flow-canvas-model.hookMayAsk"), tone: "warning", title: $t("components.flow-canvas-model.hookMayAskTitle", { hooks: hooks.join(", ") }) }];
}

// ---------- validation ----------

/** The parser's legacy metadata is used for server-side checks only. */
export function canvasSteps(steps: FlowStep[]): FlowStep[] {
  return steps.map(({ [REMOVED_SETTINGS]: _removed, ...step }) => step);
}

export function removedSettingWarnings(flow: Pick<FlowInfo, "steps">): FlowWarning[] {
  return flow.steps.flatMap((step, index) => {
    const removed = step[REMOVED_SETTINGS];
    if (!removed) return [];
    const fields = (["model", "effort"] as const).filter((field) => removed[field] !== undefined);
    if (!fields.length) return [];
    const target = step.subflow ? `flow:${step.subflow}` : step.agent;
    return [{
      step: index,
      line: step.line,
      level: "warn",
      message: $t("components.flow-canvas-model.removedLineSettings", { target, fields: fields.join(", ") }),
      detail: $t("components.flow-canvas-model.moveLineSettings"),
    }];
  });
}

/** What `foldrun check` and the runner say about an agent's team: a
 *  sub-agent that is not in the workspace, is the agent itself, or has no
 *  description (the model picks a sub-agent BY its description, so the
 *  runner refuses one without); a consult that names nobody. */
export function teamProblems(agent: AgentTeam, agents: Record<string, AgentTeam>): { name: string; kind: "sub" | "consult"; message: string }[] {
  const out: { name: string; kind: "sub" | "consult"; message: string }[] = [];
  for (const sub of agent.subagents) {
    const a = agents[sub];
    if (!a) out.push({ name: sub, kind: "sub", message: $t("components.flow-canvas-model.subagentsIsNotAnAgentIn", { sub: String(sub) }) });
    else if (sub === agent.name) out.push({ name: sub, kind: "sub", message: $t("components.flow-canvas-model.subagentsIsThisAgentItself", { sub: String(sub) }) });
    else if (!String(a.description ?? "").trim()) out.push({ name: sub, kind: "sub", message: $t("components.flow-canvas-model.subagentsHasNoDescriptionTheModel", { sub: String(sub) }) });
  }
  for (const c of agent.consults) {
    if (!agents[c]) out.push({ name: c, kind: "consult", message: $t("components.flow-canvas-model.agentsIsNotAnAgentIn", { c: String(c) }) });
  }
  return out;
}

// ---------- moving ----------

export type DropTarget = { kind: "column"; column: number } | { kind: "gap"; rail: number };

export function groupsOf(steps: FlowStep[]): Groups {
  const map = new Map<number, number[]>();
  steps.forEach((s, i) => map.set(s.group, [...(map.get(s.group) ?? []), i]));
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

/** Options that read the previous group's result, so cannot run first. */
export function needsPrevious(s: FlowStep): string | null {
  if (s.case) return $t("components.flow-canvas-model.caseRoutesOnTheAgentBefore");
  if (s.else) return $t("components.flow-canvas-model.elseIsTheRouteWhenNo");
  if (s.when && !/^rows of /.test(s.when)) return $t("components.flow-canvas-model.whenReadsTheAgentBeforeIt");
  if (s.loop != null) return $t("components.flow-canvas-model.loopWindsBackToTheAgent");
  if (s.each === "lines" || s.each === "items") return $t("components.flow-canvas-model.eachFansOutOverTheAgent", { each: String(s.each) });
  return null;
}

export type MovePlan = { groups: Groups } | { refused: string } | { noop: true };

/** Moving step `index` to `target`: the new arrangement, or why not. */
export function planMove(steps: FlowStep[], index: number, target: DropTarget): MovePlan {
  const groups = groupsOf(steps);
  if (target.kind === "column" && !groups[target.column]) return { refused: $t("components.flow-canvas-model.noSuchColumn") };
  const next =
    target.kind === "column" ? joinGroup(groups, index, groups[target.column][0]) : splitToRail(groups, index, target.rail);
  if (JSON.stringify(next) === JSON.stringify(groups)) return { noop: true };
  // Only refuse what this move makes newly wrong.
  const before = new Set(groups[0] ?? []);
  for (const i of next[0] ?? []) {
    if (before.has(i)) continue;
    const why = needsPrevious(steps[i]);
    if (why) return { refused: $t("components.flow-canvas-model.cannotRunFirst", { v0: String(steps[i].subflow ?? steps[i].agent), why: String(why) }) };
  }
  return { groups: next };
}

// ---------- undo ----------

/**
 * Undo and redo for canvas edits, as whole flow texts. Pure: every call
 * returns a new history. `record` is called with the text before an edit
 * and the text the server wrote; `undo`/`redo` say which text to write
 * back, and are refused when the file is no longer what we last wrote —
 * someone (another tab, the editor, a deploy) changed it, and stepping back
 * over their edit would silently discard it.
 */
export interface History {
  past: string[];
  future: string[];
  /** The text the server holds after our last write, or null before one. */
  wrote: string | null;
}
export const HISTORY_LIMIT = 50;
export const emptyHistory = (): History => ({ past: [], future: [], wrote: null });

export function recordEdit(h: History, before: string, after: string): History {
  if (before === after) return h;
  // `before` is not what we last wrote: someone changed the file between
  // our writes. Undo may go back to their text, never past it.
  const kept = h.wrote !== null && before !== h.wrote ? [] : h.past;
  const past = [...kept, before].slice(-HISTORY_LIMIT);
  return { past, future: [], wrote: after };
}

export type HistoryStep = { write: string; next: History } | { refused: string; next: History };

export function planUndo(h: History, current: string): HistoryStep {
  if (!h.past.length) return { refused: $t("components.flow-canvas-model.nothingToUndo"), next: h };
  if (h.wrote !== null && current !== h.wrote) {
    return { refused: $t("components.flow-canvas-model.theFlowChangedOutsideTheCanvas"), next: emptyHistory() };
  }
  const write = h.past[h.past.length - 1];
  return { write, next: { past: h.past.slice(0, -1), future: [...h.future, current].slice(-HISTORY_LIMIT), wrote: write } };
}

export function planRedo(h: History, current: string): HistoryStep {
  if (!h.future.length) return { refused: $t("components.flow-canvas-model.nothingToRedo"), next: h };
  if (h.wrote !== null && current !== h.wrote) {
    return { refused: $t("components.flow-canvas-model.theFlowChangedOutsideTheCanvas2"), next: emptyHistory() };
  }
  const write = h.future[h.future.length - 1];
  return { write, next: { past: [...h.past, current].slice(-HISTORY_LIMIT), future: h.future.slice(0, -1), wrote: write } };
}

// ---------- runs on the canvas ----------

/** What the overlay needs of a run's step — a slice of core's StepRecord,
 *  small enough to hand from the server page and to keep from a stream. */
export interface RunStepLite {
  agent: string;
  group: number;
  status: string; // StepRecord status, plus "expanded" for a fan-out template
  costUsd: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  item?: string;
  carriedFrom?: string;
  skipReason?: string;
  approvedAt?: string;
}

export interface RunLite {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  stopRequested?: boolean;
  test?: boolean;
  steps: RunStepLite[];
}

type StepRecordish = RunStepLite & { events?: { t: string }[] };

/** A run record (or a stream frame) cut down to what the overlay draws.
 *  A step with no start/finish stamp (older records) falls back to its
 *  first and last event. */
export function liteRun(r: {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  stopRequested?: boolean;
  test?: boolean;
  steps: StepRecordish[];
}): RunLite {
  return {
    id: r.id,
    status: r.status,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    ...(r.stopRequested ? { stopRequested: true } : {}),
    ...(r.test ? { test: true } : {}),
    steps: r.steps.map((s) => {
      const ev = s.events ?? [];
      const ran = s.status !== "pending" && s.status !== "skipped" && s.status !== "awaiting-approval";
      return {
        agent: s.agent,
        group: s.group,
        status: s.status,
        costUsd: s.costUsd ?? null,
        startedAt: s.startedAt ?? (ran && ev.length ? ev[0].t : null),
        finishedAt: s.finishedAt ?? (ran && s.status !== "running" && ev.length ? ev[ev.length - 1].t : null),
        ...(s.item ? { item: s.item } : {}),
        ...(s.carriedFrom ? { carriedFrom: s.carriedFrom } : {}),
        ...(s.skipReason ? { skipReason: s.skipReason } : {}),
        ...(s.approvedAt ? { approvedAt: s.approvedAt } : {}),
      };
    }),
  };
}

export type StepRunStatus = "pending" | "running" | "completed" | "failed" | "skipped" | "awaiting-approval";

export interface StepRunView {
  status: StepRunStatus;
  /** Every record the node stands for: its own, its fan-out instances,
   *  a rescuer's and delegate picks'. Null when none has a cost yet. */
  costUsd: number | null;
  /** Earliest start and latest finish over those records; finishedAt is
   *  null while any of them still runs. */
  startedAt: string | null;
  finishedAt: string | null;
  /** 1-based index of the node's own record in run.steps — what
   *  POST runs/<id>/rerun { step } takes. */
  runStep: number;
  /** Fan-out instances, when the step expanded. */
  instances?: { total: number; done: number; failed: number };
  /** Other agents that ran under this node: an on-fail rescuer, delegate
   *  picks — or, for a [[flow:x]] step, the nested flow's agents. */
  extras: string[];
  carried: boolean;
  skipReason?: string;
}

const DONE = new Set(["completed", "failed", "skipped"]);

function aggregateStatus(own: StepRecordish, instances: StepRecordish[], extras: StepRecordish[]): StepRunStatus {
  const all = [...(instances.length ? instances : [own]), ...extras];
  if (all.some((s) => s.status === "running")) return "running";
  if (all.some((s) => s.status === "awaiting-approval")) return "awaiting-approval";
  if (!instances.length) {
    // A rescued step reads completed on its own record; trust it.
    const st = own.status as StepRunStatus;
    // A template that fanned out over nothing has no work to show.
    if ((own.status as string) === "expanded") return "skipped";
    if (st === "failed" && extras.some((s) => s.status === "pending")) return "running";
    return (["pending", "running", "completed", "failed", "skipped", "awaiting-approval"] as const).includes(st) ? st : "pending";
  }
  if (instances.some((s) => s.status === "failed")) return "failed";
  if (instances.every((s) => DONE.has(s.status))) return instances.some((s) => s.status === "completed") ? "completed" : "skipped";
  // Some instances done, the rest pending: the fan-out is under way.
  return instances.some((s) => DONE.has(s.status)) ? "running" : "pending";
}

/**
 * Which run record each flow step is — the overlay's one rule.
 *
 * A run's steps are not the flow's steps one for one: a fan-out template
 * becomes "expanded" with one instance per item behind it, an on-fail
 * rescuer and delegate picks are spliced in, a [[flow:x]] step is replaced
 * by the nested flow's steps, and groups are renumbered 1..n. So:
 *
 *   1. Records are ranked by their group (the run's own column order).
 *      Fan-out instances (`item` set) belong to the template of the same
 *      agent in the same group nearest before them in the record, and are
 *      matched with it, never alone.
 *   2. Flow steps are walked in column order (the canvas's order). Each
 *      agent step takes the first unused record with its agent, in a rank
 *      after every rank the previous columns took. Parallel steps of one
 *      column share that lower bound, so two of the same agent pair off
 *      in file order.
 *   3. A record left unmatched in a rank some step took is that step's
 *      extra (a rescuer or a delegate pick) — the nearest matched record
 *      before it in run order. One left in a rank nobody took belongs to
 *      the [[flow:x]] step whose columns surround it.
 *
 * A flow edited since the run simply matches less: a step with no record
 * is null, drawn without a status, and "Run from here" is off for it.
 */
export function runStepsToNodes(flowSteps: FlowStep[], runSteps: StepRecordish[]): (StepRunView | null)[] {
  const ranks = [...new Set(runSteps.map((s) => s.group))].sort((a, b) => a - b);
  const rankOf = (s: StepRecordish) => ranks.indexOf(s.group);
  const templates = runSteps.map((s, i) => ({ s, i })).filter((x) => !x.s.item);
  const used = new Set<number>();
  const own = new Map<number, number>(); // flow step → run index
  const columns = groupsOf(flowSteps);
  const matched = columns.map(() => ({ min: -1, hi: -1 }));
  const claim = (c: number, fi: number, hit: { s: StepRecordish; i: number }) => {
    used.add(hit.i);
    own.set(fi, hit.i);
    const m = matched[c];
    m.hi = Math.max(m.hi, rankOf(hit.s));
    m.min = m.min < 0 ? rankOf(hit.s) : Math.min(m.min, rankOf(hit.s));
  };
  // Front to back through the first [[flow:x]] column. The runner splices a
  // nested flow's steps in under their own names, and the canvas does not
  // know how many there are, so the columns after it match back to front:
  // the parent's last steps are the run's last records, and an agent the
  // nested flow also runs is left to the nested flow.
  const firstSub = columns.findIndex((col) => col.some((fi) => flowSteps[fi].subflow));
  const split = firstSub < 0 ? columns.length - 1 : firstSub;
  let floor = 0;
  for (let c = 0; c <= split; c++) {
    for (const fi of columns[c]) {
      if (flowSteps[fi].subflow) continue;
      const hit = templates.find((t) => !used.has(t.i) && t.s.agent === flowSteps[fi].agent && rankOf(t.s) >= floor);
      if (hit) claim(c, fi, hit);
    }
    if (matched[c].hi >= 0) floor = matched[c].hi + 1;
  }
  let ceiling = Infinity;
  for (let c = columns.length - 1; c > split; c--) {
    for (const fi of columns[c]) {
      const f = flowSteps[fi];
      if (f.subflow) continue;
      const hit = [...templates]
        .reverse()
        .find((t) => !used.has(t.i) && t.s.agent === f.agent && rankOf(t.s) >= floor && rankOf(t.s) <= ceiling);
      if (hit) claim(c, fi, hit);
    }
    if (matched[c].min >= 0) ceiling = matched[c].min - 1;
  }
  const colRank: { lo: number; min: number; hi: number }[] = [];
  let lo = 0;
  matched.forEach((m, c) => {
    colRank[c] = { lo, ...m };
    if (m.hi >= 0) lo = m.hi + 1;
  });

  const extras = new Map<number, number[]>(); // flow step → extra run indices
  const ownerOfRun = new Map<number, number>();
  for (const [fi, ri] of own) ownerOfRun.set(ri, fi);
  const takenRanks = new Set([...own.values()].map((ri) => rankOf(runSteps[ri])));
  for (const t of templates) {
    if (used.has(t.i)) continue;
    const r = rankOf(t.s);
    let owner: number | undefined;
    if (takenRanks.has(r)) {
      for (let j = t.i - 1; j >= 0 && owner === undefined; j--) {
        if (rankOf(runSteps[j]) === r && ownerOfRun.has(j)) owner = ownerOfRun.get(j);
      }
      if (owner === undefined) owner = [...own].find(([, ri]) => rankOf(runSteps[ri]) === r)?.[0];
    } else {
      // A nested flow's step: the [[flow:x]] whose column starts at or
      // before this rank, with no later column's match at or before it.
      columns.forEach((col, c) => {
        if (owner !== undefined) return;
        const sub = col.find((fi) => flowSteps[fi].subflow);
        if (sub === undefined || r < colRank[c].lo) return;
        const later = colRank.slice(c + 1).find((x) => x.min >= 0);
        if (!later || r < later.min) owner = sub;
      });
    }
    if (owner === undefined) continue;
    extras.set(owner, [...(extras.get(owner) ?? []), t.i]);
  }

  // Which template each fan-out instance belongs to. The runner splices a
  // template's instances in right after it, so two `each:` steps of one
  // agent in one group read: template, its items, template, its items.
  // Agent and group alone would give each of them both sets. An instance
  // with no template before it takes the next one (older records).
  const templateOf = new Map<number, number>(); // instance index → template index
  runSteps.forEach((s, j) => {
    if (!s.item) return;
    const same = (k: number) => !runSteps[k].item && runSteps[k].agent === s.agent && runSteps[k].group === s.group;
    let t = -1;
    for (let k = j - 1; k >= 0 && t < 0; k--) if (same(k)) t = k;
    for (let k = j + 1; k < runSteps.length && t < 0; k++) if (same(k)) t = k;
    if (t >= 0) templateOf.set(j, t);
  });

  return flowSteps.map((_, fi) => {
    const ri = own.get(fi);
    const extraIdx = extras.get(fi) ?? [];
    if (ri === undefined && !extraIdx.length) return null;
    const head = ri !== undefined ? runSteps[ri] : runSteps[extraIdx[0]];
    const headIdx = ri !== undefined ? ri : extraIdx[0];
    const rest = ri !== undefined ? extraIdx : extraIdx.slice(1);
    const instancesOf = (t: number) => runSteps.filter((_, j) => templateOf.get(j) === t);
    const instances = instancesOf(headIdx);
    const extraRecs = rest.map((k) => runSteps[k]);
    const extraInstances = rest.flatMap(instancesOf);
    const all = [head, ...instances, ...extraRecs, ...extraInstances];
    const costs = all.map((s) => s.costUsd).filter((c): c is number => typeof c === "number");
    const starts = all.map((s) => s.startedAt).filter((t): t is string => !!t).sort();
    const ends = all.map((s) => s.finishedAt).filter((t): t is string => !!t).sort();
    // For a subflow node every record is equal: aggregate over all of them.
    const status = ri === undefined
      ? aggregateStatus({ ...head, status: "pending" }, [head, ...extraRecs], extraInstances)
      : aggregateStatus(head, instances, [...extraRecs, ...extraInstances]);
    const live = status === "running" || all.some((s) => s.status === "running");
    return {
      status,
      costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
      startedAt: starts[0] ?? null,
      finishedAt: live ? null : (ends[ends.length - 1] ?? null),
      runStep: headIdx + 1,
      ...(instances.length
        ? {
            instances: {
              total: instances.length,
              done: instances.filter((s) => s.status === "completed").length,
              failed: instances.filter((s) => s.status === "failed").length,
            },
          }
        : {}),
      extras: [...new Set(extraRecs.map((s) => s.agent))],
      carried: !!head.carriedFrom,
      ...(head.skipReason ? { skipReason: head.skipReason } : {}),
    };
  });
}

/** The run the canvas shows by default: the newest live one, else none
 *  (idle nodes then wear the newest finished run's chips). Newest first in. */
export function pickRuns<T extends { status: string }>(runs: T[]): { live: T | null; last: T | null } {
  const isLive = (s: string) => s === "queued" || s === "running" || s === "awaiting-approval";
  return { live: runs.find((r) => isLive(r.status)) ?? null, last: runs.find((r) => !isLive(r.status)) ?? null };
}
