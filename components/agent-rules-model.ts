// The agent's rules in a flow — every option one agent line carries — as
// the inspector edits them: a draft read from the parsed line, and the
// edits that write it back (core's flow-patterns: `options`, `approve`,
// `optional`, `instruction`), sent as ONE write so it is one undo. The
// draft is shown as behaviors (BEHAVIORS below): only those set, and the
// card picker adds the rest.
//
// Pure, so the panel and node --test agree. Values are written in the file's
// own syntax (`rows of <path>`, `judge: <claim>`), never through a
// translated message: what the file says does not change with the language.

import { dump, FAILSAFE_SCHEMA, load } from "js-yaml";
import type { FlowStep } from "@/lib/store";
import { limitRows, limitsText, type LimitRow } from "./step-limits-model";
import { humanWait } from "./flow-canvas-model";

export const VERIFY_KINDS = ["command", "judge", "contains", "not-contains", "matches", "file"] as const;
export type VerifyKind = (typeof VERIFY_KINDS)[number];

export interface RulesDraft {
  instruction: string;
  // for this call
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
  retryModel: string;
  retryEffort: string;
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
  limits: LimitRow[];
}

const str = (n: number | undefined) => (n == null ? "" : String(n));

function verifyOf(v: string | undefined): { kind: RulesDraft["verifyKind"]; value: string } {
  if (!v) return { kind: "", value: "" };
  for (const k of VERIFY_KINDS) {
    if (k !== "command" && v.startsWith(`${k}:`)) return { kind: k, value: v.slice(k.length + 1).trim() };
  }
  return { kind: "command", value: v };
}

/** Command and subflow cards only edit the retry count. */
export function offersRetrySettings(step: Pick<FlowStep, "subflow">, command: string): boolean {
  return !step.subflow && !command;
}

