// The agent's rules in a flow — every option one agent line carries — as
// the rules panel edits them: a draft read from the parsed line, and the
// edits that write it back (core's flow-patterns: `options`, `approve`,
// `optional`, `instruction`), sent as ONE write so it is one undo. The five
// groups are the plan's (foldrun-infra docs/five-parts-and-hooks-plan.md,
// "No step"): Quality, Failure handling, Pattern, People, Limits; above them
// "for this call" — model, effort, command, output, inputs, reuse.
//
// Pure, so the panel and node --test agree. Values are written in the file's
// own syntax (`rows of <path>`, `judge: <claim>`), never through a
// translated message: what the file says does not change with the language.

import type { FlowStep } from "@/lib/store";
import { limitRows, limitsText, type LimitRow } from "./step-limits-model";
import { humanWait } from "./flow-canvas-model";

export const RULE_GROUPS = ["call", "quality", "failure", "pattern", "people", "limits"] as const;
export type RuleGroup = (typeof RULE_GROUPS)[number];

export const VERIFY_KINDS = ["command", "judge", "contains", "not-contains", "matches", "file"] as const;
export type VerifyKind = (typeof VERIFY_KINDS)[number];

/** The patterns that are rules on one agent line: dropped on a card, they
 *  open the rules panel at their group with a starting value in the draft. */
export const LINE_PATTERNS = ["fanout", "loop", "approve", "ask", "wait", "rescue", "command"] as const;
export type LinePattern = (typeof LINE_PATTERNS)[number];

export interface RulesDraft {
  instruction: string;
  // for this call
  model: string;
  effort: string;
  run: string;
  output: boolean;
  schema: string;
  inputs: string;
  contextInputs: boolean;
  reuse: boolean;
  // quality
  verifyKind: "" | VerifyKind;
  verify: string;
  // failure handling
  retry: string;
  onFail: string;
  optional: boolean;
  // pattern
  whenKind: "" | "marker" | "rows";
  when: string;
  route: "" | "case" | "else";
  caseValue: string;
  loop: string;
  until: string;
  each: "" | "lines" | "items" | "rows";
  eachPath: string;
  max: string;
  parallel: string;
  delegate: string[];
  // people
  approve: boolean;
  preview: string;
  ask: string;
  waitKind: "" | "duration" | "event";
  wait: string;
  // limits
  timeout: string;
  maxTurns: string;
  maxOut: string;
  limits: LimitRow[];
}

/** Which group each draft field belongs to — what opens when a field has an error. */
export const FIELD_GROUP: Record<keyof RulesDraft, RuleGroup | null> = {
  instruction: null,
  model: "call", effort: "call", run: "call", output: "call", schema: "call", inputs: "call", contextInputs: "call", reuse: "call",
  verifyKind: "quality", verify: "quality",
  retry: "failure", onFail: "failure", optional: "failure",
  whenKind: "pattern", when: "pattern", route: "pattern", caseValue: "pattern", loop: "pattern", until: "pattern",
  each: "pattern", eachPath: "pattern", max: "pattern", parallel: "pattern", delegate: "pattern",
  approve: "people", preview: "people", ask: "people", waitKind: "people", wait: "people",
  timeout: "limits", maxTurns: "limits", maxOut: "limits", limits: "limits",
};

const str = (n: number | undefined) => (n == null ? "" : String(n));

function verifyOf(v: string | undefined): { kind: RulesDraft["verifyKind"]; value: string } {
  if (!v) return { kind: "", value: "" };
  for (const k of VERIFY_KINDS) {
    if (k !== "command" && v.startsWith(`${k}:`)) return { kind: k, value: v.slice(k.length + 1).trim() };
  }
  return { kind: "command", value: v };
}

