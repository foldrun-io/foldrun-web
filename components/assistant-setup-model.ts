// The Finish setup card's logic, without React: what the assistant asked the
// person for, whether each value is in the vault (from its names-only
// listing), when the test run may start, and how that run stands.

import { isLive, isSuccess, type Outcome } from "@/lib/outcome";

/** A value to give: its secret's name, a label and the steps to get it. */
export interface SetupItem {
  name: string;
  label: string;
  how: string;
}

/** Set, not set, or saved as a type a program cannot read as a value (an
 *  API's headers, a file): that one is entered again. */
export type ValueState = "set" | "missing" | "wrong-type";

export interface RunState {
  id: string;
  outcome: Outcome;
  reason: string | null;
}

/** Items from a reply, a stored conversation or the tab. Only the three known
 *  fields are taken, so nothing else can ride along into storage. */
export function setupItems(raw: unknown): SetupItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is SetupItem => Boolean(x) && typeof x.name === "string" && typeof x.label === "string" && typeof x.how === "string")
    .map(({ name, label, how }) => ({ name, label, how }));
}

export function mergeSetup(have: SetupItem[], more: SetupItem[]): SetupItem[] {
  return [...have.filter((h) => !more.some((m) => m.name === h.name)), ...more];
}

export function valueState(name: string, secrets: { name: string; kind?: string }[]): ValueState {
  const entry = secrets.find((s) => s.name === name);
  return !entry ? "missing" : entry.kind ? "wrong-type" : "set";
}

/** Why the test run cannot start yet, or null when it can. */
export function testBlocked(o: { flow: string | null; unsaved: boolean; states: ValueState[] | null }): "files" | "values" | "flow" | null {
  if (o.unsaved) return "files";
  if (!o.states || o.states.some((s) => s !== "set")) return "values";
  return o.flow ? null : "flow";
}

export type TestState = "running" | "waiting" | "done" | "failed" | "stopped";

/** A run in the card's plain words. One that finished and says it was blocked
 *  or found something wrong did not do its job. */
export function testState(outcome: Outcome): TestState {
  if (outcome === "waiting" || outcome === "stopped") return outcome;
  return isLive(outcome) ? "running" : isSuccess(outcome) ? "done" : "failed";
}

/** The flow's newest run, from the project's list (newest first). */
export function latestRun(runs: { id: string; flow: string; outcome: Outcome; failure?: { reason?: string } | null }[], flow: string): RunState | null {
  const run = runs.find((r) => r.flow === flow);
  return run ? { id: run.id, outcome: run.outcome, reason: run.failure?.reason ?? null } : null;
}
