import { parseWait } from "@/lib/flow-option-values";
import type { PatternEdit } from "@/lib/flow-patterns";
import type { FlowStep } from "@/lib/store";

export const PATTERN_GROUPS = [
  ["route", "parallel", "each"],
  ["review", "compare", "fallback"],
  ["approval", "ask", "wait"],
  ["subflow", "command", "workers"],
] as const;
export const PINNED_PATTERNS = ["route", "parallel", "review"] as const;
export const MAX_PATTERN_ROWS = 32;
export const MAX_PATTERN_PREVIEW_BYTES = 512 * 1024;
export type PatternId = (typeof PATTERN_GROUPS)[number][number];

type Slot = { target: string; instruction: string };
export const emptySlot = (): Slot => ({ target: "", instruction: "" });

export function newPatternDraft(rail: number, preceding: boolean) {
  return {
    primary: emptySlot(), secondary: emptySlot(), summary: emptySlot(),
    slots: [emptySlot(), emptySlot()], cases: [{ value: "", target: "", instruction: "" }],
    roster: [emptySlot()], fallback: emptySlot(),
    previous: preceding, step: "", source: rail === 0 ? "rows" : "lines",
    path: "", max: "", parallel: "", until: "APPROVED", loop: "2",
    question: "", duration: "", wait: "duration", command: "", flow: "", mode: "pick",
  };
}
export type PatternDraft = ReturnType<typeof newPatternDraft>;

export function routeSource(previous: FlowStep[]): boolean {
  return previous.length > 0 && !previous.some((s) => s.case || s.else || s.delegate?.length || s.subflow)
    && previous.some((s) => !s.when && !s.each && !s.optional && s.run === undefined);
}

export function patternPickerSections(view: "initial" | "all" | "agents", searching: boolean, agentsOnly: boolean) {
  return {
    agents: searching || agentsOnly || view === "agents",
    groups: agentsOnly || (!searching && view === "agents") ? []
      : searching || view === "all" ? PATTERN_GROUPS : [PINNED_PATTERNS],
  };
}

const slot = ({ target, instruction }: Slot) => ({ target, instruction: instruction.trim() || undefined });

export function patternInserts(id: PatternId, hasNext: boolean): boolean {
  return id !== "fallback" && !(hasNext && (id === "approval" || id === "ask" || id === "wait"));
}

const isEventWait = (text: string) => /^event$/i.test(text.trim());

export function invalidDurationMode(id: PatternId, draft: PatternDraft): boolean {
  return id === "wait" && draft.wait === "duration" && isEventWait(draft.duration);
}

export function approvalEventConflict(id: PatternId, wait: string, step?: FlowStep): boolean {
  return !!step && ((id === "approval" && step.waitFor === "event")
    || (id === "wait" && isEventWait(wait) && step.approve === true));
}

export function patternEditIssue(edit: PatternEdit, step?: FlowStep) {
  if (edit.op !== "gap") return null;
  if (edit.action === "command" && /[\r\n]/.test(edit.command)) return "invalidCommand";
  if ("step" in edit && edit.step !== undefined && (!step || step.subflow)) return "invalidGap";
  const wait = edit.action === "wait" && isEventWait(edit.wait);
  if (approvalEventConflict(edit.action, wait ? "event" : "", step)) return "approvalEvent";
  if (edit.action === "ask" && step?.run !== undefined) return "askCommand";
  if ((edit.action === "approval" && step?.ask) || (edit.action === "ask" && step?.approve)) return "approvalAsk";
  if ((edit.action === "ask" && step?.waitFor === "event") || (wait && step?.ask)) return "askEvent";
  if (edit.action === "ask" && !edit.question.trim()) return "invalidQuestion";
  if (edit.action === "wait" && !wait && parseWait(edit.wait) === undefined) return "invalidDuration";
  return null;
}