/** The panel's draft, read from one parsed agent line. */
export function draftOf(s: FlowStep): RulesDraft {
  const verify = verifyOf(s.verify);
  // core's whenRowsPath grammar: the whole phrase "rows of <path>", any case.
  const rowsPath = s.when?.trim().match(/^rows\s+of\s+(\S.*)$/i)?.[1].trim() ?? null;
  const rows = rowsPath !== null;
  return {
    instruction: s.instruction ?? "",
    model: s.models?.length ? `[${s.models.join(", ")}]` : (s.model ?? ""),
    effort: s.effort ?? "",
    run: s.run ?? "",
    output: s.output === "json",
    schema: s.schemaPath ?? (s.schema !== undefined ? JSON.stringify(s.schema) : ""),
    inputs: s.inputs === undefined ? "" : s.inputs.length ? s.inputs.map((p) => `workspace/${p}`).join(", ") : "none",
    contextInputs: s.context === "inputs",
    reuse: !!s.reuse,
    verifyKind: verify.kind,
    verify: verify.value,
    retry: s.retry ? String(s.retry) : "",
    onFail: s.onFail ?? "",
    optional: !!s.optional,
    whenKind: s.when ? (rows ? "rows" : "marker") : "",
    when: s.when ? (rowsPath ?? s.when) : "",
    route: s.else ? "else" : s.case !== undefined ? "case" : "",
    caseValue: s.case ?? "",
    loop: str(s.loop),
    until: s.until ?? "",
    each: s.each ?? "",
    eachPath: s.eachPath ?? "",
    max: str(s.max),
    parallel: str(s.parallel),
    delegate: s.delegate ?? [],
    approve: !!s.approve,
    preview: (s.preview ?? []).join(", "),
    ask: s.ask ?? "",
    waitKind: s.waitFor === "event" ? "event" : s.waitSecs != null ? "duration" : "",
    wait: s.waitSecs != null ? humanWait(s.waitSecs) : "",
    timeout: s.timeout != null ? humanWait(s.timeout) : "",
    maxTurns: str(s.maxTurns),
    maxOut: str(s.maxOutputTokens),
    limits: limitRows(s.limits),
  };
}

/** The draft as option lines, in the file's syntax: every key the panel
 *  manages, "" where it is not set. */
