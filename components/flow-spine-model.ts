// The flow as a spine: the trigger, then the flow's groups top to bottom,
// one numbered place each — a single agent, agents that run together
// (parallel, one bracket), or the branches of a route (labelled exits) — a
// loop drawn as a return rail over the groups it repeats, a rescue as a
// dashed branch under the card it takes over from.
//
// Pure, derived from the parsed flow on every render, so the page, the
// pickers and node --test agree. Nothing about the drawing is saved: every
// change is a write of the markdown (core's flow-patterns edits), then the
// spine is read again from the file.

import { $t, localized } from "@/i18n";
import { whenRowsPath } from "@/lib/flow-option-values";
import type { FlowStep } from "@/lib/store";
import {
  groupsOf,
  needsPrevious,
  placeLabel,
  planMove,
  stepChips,
  stepGates,
  teamProblems,
  type AgentTeam,
  type CanvasWarning,
  type Chip,
  type DropTarget,
  type Gate,
  type MovePlan,
} from "./flow-canvas-model.ts";

export interface SpineCard {
  index: number;
  /** "2 · writer" — what the card, the inspector and every menu call it. */
  label: string;
  /** The agent (or `flow:x`) without the number. */
  name: string;
  step: FlowStep;
  agent: AgentTeam | null;
  missing: boolean;
  chips: Chip[];
  gates: Gate[];
  problems: { message: string; level: "error" | "warn" }[];
  /** This card is one exit of a route: the outcome it takes. */
  route: { kind: "case"; value: string } | { kind: "else" } | null;
  rescuer: { name: string; missing: boolean } | null;
}

export type GroupKind = "single" | "parallel" | "route";

export interface SpineGroup {
  /** 1-based, as a person reads it. */
  n: number;
  /** The group number as written in the file. */
  group: number;
  kind: GroupKind;
  cards: SpineCard[];
  /** "2 · writer" or "2 · writer, editor": the place as a whole. */
  label: string;
  /** A card here repeats: it returns to the group before it. */
  loop: { index: number; times: number; until: string | null; from: number; to: number } | null;
  /** Why nothing may move into or out of this group without changing a
   *  route or a loop: it is a route, the agent a route decides on, a
   *  repeating group or the group a loop returns to. */
  locked: string | null;
}

export interface SpineInput {
  steps: FlowStep[];
  agents: Record<string, AgentTeam>;
  flows: string[];
  warnings?: CanvasWarning[];
}

const nameOf = (s: Pick<FlowStep, "agent" | "subflow">) => (s.subflow ? `flow:${s.subflow}` : s.agent);

export function buildSpine(input: SpineInput): SpineGroup[] {
  const { steps, agents } = input;
  const flowSet = new Set(input.flows);
  const groups = groupsOf(steps);
  const out: SpineGroup[] = groups.map((idx, k) => {
    const cards: SpineCard[] = idx.map((i) => {
      const s = steps[i];
      const agent = s.subflow ? null : (agents[s.agent] ?? null);
      const missing = s.subflow ? !flowSet.has(s.subflow) : !agent;
      const problems: SpineCard["problems"] = [];
      if (s.subflow && missing) problems.push({ message: $t("components.flow-canvas-model.flowIsNotAFlowIn", { subflow: String(s.subflow) }), level: "error" });
      if (!s.subflow && missing) problems.push({ message: $t("components.flow-spine-model.agentMissing", { agent: s.agent }), level: "error" });
      for (const w of input.warnings ?? []) {
        if (w.step === i && !problems.some((p) => p.message === w.message)) problems.push({ message: w.message, level: w.level === "error" || /is not an agent|as a sentence/.test(w.message) ? "error" : "warn" });
      }
      for (const p of s.problems ?? []) if (!problems.some((q) => q.message.includes(p))) problems.push({ message: p, level: "error" });
      for (const t of agent ? teamProblems(agent, agents) : []) problems.push({ message: t.message, level: "error" });
      return {
        index: i,
        label: placeLabel(steps, i),
        name: nameOf(s),
        step: s,
        agent,
        missing,
        chips: stepChips(s),
        gates: stepGates(s, agent),
        problems: [...problems.filter((p) => p.level === "error"), ...problems.filter((p) => p.level !== "error")],
        route: s.case !== undefined && s.case !== "" ? { kind: "case", value: s.case } : s.else ? { kind: "else" } : null,
        rescuer: s.onFail ? { name: s.onFail, missing: !agents[s.onFail] } : null,
      };
    });
    const looping = cards.find((c) => c.step.loop != null);
    return {
      n: k + 1,
      group: steps[idx[0]].group,
      kind: cards.some((c) => c.route) ? "route" : cards.length > 1 ? "parallel" : "single",
      cards,
      label: `${k + 1} · ${[...new Set(cards.map((c) => c.name))].join(", ")}`,
      loop: looping ? { index: looping.index, times: looping.step.loop!, until: looping.step.until ?? null, from: Math.max(1, k), to: k + 1 } : null,
      locked: null,
    };
  });
  // Routes and loops hold the groups they connect in place.
  out.forEach((g, k) => {
    if (g.kind === "route") {
      g.locked ??= $t("components.flow-spine-model.lockedRoute", { label: g.label });
      if (out[k - 1]) out[k - 1].locked ??= $t("components.flow-spine-model.lockedDecider", { label: out[k - 1].label });
    }
    if (g.loop) {
      g.locked ??= $t("components.flow-spine-model.lockedLoop", { label: g.label });
      if (out[k - 1]) out[k - 1].locked ??= $t("components.flow-spine-model.lockedLoopTarget", { label: out[k - 1].label });
    }
  });
  return out;
}