/** The panel's draft, read from one parsed agent line. */
export function draftOf(s: FlowStep): RulesDraft {
  const verify = verifyOf(s.verify);
  // core's whenRowsPath grammar: the whole phrase "rows of <path>", any case.
  const rowsPath = s.when?.trim().match(/^rows\s+of\s+(\S.*)$/i)?.[1].trim() ?? null;
  const rows = rowsPath !== null;
  const retrySettings = s.run === undefined && offersRetrySettings(s, "");
  const retryModels = retrySettings ? s.retryModels : undefined;
  return {
    instruction: s.instruction ?? "",
    retryModel: retryModels && retryModels.length > 1 ? dump(retryModels, { flowLevel: 0, lineWidth: -1 }).trim() : retryModels?.[0] ?? "",
    retryEffort: retrySettings ? s.retryEffort ?? "" : "",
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
  const times = t(d.retry);
  const modelText = t(d.run) ? "" : t(d.retryModel);
  let model: unknown = modelText;
  if (modelText.startsWith("[")) {
    try {
      model = load(modelText, { schema: FAILSAFE_SCHEMA });
    } catch {
      // Keep the text so the flow validator can report an invalid model.
    }
  }
  const effort = t(d.run) ? "" : t(d.retryEffort);
  const retry = !times || times === "0" ? "" : model || effort
    ? dump({ times: Number(times), ...(model ? { model } : {}), ...(effort ? { effort } : {}) }, { flowLevel: 0, lineWidth: -1 }).trim()
    : times;
  return {
    run: t(d.run),
    output: d.output ? "json" : "",
    schema: d.output ? schema : "",
    inputs: t(d.inputs),
    context: d.contextInputs ? "inputs" : "",
    reuse: d.reuse ? "true" : "",
    verify: d.verifyKind === "" || !t(d.verify) ? "" : d.verifyKind === "command" ? t(d.verify) : `${d.verifyKind}: ${t(d.verify)}`,
    retry,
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
    limits: limitsText(d.limits) ?? "",
  };
}

export type RuleEdit =
  | { op: "options"; step: number; set: Record<string, string | null> }
  | { op: "approve"; step: number; on: boolean }
  | { op: "optional"; step: number; on: boolean }
  | { op: "instruction"; step: number; text: string };

/** The edits that turn `from` into `to` on line `index`: only what changed,
 *  in an order where each one is valid on its own. Remove old gates before
 *  enabling new ones. Empty when nothing changed. */
export function editsBetween(index: number, from: RulesDraft, to: RulesDraft): RuleEdit[] {
  const out: RuleEdit[] = [];
  if (from.optional !== to.optional) out.push({ op: "optional", step: index, on: to.optional });
  if (from.approve && !to.approve) out.push({ op: "approve", step: index, on: false });
  const a = optionsOf(from);
  const b = optionsOf(to);
  const set: Record<string, string | null> = {};
  for (const k of Object.keys(b)) if (a[k] !== b[k]) set[k] = b[k] || null;
  if (Object.keys(set).length) out.push({ op: "options", step: index, set });
  if (!from.approve && to.approve) out.push({ op: "approve", step: index, on: true });
  if (from.instruction.trim() !== to.instruction.trim()) out.push({ op: "instruction", step: index, text: to.instruction.trim() });
  return out;
}

// ---------- behaviors: what the inspector shows and the card picker adds ----------

/** One thing an agent line can do, as the card picker offers it and the
 *  inspector shows it: only the ones set, then "Add behavior". Each owns
 *  draft fields; removing it clears them. `branch` (this card's own route
 *  outcome) is shown when set and never offered: a route is made from the
 *  agent that decides it. */
export const BEHAVIORS = [
  { id: "when", section: "control" },
  { id: "route", section: "control" },
  { id: "repeat", section: "control" },
  { id: "each", section: "control" },
  { id: "check", section: "quality" },
  { id: "retry", section: "quality" },
  { id: "onFail", section: "quality" },
  { id: "optional", section: "quality" },
  { id: "approve", section: "people" },
  { id: "ask", section: "people" },
  { id: "wait", section: "people" },
  { id: "limits", section: "execution" },
  { id: "inputs", section: "more" },
  { id: "output", section: "more" },
  { id: "reuse", section: "more" },
  { id: "run", section: "more" },
  { id: "delegate", section: "more" },
  { id: "branch", section: "hidden" },
] as const;
export type BehaviorId = (typeof BEHAVIORS)[number]["id"];
export type BehaviorSection = (typeof BEHAVIORS)[number]["section"];
export const BEHAVIOR_SECTIONS = ["control", "quality", "people", "execution", "more"] as const;

export function canAddBehavior(id: BehaviorId, configured: BehaviorId[]): boolean {
  return !(id === "approve" && configured.includes("ask")) && !(id === "ask" && configured.includes("approve"));
}

/** Behaviors a subflow call can add in the card picker. */
export function pickerBehaviors(section: (typeof BEHAVIOR_SECTIONS)[number], subflow?: boolean) {
  const excluded: readonly BehaviorId[] = ["run", "delegate", "limits", "output", "reuse", "route", "retry"];
  return BEHAVIORS.filter((b) => b.section === section && !(subflow && excluded.includes(b.id)));
}

/** The draft fields each behavior owns. `route` owns none: it writes the
 *  agents after this one (the route sheet), not this line. */
export const BEHAVIOR_FIELDS: Record<BehaviorId, (keyof RulesDraft)[]> = {
  when: ["whenKind", "when"],
  route: [],
  repeat: ["loop", "until"],
  each: ["each", "eachPath", "max", "parallel"],
  check: ["verifyKind", "verify"],
  retry: ["retry", "retryModel", "retryEffort"],
  onFail: ["onFail"],
  optional: ["optional"],
  approve: ["approve", "preview"],
  ask: ["ask"],
  wait: ["waitKind", "wait"],
  limits: ["timeout", "maxTurns", "limits"],
  inputs: ["inputs", "contextInputs"],
  output: ["output", "schema"],
  reuse: ["reuse"],
  run: ["run"],
  delegate: ["delegate"],
  branch: ["route", "caseValue"],
};

/** Is this behavior set in the draft? */
export function behaviorSet(d: RulesDraft, id: BehaviorId): boolean {
  switch (id) {
    case "when": return d.whenKind !== "" ;
    case "route": return false;
    case "repeat": return d.loop.trim() !== "";
    case "each": return d.each !== "";
    case "check": return d.verifyKind !== "";
    case "retry": return d.retry.trim() !== "" && d.retry.trim() !== "0";
    case "onFail": return d.onFail.trim() !== "";
    case "optional": return d.optional;
    case "approve": return d.approve || d.preview.trim() !== "";
    case "ask": return d.ask.trim() !== "";
    case "wait": return d.waitKind !== "";
    case "limits": return !!(d.timeout.trim() || d.maxTurns.trim() || d.limits.length);
    case "inputs": return d.inputs.trim() !== "" || d.contextInputs;
    case "output": return d.output;
    case "reuse": return d.reuse;
    case "run": return d.run.trim() !== "";
    case "delegate": return d.delegate.length > 0;
    case "branch": return d.route !== "";
  }
}

/** The behaviors set in a draft, in picker order. */
export function behaviorsOf(d: RulesDraft): BehaviorId[] {
  return BEHAVIORS.map((b) => b.id).filter((id) => behaviorSet(d, id));
}

const EMPTY: Partial<RulesDraft> = {
  whenKind: "", when: "", loop: "", until: "", each: "", eachPath: "", max: "", parallel: "", verifyKind: "", verify: "",
  retry: "", onFail: "", optional: false, approve: false, preview: "", ask: "", waitKind: "", wait: "", timeout: "",
  maxTurns: "", limits: [], retryModel: "", retryEffort: "", inputs: "", contextInputs: false, output: false, schema: "",
  reuse: false, run: "", delegate: [], route: "", caseValue: "",
};

/** The draft with a behavior taken off: its fields back to unset. */
export function clearBehavior(d: RulesDraft, id: BehaviorId): RulesDraft {
  const next = { ...d } as Record<string, unknown>;
  for (const f of BEHAVIOR_FIELDS[id]) next[f] = (EMPTY as Record<string, unknown>)[f];
  return next as unknown as RulesDraft;
}

/** The draft with a behavior just added: a starting value where one makes
 *  the line valid on save, and the field to focus. */
export function seedBehavior(d: RulesDraft, id: BehaviorId, agents: string[], self: string): { draft: RulesDraft; focus: keyof RulesDraft | null } {
  switch (id) {
    case "when": return { draft: { ...d, whenKind: d.whenKind || "marker" }, focus: "when" };
    case "repeat": return { draft: { ...d, loop: d.loop || "3", until: d.until || "APPROVED" }, focus: "until" };
    case "each": return { draft: { ...d, each: d.each || "lines" }, focus: "each" };
    case "check": return { draft: { ...d, verifyKind: d.verifyKind || "judge" }, focus: "verify" };
    case "retry": return { draft: { ...d, retry: behaviorSet(d, "retry") ? d.retry : "2" }, focus: "retry" };
    case "onFail": return { draft: { ...d, onFail: d.onFail || (agents.find((a) => a !== self) ?? "") }, focus: "onFail" };
    case "optional": return { draft: { ...d, optional: true }, focus: null };
    case "approve": return { draft: { ...d, approve: true }, focus: "preview" };
    case "ask": return { draft: d, focus: "ask" };
    case "wait": return { draft: { ...d, waitKind: d.waitKind || "duration", wait: d.wait || "30m" }, focus: "wait" };
    case "limits": return { draft: d, focus: "timeout" };
    case "inputs": return { draft: d, focus: "inputs" };
    case "output": return { draft: { ...d, output: true }, focus: "schema" };
    case "reuse": return { draft: { ...d, reuse: true }, focus: null };
    case "run": return { draft: d, focus: "run" };
    case "delegate": return { draft: d, focus: "delegate" };
    default: return { draft: d, focus: null };
  }
}