export function optionsOf(d: RulesDraft): Record<string, string> {
  const t = (v: string) => v.trim();
  let schema = t(d.schema);
  // A JSON value typed over several lines is written on one: the writer keeps options to one line.
  if (/^[{[]/.test(schema)) {
    try {
      schema = JSON.stringify(JSON.parse(schema));
    } catch {
      /* left as typed: the parser names what is wrong with it */
    }
  }
  return {
    model: t(d.model),
    effort: t(d.effort),
    run: t(d.run),
    output: d.output ? "json" : "",
    schema: d.output ? schema : "",
    inputs: t(d.inputs),
    context: d.contextInputs ? "inputs" : "",
    reuse: d.reuse ? "true" : "",
    verify: d.verifyKind === "" || !t(d.verify) ? "" : d.verifyKind === "command" ? t(d.verify) : `${d.verifyKind}: ${t(d.verify)}`,
    retry: t(d.retry) === "0" ? "" : t(d.retry),
    "on-fail": t(d.onFail),
    when: d.whenKind === "" || !t(d.when) ? "" : d.whenKind === "rows" ? `rows of ${t(d.when)}` : t(d.when),
    case: d.route === "case" ? t(d.caseValue) : "",
    else: d.route === "else" ? "true" : "",
    loop: t(d.loop),
    until: t(d.loop) ? t(d.until) : "",
    each: d.each === "" ? "" : d.each === "rows" ? (t(d.eachPath) ? `rows of ${t(d.eachPath)}` : "rows") : d.each,
    max: d.each ? t(d.max) : "",
    parallel: d.each ? t(d.parallel) : "",
    delegate: d.delegate.join(", "),
    preview: t(d.preview),
    ask: t(d.ask),
    wait: d.waitKind === "event" ? "event" : d.waitKind === "duration" ? t(d.wait) : "",
    timeout: t(d.timeout),
    max_turns: t(d.maxTurns),
    max_output_tokens: t(d.maxOut),
    limits: limitsText(d.limits) ?? "",
  };
}

export type RuleEdit =
  | { op: "options"; step: number; set: Record<string, string | null> }
  | { op: "approve"; step: number; on: boolean }
  | { op: "optional"; step: number; on: boolean }
  | { op: "instruction"; step: number; text: string };

/** The edits that turn `from` into `to` on line `index`: only what changed,
 *  in an order where each one is valid on its own — the markers first (an
 *  optional line keeps its gate as `approve: true`), then the options, then
 *  the instruction. Empty when nothing changed. */
export function editsBetween(index: number, from: RulesDraft, to: RulesDraft): RuleEdit[] {
  const out: RuleEdit[] = [];
  if (from.optional !== to.optional) out.push({ op: "optional", step: index, on: to.optional });
  if (from.approve !== to.approve) out.push({ op: "approve", step: index, on: to.approve });
  const a = optionsOf(from);
  const b = optionsOf(to);
  const set: Record<string, string | null> = {};
  for (const k of Object.keys(b)) if (a[k] !== b[k]) set[k] = b[k] || null;
  if (Object.keys(set).length) out.push({ op: "options", step: index, set });
  if (from.instruction.trim() !== to.instruction.trim()) out.push({ op: "instruction", step: index, text: to.instruction.trim() });
  return out;
}

/** A pattern dropped on a card, as a starting value in the draft: what the
 *  palette's block promises, for the person to finish and save. */
export function applyLinePattern(d: RulesDraft, p: LinePattern, agents: string[], self: string): { draft: RulesDraft; group: RuleGroup; focus: keyof RulesDraft } {
  switch (p) {
    case "fanout":
      return { draft: { ...d, each: d.each || "lines" }, group: "pattern", focus: "each" };
    case "loop":
      return { draft: { ...d, loop: d.loop || "3", until: d.until || "APPROVED" }, group: "pattern", focus: "loop" };
    case "approve":
      return { draft: { ...d, approve: true }, group: "people", focus: "approve" };
    case "ask":
      return { draft: d, group: "people", focus: "ask" };
    case "wait":
      return { draft: { ...d, waitKind: d.waitKind || "duration", wait: d.wait || "30m" }, group: "people", focus: "wait" };
    case "rescue":
      return { draft: { ...d, onFail: d.onFail || (agents.find((a) => a !== self) ?? "") }, group: "failure", focus: "onFail" };
    case "command":
      return { draft: d, group: "call", focus: "run" };
  }
}

/** What a group has set, in the file's own words (`retry: 2 · on-fail: [[checker]]`)
 *  — the line a closed group shows. Flags come back as keys for the caller
 *  to say in the reader's language. */
export function groupSummary(d: RulesDraft, g: RuleGroup): { lines: string[]; flags: ("optional" | "approve" | "reuse" | "else")[] } {
  const o = optionsOf(d);
  const pick = (...keys: string[]) => keys.filter((k) => o[k]).map((k) => `${k}: ${o[k]}`);
  switch (g) {
    case "call":
      return { lines: pick("model", "effort", "run", "output", "inputs", "context"), flags: d.reuse ? ["reuse"] : [] };
    case "quality":
      return { lines: pick("verify"), flags: [] };
    case "failure":
      return { lines: pick("retry", "on-fail"), flags: d.optional ? ["optional"] : [] };
    case "pattern":
      return { lines: pick("when", "case", "loop", "until", "each", "max", "parallel", "delegate"), flags: d.route === "else" ? ["else"] : [] };
    case "people":
      return { lines: pick("ask", "wait", "preview"), flags: d.approve ? ["approve"] : [] };
    case "limits":
      return { lines: pick("timeout", "max_turns", "max_output_tokens", "limits"), flags: [] };
  }
}
