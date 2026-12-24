// The Preview's logic, without React: from a run's own record, what it wrote,
// whether anything was sent, how far it is, and why it stopped.
//
// Nothing here knows a recipe. The text is what the last place before the
// sending one produced; which place sends is the record's own `sends`
// (server/run-sends.ts), else a closing command after the writing.

import { isLive, isSuccess, type Outcome } from "@/lib/outcome";

interface PreviewEvent {
  type: string;
  text: string;
  effect?: { kind: string };
}

export interface PreviewStep {
  agent: string;
  status: string;
  result?: string | null;
  data?: unknown;
  /** A step that is a command, not a model's work. */
  run?: string;
  /** Its agent holds a tool that sends something outside. */
  sends?: boolean;
  events?: PreviewEvent[];
}

/** A run as GET …/runs/<id> gives it, the parts read here. */
export interface PreviewRun {
  id: string;
  flow?: string;
  test?: boolean;
  outcome: Outcome;
  steps: PreviewStep[];
  failure?: { agent?: string; kind?: string; reason?: string } | null;
  chargedUsd?: number | null;
  creditsPerUsd?: number | null;
}

export type PreviewState = "running" | "waiting" | "done" | "failed" | "stopped";
/** What a person waits through. `send` is the check at the end of a Preview,
 *  the sending itself in a real run. */
export type Phase = "read" | "write" | "send";

/** Where the sending starts, or steps.length when nothing here sends. */
export function sendingFrom(steps: PreviewStep[]): number {
  const known = steps.findLastIndex((s) => s.sends || s.events?.some((e) => e.effect && ["refused", "redirected"].includes(e.effect.kind)));
  let at = known;
  // A command that closes a flow a model wrote for: it delivers.
  if (at < 0 && steps.length > 1 && steps.at(-1)!.run && steps.slice(0, -1).some((s) => !s.run)) at = steps.length - 1;
  if (at < 0) return steps.length;
  while (at > 0 && steps[at - 1].sends) at--;
  return at;
}

const TEXT_KEYS = ["text", "message", "digest", "summary", "body", "content"];

/** A result as a person reads it: the text inside a JSON answer, else itself. */
export function readable(step: Pick<PreviewStep, "result" | "data">): string {
  const raw = (step.result ?? "").trim();
  let value: unknown = step.data;
  if (value === undefined || value === null) {
    try {
      value = JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    const strings = Object.values(o).filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
    const named = TEXT_KEYS.map((k) => o[k]).find((v) => typeof v === "string" && v.trim());
    if (named) return (named as string).trim();
    if (strings.length === 1) return strings[0].trim();
  }
  return raw;
}

/** What the run wrote, or null while there is nothing to read. A step that
 *  only collected is not the answer while the writing is still to come. */
export function finishedText(run: PreviewRun): string | null {
  // A sender earlier on (it checks its connection first) wrote nothing either.
  const before = run.steps.slice(0, sendingFrom(run.steps)).filter((s) => !s.sends);
  const pool = before.length ? before : run.steps;
  const live = isLive(run.outcome);
  const steps = live || run.outcome === "failed" ? pool.slice(-1) : pool;
  return steps.filter((s) => s.status === "completed").map(readable).findLast(Boolean) ?? null;
}

/** A sender that stopped in a Preview because it may not send, or because
 *  its key is not in yet: what a Preview is for, not a failure. */
function onlySendingRefused(run: PreviewRun): boolean {
  if (!run.test || run.outcome !== "failed") return false;
  const from = sendingFrom(run.steps);
  const failed = run.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.status === "failed");
  return (
    failed.length > 0 &&
    failed.every(
      ({ s, i }) => i >= from && s.events?.some((e) => (e.effect && ["refused", "withheld"].includes(e.effect.kind)) || (e.type === "error" && /^secret \S+ is not set/.test(e.text))),
    ) &&
    finishedText(run) !== null
  );
}

export function previewState(run: PreviewRun): PreviewState {
  const { outcome } = run;
  if (outcome === "waiting" || outcome === "stopped") return outcome;
  if (isLive(outcome)) return "running";
  return isSuccess(outcome) || onlySendingRefused(run) ? "done" : "failed";
}