export function patternPayload(
  id: PatternId, rail: number, d: PatternDraft,
  context: { preceding: boolean; eligible: number[]; hasNext: boolean; blocked?: boolean; gateConflict?: boolean },
): PatternEdit | null {
  const primary = slot(d.primary);
  const secondary = slot(d.secondary);
  const step = d.step === "" && context.eligible.length === 1 ? context.eligible[0] : Number(d.step || -1);
  const existing = context.eligible.includes(step);
  const destination = context.hasNext ? (existing ? { step } : null) : primary.target ? { add: primary } : null;
  if (context.gateConflict || invalidDurationMode(id, d)) return null;
  if (context.blocked && patternInserts(id, context.hasNext)) return null;
  switch (id) {
    case "route":
      if ((d.previous ? !context.preceding : !primary.target) || d.cases.some((row) => !row.value.trim() || !row.target)) return null;
      return { op: "router", rail, router: d.previous ? undefined : primary.target, instruction: primary.instruction,
        cases: d.cases.map(({ value, target }) => ({ value: value.trim(), target })), else: d.fallback.target || undefined };
    case "parallel":
      return d.slots.every((row) => row.target) ? { op: "parallel", rail, targets: d.slots.map(slot) } : null;
    case "each":
      if (!primary.target || (d.source === "rows" ? !d.path.trim() : rail === 0)) return null;
      return { op: "insert", ...primary, at: { rail }, options: {
        each: d.source === "rows" ? `rows of ${d.path.trim()}` : d.source, max: d.max.trim() || undefined, parallel: d.parallel.trim() || undefined,
      } };
    case "review":
      if (!primary.target || !secondary.target || !secondary.instruction || !d.until.trim() || !/^[1-5]$/.test(d.loop)) return null;
      return { op: "review", rail, worker: primary.target, workerInstruction: primary.instruction, critic: secondary.target,
        criticInstruction: /[.!?…。！？؟]["'”’»)]*$/.test(secondary.instruction) ? secondary.instruction : `${secondary.instruction}.`,
        until: d.until.trim(), loop: Number(d.loop) };
    case "compare":
      if (!secondary.target || !secondary.instruction || d.slots.some((row) => !row.target)) return null;
      return { op: "compare", rail, candidates: d.slots.map(slot), judge: secondary.target,
        judgeInstruction: secondary.instruction, mode: d.mode === "combine" ? "combine" : "pick" };
    case "workers":
      if (!primary.target || !primary.instruction || d.roster.some((row) => !row.target)) return null;
      return { op: "workers", rail, coordinator: primary.target, instruction: primary.instruction,
        roster: d.roster.map((row) => row.target), summary: d.summary.target ? slot(d.summary) : undefined };
    case "fallback":
      return existing && primary.target ? { op: "gap", action: "fallback", rail, step, target: primary.target } : null;
    case "approval":
      return destination ? { op: "gap", action: "approval", rail, ...destination } : null;
    case "ask":
      return destination && d.question.trim() ? { op: "gap", action: "ask", rail, ...destination, question: d.question.trim() } : null;
    case "wait": {
      const wait = d.wait === "event" ? "event" : d.duration.trim();
      return destination && wait ? { op: "gap", action: "wait", rail, ...destination, wait } : null;
    }
    case "subflow":
      return d.flow ? { op: "insert", at: { rail }, subflow: true, target: d.flow } : null;
    case "command":
      return primary.target && d.command.trim() ? { op: "gap", action: "command", rail, ...primary, command: d.command } : null;
  }
}

export function patternFocusIndex(edit: PatternEdit, inserted: number): number {
  return edit.op === "gap" && "step" in edit && edit.step !== undefined ? edit.step : inserted;
}

export function patternShiftsInspector(edit: PatternEdit, inserted: number, inspected: number | null): boolean {
  return inspected !== null && inspected >= inserted
    && !(edit.op === "gap" && (edit.action === "fallback" || ("step" in edit && edit.step !== undefined)));
}