/** Where a `+` between groups puts an agent: rail 0 is before the first
 *  group, rail n after the n-th. Its accessible name. */
export function gapLabel(spine: SpineGroup[], rail: number): string {
  if (!spine.length) return $t("components.flow-spine-model.insertFirst");
  if (rail <= 0) return $t("components.flow-spine-model.insertBefore", { label: spine[0].label });
  return $t("components.flow-spine-model.insertAfter", { label: spine[Math.min(rail, spine.length) - 1].label });
}

/** A place picked by the gap `+`, said under a sheet's title: "After 2 · writer". */
export function placeWords(spine: SpineGroup[], t: DropTarget): string {
  if (t.kind === "column") return $t("components.flow-spine-model.alongside", { label: spine[t.column]?.label ?? "" });
  if (!spine.length) return $t("components.flow-spine-model.first");
  if (t.rail <= 0) return $t("components.flow-spine-model.before", { label: spine[0].label });
  return $t("components.flow-spine-model.after", { label: spine[Math.min(t.rail, spine.length) - 1].label });
}

/** Field labels, diagram descriptions and validation messages for the pattern editor. */
export const patternSheetWords = localized(() => ({
  addRow: $t("workspace.flows-patterns.addRow"),
  agent: $t("workspace.flows-spine.agent"),
  agentN: (values: { n: number }) => $t("workspace.flows-spine.agentN", values),
  approvalAsk: $t("workspace.flows-patterns.approvalAsk"),
  approvalEvent: $t("workspace.flows-patterns.approvalEvent"),
  askCommand: $t("workspace.flows-patterns.askCommand"),
  askEvent: $t("workspace.flows-patterns.askEvent"),
  branchApproval: (values: { target: string }) => $t("workspace.flows-patterns.branchApproval", values),
  askPreview: (values: { target: string }) => $t("workspace.flows-patterns.askPreview", values),
  candidate: (values: { n: number }) => $t("workspace.flows-patterns.candidate", values),
  cap: (values: { n: number }) => $t("workspace.flows-patterns.cap", values),
  casePreview: (values: { value: string; target: string }) => $t("workspace.flows-patterns.casePreview", values),
  changed: (values: { target: string }) => $t("workspace.flows-patterns.changed", values),
  chooseSource: $t("workspace.flows-patterns.chooseSource"),
  chosenWorkers: $t("workspace.flows-patterns.chosenWorkers"),
  combine: $t("workspace.flows-patterns.combine"),
  commandPreview: (values: { target: string }) => $t("workspace.flows-patterns.commandPreview", values),
  confirmGap: $t("workspace.flows-patterns.confirmGap"),
  coordinator: $t("workspace.flows-patterns.coordinator"),
  criterion: $t("workspace.flows-patterns.criterion"),
  critic: $t("workspace.flows-patterns.critic"),
  deliverable: $t("workspace.flows-patterns.deliverable"),
  diagram: $t("workspace.flows-patterns.diagram"),
  duration: $t("workspace.flows-patterns.duration"),
  eachOver: $t("workspace.flows-spine.eachOver"),
  eachPath: $t("workspace.flows-spine.eachPath"),
  eachPreview: (values: { target: string; source: string }) => $t("workspace.flows-patterns.eachPreview", values),
  event: $t("workspace.flows-patterns.event"),
  eventPreview: $t("workspace.flows-patterns.eventPreview"),
  exitAgent: (values: { n: number }) => $t("workspace.flows-spine.exitAgent", values),
  exitElse: $t("workspace.flows-spine.exitElse"),
  exitOutcome: (values: { n: number }) => $t("workspace.flows-spine.exitOutcome", values),
  extra: $t("workspace.flows-patterns.extra"),
  fallbackPreview: (values: { from: string; to: string }) => $t("workspace.flows-patterns.fallbackPreview", values),
  flow: $t("workspace.flows-spine.flow"),
  gap: $t("workspace.flows-patterns.gap"),
  gated: $t("workspace.flows-patterns.gated"),
  groupWait: (values: { target: string }) => $t("workspace.flows-patterns.groupWait", values),
  instruction: $t("workspace.flows-spine.instruction"),
  invalid: $t("workspace.flows-patterns.invalid"),
  invalidCommand: $t("workspace.flows-patterns.invalidCommand"),
  invalidDecisionSource: $t("workspace.flows-patterns.invalidDecisionSource"),
  invalidDuration: $t("workspace.flows-patterns.invalidDuration"),
  invalidGap: $t("workspace.flows-patterns.invalidGap"),
  invalidMarker: $t("workspace.flows-patterns.invalidMarker"),
  invalidMax: $t("workspace.flows-patterns.invalidMax"),
  invalidQuestion: $t("workspace.flows-patterns.invalidQuestion"),
  judge: $t("workspace.flows-patterns.judge"),
  loading: $t("workspace.flows-patterns.loading"),
  markdown: $t("workspace.flows-patterns.markdown"),
  marker: $t("workspace.flows-patterns.marker"),
  more: $t("workspace.flows-patterns.more"),
  newDecider: $t("workspace.flows-patterns.newDecider"),
  next: (values: { target: string }) => $t("workspace.flows-patterns.next", values),
  noChanges: $t("workspace.flows-patterns.noChanges"),
  noFallback: $t("workspace.flows-patterns.noFallback"),
  none: $t("workspace.flows-patterns.none"),
  parallelPreview: (values: { n: number; target: string }) => $t("workspace.flows-patterns.parallelPreview", values),
  passes: (values: { n: number }) => $t("workspace.flows-patterns.passes", values),
  pick: $t("workspace.flows-patterns.pick"),
  pickAnswer: $t("workspace.flows-patterns.pickAnswer"),
  planning: $t("workspace.flows-patterns.planning"),
  previewTooLarge: $t("workspace.flows-patterns.previewTooLarge"),
  previewSkipped: $t("workspace.flows-patterns.previewSkipped"),
  previewFailed: $t("workspace.flows-patterns.previewFailed"),
  retryPreview: $t("workspace.flows-patterns.retryPreview"),
  previous: $t("workspace.flows-patterns.previous"),
  protected: $t("workspace.flows-patterns.protected"),
  question: $t("workspace.flows-patterns.question"),
  refreshing: $t("workspace.flows-patterns.refreshing"),
  removeRow: (values: { n: number }) => $t("workspace.flows-patterns.removeRow", values),
  reviewPreview: $t("workspace.flows-patterns.reviewPreview"),
  routeDecider: $t("workspace.flows-spine.routeDecider"),
  routeDeciderInstruction: $t("workspace.flows-spine.routeDeciderInstruction"),
  routeDefault: (values: { target: string }) => $t("workspace.flows-patterns.routeDefault", values),
  routeSkip: $t("workspace.flows-patterns.routeSkip"),
  rubric: $t("workspace.flows-patterns.rubric"),
  sandbox: $t("workspace.flows-patterns.sandbox"),
  saveFailed: $t("workspace.flows-patterns.saveFailed"),
  saving: $t("workspace.flows-patterns.saving"),
  shell: $t("workspace.flows-patterns.shell"),
  stale: $t("workspace.flows-patterns.stale"),
  summary: $t("workspace.flows-patterns.summary"),
  transfer: (values: { from: string; to: string }) => $t("workspace.flows-patterns.transfer", values),
  waitFor: $t("workspace.flows-patterns.waitFor"),
  waitPreview: $t("workspace.flows-patterns.waitPreview"),
  worker: (values: { n: number }) => $t("workspace.flows-patterns.worker", values),
  writer: $t("workspace.flows-patterns.writer"),
}));