/**
 * What may be said of a real run's sending. Only a step the record marks as a
 * sender (`sends`) is evidence: a closing command may do anything, so with no
 * such step nothing is claimed. A sender that started and did not finish may
 * have sent some of a long text already; one that says it sent nothing (the
 * digest, on a day with no new story) is taken at its word.
 */
export function sending(run: PreviewRun): "all" | "part" | "none" | null {
  if (run.test) return null;
  const senders = run.steps.slice(sendingFrom(run.steps)).filter((s) => s.sends && s.status !== "skipped");
  if (!senders.length) return null;
  if (senders.every((s) => s.status === "completed")) return senders.every((s) => /^Sent nothing\b/.test(s.result ?? "")) ? "none" : "all";
  return senders.every((s) => ["pending", "queued"].includes(s.status)) ? "none" : "part";
}

/** The ready-made digest (platform news-starter.ts), whose sender is known to
 *  send nothing in a test run. Of any other flow the platform knows only that
 *  it held back the sending tools. */
export function isStarter(run: PreviewRun): boolean {
  const { flow, steps } = run;
  const senders = steps.filter((s) => s.sends);
  return Boolean(flow) && senders.length > 0 && senders.every((s) => s.run?.startsWith(`python3 workspace/tools/${flow}-send/run.py`)) && steps.every((s) => s.agent.startsWith(`${flow}-`));
}

/** After a read of a followed run was refused: try again, keep what is on the
 *  page (the run is over), or stop showing it as running and say why. */
export function afterRefusedRead(status: number, over: boolean): "again" | "keep" | "clear" {
  if (status >= 500 || status === 429) return "again";
  return over ? "keep" : "clear";
}

/** How far it is, from the steps' own states. Before the first one starts,
 *  every phase is still to come. A flow of one step has only the writing. */
export function phases(run: PreviewRun): { phase: Phase; state: "done" | "current" | "todo" }[] {
  const from = sendingFrom(run.steps);
  const writing = Math.max(0, Math.min(from, run.steps.length) - 1);
  // A sender that checks its connection first is still "getting ready".
  const first = Math.min(writing, Math.max(0, run.steps.findIndex((s) => !s.sends)));
  const parts: [Phase, number, number][] = [
    ["read", first, writing],
    ["write", writing, from],
    ["send", from, run.steps.length],
  ];
  const over = !isLive(run.outcome);
  const rows = parts
    .filter(([, a, b]) => b > a)
    .map(([phase, a, b]) => {
      const steps = run.steps.slice(a, b);
      const done = over || steps.every((s) => ["completed", "skipped", "failed"].includes(s.status));
      const started = steps.some((s) => s.status !== "pending" && s.status !== "queued");
      return { phase, state: done ? ("done" as const) : started ? ("current" as const) : ("todo" as const) };
    });
  // Between two steps nothing runs for a moment: the next one is under way.
  const next = rows.findIndex((r) => r.state !== "done");
  if (next > 0) rows[next].state = "current";
  return rows;
}

/** The flow's newest run in the project's list (newest first). */
export const newestOf = (runs: { id: string; flow: string }[], flow: string): string | null => runs.find((r) => r.flow === flow)?.id ?? null;

/** One line of a reason, short enough to read. */
export function firstLine(reason: string | null | undefined): string {
  const [first = "", second] = (reason ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  // "None of the sites could be read:" says why on its next line.
  const line = first.endsWith(":") && second ? `${first} ${second.replace(/^[-*]\s+/, "")}` : first;
  return line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

// ---- "Create and preview": asked for once, started where the card opens ----

const autoKey = (tenant: string, workspace: string, flow: string) => `foldrun.preview.${tenant}.${workspace}.${flow}`;

export function askPreview(tenant: string, workspace: string, flow: string): void {
  try {
    sessionStorage.setItem(autoKey(tenant, workspace, flow), "1");
  } catch {
    // no storage: the person presses Preview
  }
}

/** True once per ask, so a reload never starts, and charges, another. */
export function takePreview(tenant: string, workspace: string, flow: string): boolean {
  try {
    const key = autoKey(tenant, workspace, flow);
    const asked = sessionStorage.getItem(key) !== null;
    sessionStorage.removeItem(key);
    return asked;
  } catch {
    return false;
  }
}
