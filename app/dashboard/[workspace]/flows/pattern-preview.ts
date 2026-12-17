"use server";

import { MAX_PATTERN_PREVIEW_BYTES, MAX_PATTERN_ROWS, patternEditIssue } from "@/components/flow-pattern-model";
import { applyPatternEdit, type PatternEdit } from "@/lib/flow-patterns";
import { MAX_EDITABLE_FILE } from "@/lib/paths";
import { parseFlow, STEP_RE } from "@/lib/store";

type Reason = Exclude<ReturnType<typeof patternEditIssue>, null>
  | "invalid" | "previewTooLarge" | "invalidMarker" | "invalidMax" | "invalidDecisionSource";
export type PatternPreviewResult = { text: string } | { reason: Reason } | { skipped: true };

// Bound the existing flow as well as the new rows. Core groups the parsed
// steps more than once per edit, and copying a growing group is quadratic.
const MAX_PREVIEW_STEPS = 256;
const record = (value: unknown, keys?: string[]): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
  && (!keys || Object.keys(value).every((key) => keys.includes(key)));
const string = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_EDITABLE_FILE;
const optionalString = (value: unknown) => value === undefined || string(value);
const index = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const slot = (value: unknown) =>
  record(value, ["target", "instruction"]) && string(value.target) && optionalString(value.instruction);
const branch = (value: unknown) => record(value, ["value", "target"]) && string(value.value) && string(value.target);
const rows = (value: unknown, valid: (row: unknown) => boolean, min: number, max = MAX_PATTERN_ROWS) =>
  Array.isArray(value) && value.length >= min && value.length <= max && Array.from(value).every(valid);

// Accept the sheet's operations and payload shapes only. In particular, an
// insert can add a subflow or fan-out, and cannot carry arbitrary rule options.
function isSheetEdit(edit: unknown): edit is PatternEdit {
  if (!record(edit)) return false;
  if (edit.op === "insert") {
    if (!record(edit, ["op", "target", "at", "subflow", "instruction", "options"])
      || !string(edit.target) || !record(edit.at, ["rail"]) || !index(edit.at.rail)) return false;
    if (edit.subflow === true) return edit.instruction === undefined && edit.options === undefined;
    return edit.subflow === undefined && optionalString(edit.instruction)
      && record(edit.options, ["each", "max", "parallel"]) && string(edit.options.each)
      && optionalString(edit.options.max) && optionalString(edit.options.parallel);
  }
  if (!index(edit.rail)) return false;
  switch (edit.op) {
    case "router":
      return record(edit, ["op", "rail", "router", "instruction", "cases", "else"])
        && optionalString(edit.router) && optionalString(edit.instruction) && rows(edit.cases, branch, 1) && optionalString(edit.else);
    case "parallel":
      return record(edit, ["op", "rail", "targets"]) && rows(edit.targets, slot, 2);
    case "review":
      return record(edit, ["op", "rail", "worker", "workerInstruction", "critic", "criticInstruction", "until", "loop"])
        && string(edit.worker) && optionalString(edit.workerInstruction) && string(edit.critic)
        && string(edit.criticInstruction) && string(edit.until) && index(edit.loop);
    case "compare":
      return record(edit, ["op", "rail", "candidates", "judge", "judgeInstruction", "mode"])
        && rows(edit.candidates, slot, 2, 4) && string(edit.judge) && string(edit.judgeInstruction)
        && (edit.mode === "pick" || edit.mode === "combine");
    case "workers":
      return record(edit, ["op", "rail", "coordinator", "instruction", "roster", "summary"])
        && string(edit.coordinator) && string(edit.instruction) && rows(edit.roster, string, 1, 5)
        && (edit.summary === undefined || slot(edit.summary));
    case "gap": {
      if (edit.action === "command") return record(edit, ["op", "rail", "action", "target", "instruction", "command"])
        && string(edit.target) && optionalString(edit.instruction) && string(edit.command);
      if (edit.action === "fallback") return record(edit, ["op", "rail", "action", "step", "target"])
        && index(edit.step) && string(edit.target);
      const fields = ["op", "rail", "action", "step", "add"];
      if (edit.action === "ask") fields.push("question");
      if (edit.action === "wait") fields.push("wait");
      return record(edit, fields)
        && (edit.add === undefined ? index(edit.step) : edit.step === undefined && slot(edit.add))
        && (edit.action === "approval" || (edit.action === "ask" && string(edit.question)) || (edit.action === "wait" && string(edit.wait)));
    }
    default:
      return false;
  }
}

function validationReason(error: unknown): Reason {
  const message = error instanceof Error ? error.message : "";
  if (/^wait: is event/.test(message)) return "invalidDuration";
  if (/^approval marker/.test(message)) return "invalidMarker";
  if (/^max:/.test(message)) return "invalidMax";
  if (/^run: is one line/.test(message)) return "invalidCommand";
  if (/^question is required/.test(message)) return "invalidQuestion";
  if (/^ask: cannot be combined with wait: event/.test(message)) return "askEvent";
  if (/^the preceding group (?:is not eligible|can finish silently)/.test(message)) return "invalidDecisionSource";
  if (/^(no place |cannot insert between|choose an agent in the)/.test(message)) return "invalidGap";
  return "invalid";
}

export async function previewPattern(raw: unknown, edit: unknown): Promise<PatternPreviewResult> {
  try {
    if (typeof raw !== "string" || !isSheetEdit(edit)) return { reason: "invalid" };
    if (raw.length > MAX_EDITABLE_FILE) return { reason: "previewTooLarge" };
    let target;
    if (edit.op === "gap" && "step" in edit && edit.step !== undefined) {
      const { steps } = parseFlow("flow.md", raw);
      const groups = [...new Set(steps.map((step) => step.group))];
      const step = steps[edit.step];
      if (step?.group === groups[edit.rail - (edit.action === "fallback" ? 1 : 0)]) target = step;
    }
    const issue = patternEditIssue(edit, target);
    if (issue) return { reason: issue };
    // Preview is optional when the text fits the write limit but exceeds the
    // preview's UTF-8 budget.
    if (Buffer.byteLength(raw) > MAX_PATTERN_PREVIEW_BYTES || Buffer.byteLength(JSON.stringify(edit)) > MAX_PATTERN_PREVIEW_BYTES) return { skipped: true };
    // Count step lines before rewriting so blocks the parser currently treats
    // as prose cannot become an unbounded group during the rewrite.
    let count = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (STEP_RE.test(line) && ++count > MAX_PREVIEW_STEPS) return { skipped: true };
    }
    const text = applyPatternEdit(raw, edit);
    if (text.length > MAX_EDITABLE_FILE) return { reason: "previewTooLarge" };
    if (Buffer.byteLength(text) > MAX_PATTERN_PREVIEW_BYTES) return { skipped: true };
    return { text };
  } catch (error) {
    return { reason: validationReason(error) };
  }
}