/** Why inserting a new group at `rail` could change a route or loop. */
export function gapBlocked(spine: SpineGroup[], rail: number): string | null {
  const next = spine[rail];
  if (rail <= 0 || !next) return null;
  if (next.cards.some((card) => card.route?.kind === "case")) return $t("components.flow-spine-model.gapRoute", { label: next.label });
  if (next.loop) return $t("components.flow-spine-model.gapLoop", { label: next.label });
  if (next.kind === "route" && next.cards.some(({ step }) =>
    step.each === "lines" || step.each === "items" || (step.when && whenRowsPath(step.when) === null))) {
    return $t("components.flow-spine-model.gapResult", { label: next.label });
  }
  return null;
}

/** The group a step is in, 0-based. */
export const groupIndexOf = (spine: SpineGroup[], index: number) => spine.findIndex((g) => g.cards.some((c) => c.index === index));

export interface MoveOption {
  target: DropTarget;
  /** "Move after 2 · writer" / "Run alongside 2 · writer". */
  label: string;
  /** Why not, when this place would change a route or a loop. */
  blocked: string | null;
  /** What the moved agent becomes: "Becomes 3 · writer". */
  preview: string | null;
}

/** Every place step `index` may go, in spine order, with what each would do. */
export function moveOptions(steps: FlowStep[], spine: SpineGroup[], index: number): MoveOption[] {
  const from = groupIndexOf(spine, index);
  const own = spine[from];
  const alone = own?.cards.length === 1;
  const out: MoveOption[] = [];
  const fixed = own?.locked ?? null;
  for (let rail = 0; rail <= spine.length; rail++) {
    // Its own place: the gaps either side of a group it is alone in.
    if (!(alone && (rail === from || rail === from + 1))) {
      const label = rail === 0 ? $t("components.flow-spine-model.moveBefore", { label: spine[0]?.label ?? "" }) : $t("components.flow-spine-model.moveAfter", { label: spine[rail - 1].label });
      out.push(option(steps, index, { kind: "gap", rail }, label, fixed ?? gapBlocked(spine, rail)));
    }
    if (rail < spine.length && rail !== from) {
      const g = spine[rail];
      out.push(option(steps, index, { kind: "column", column: rail }, $t("components.flow-spine-model.runAlongside", { label: g.label }), fixed ?? g.locked));
    }
  }
  return out;
}

function option(steps: FlowStep[], index: number, target: DropTarget, label: string, locked: string | null): MoveOption {
  if (locked) return { target, label, blocked: locked, preview: null };
  const plan = planMove(steps, index, target);
  if ("refused" in plan) return { target, label, blocked: plan.refused, preview: null };
  if ("noop" in plan) return { target, label, blocked: $t("components.flow-spine-model.alreadyThere"), preview: null };
  return { target, label, blocked: null, preview: previewOf(steps, index, plan) };
}

/** "Becomes 3 · writer" (and who it runs beside) after a move. */
export function previewOf(steps: FlowStep[], index: number, plan: MovePlan): string | null {
  if (!("groups" in plan)) return null;
  const k = plan.groups.findIndex((g) => g.includes(index));
  if (k < 0) return null;
  const beside = plan.groups[k].filter((i) => i !== index).map((i) => nameOf(steps[i]));
  const me = `${k + 1} · ${nameOf(steps[index])}`;
  return beside.length ? $t("components.flow-spine-model.becomesBeside", { label: me, others: beside.join(", ") }) : $t("components.flow-spine-model.becomes", { label: me });
}

/** A card the person may move: not one that holds a route or a loop in place. */
export function moveBlocked(spine: SpineGroup[], index: number): string | null {
  return spine[groupIndexOf(spine, index)]?.locked ?? null;
}

/** What a loop repeats, said in full: "Repeats 1 · researcher → 2 · reviewer
 *  until APPROVED, at most 3 times". */
export function loopWords(spine: SpineGroup[], k: number): string | null {
  const g = spine[k];
  if (!g?.loop) return null;
  const back = spine[k - 1] ?? g;
  return g.loop.until
    ? $t("components.flow-spine-model.repeatsUntil", { from: back.label, to: g.label, until: g.loop.until, times: g.loop.times })
    : $t("components.flow-spine-model.repeats", { from: back.label, to: g.label, times: g.loop.times });
}

/** A route folded shut: its first condition, where it goes, how many exits. */
export function routeSummary(g: SpineGroup): { condition: string; first: string; count: number } {
  const first = g.cards.find((c) => c.route?.kind === "case") ?? g.cards[0];
  const condition = first.route?.kind === "case" ? first.route.value : "else";
  return { condition, first: first.label, count: g.cards.length };
}

/** Fold Arabic keyboard variants into the spelling used in the Persian picker. */
export function normalizePickerText(text: string): string {
  return text.toLowerCase()
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[۰-۹٠-٩]/g, (digit) => String(digit.charCodeAt(0) & 15))
    .replace(/\u200c/g, "")
    .trim().replace(/\s+/g, " ");
}

export function pickerRank(query: string, title: string, help?: string, aliases?: string): number {
  const q = normalizePickerText(query);
  if (!q) return 0;
  const name = normalizePickerText(title);
  const terms = (aliases ?? "").split(/[,،]/).map(normalizePickerText);
  if (name === q) return 0;
  if (terms.includes(q)) return 1;
  if ([name, ...terms].some((term) => term.startsWith(q))) return 2;
  if ([name, ...terms].some((term) => term.includes(q))) return 3;
  return entryMatches(q, title, help, aliases) ? 4 : Infinity;
}

export function matchAgents(agents: AgentTeam[], query: string, limit = Infinity): AgentTeam[] {
  return agents.map((agent) => ({ agent, rank: pickerRank(query, agent.name, agent.description) }))
    .filter(({ rank }) => Number.isFinite(rank)).sort((a, b) => a.rank - b.rank)
    .slice(0, limit).map(({ agent }) => agent);
}

export function entryMatches(q: string, ...texts: (string | undefined)[]): boolean {
  const words = normalizePickerText(q).split(" ").filter(Boolean);
  const hay = normalizePickerText(texts.filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}

/** A new agent's name: lower case, digits and dashes, from what was typed. */
export function agentSlug(typed: string): string {
  return typed
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** The step an insert at `target` makes, by index in the new file: so focus
 *  can go to it after the page reads the file again. The new step is the
 *  last one of its group in file order; groups after it keep their order. */
export function insertedIndex(steps: FlowStep[], target: DropTarget): number {
  const groups = groupsOf(steps);
  if (target.kind === "column") {
    const g = groups[target.column];
    if (!g) return steps.length;
    return Math.max(...g) + 1;
  }
  const before = groups.slice(0, target.rail).flat();
  return before.length ? Math.max(...before) + 1 : 0;
}

export { needsPrevious };

/**
 * How far to scroll so a picker opening under its anchor fits below it: the
 * shortfall between the room under the anchor and the picker's real height,
 * and never so far that the anchor goes under the top bar. 0 when it fits.
 */
export function pickerScroll(p: {
  anchorTop: number;
  anchorBottom: number;
  viewport: number;
  picker: number;
  offset: number;
  room: { top: number; bottom: number };
}): number {
  const short = p.anchorBottom + p.offset + p.picker + p.room.bottom - p.viewport;
  if (short <= 0) return 0;
  return Math.max(0, Math.ceil(Math.min(short, p.anchorTop - p.room.top)));
}
