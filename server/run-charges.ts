// What each run was charged, from the ledger (FOL-54 step 2): the one money
// figure every overview shows. A run the ledger has not settled yet (still
// going, or just finished) is shown at its list price and marked estimated —
// never as the provider's token cost, which is not what anyone is billed.
//
// A run's charge is every ledger line with its id (FOL-635): its own kind
// "run" line, written as it ends, and the "usage" lines foldrun's models are
// settled into every few minutes (foldrun-admin model-settle.ts). Each line
// counts its wallet part (-usd) and its plan part (split.coveredUsd, which is
// paid by the plan's credit and so not in usd): both are what the run cost.

import { opsError } from "@/lib/ops-log.ts";
import { readLedger, attributeToAgents, attributeToSteps, periodPaidUsd, renewalPaid, splitMicro } from "@/platform/ledger";
import { billing } from "@/platform/billing";
import { runCallRows, runsWithUnsettledCalls, type RunCallMoney } from "@/platform/model-usage";
import { platform } from "@/lib/platform";
import { executionTries, runListMeter, type RunRecord } from "@/lib/store";

/** A run's own line must be this old before it reads as final: its calls
 *  were all opened before the run ended, so by then every one of them is in
 *  the first pending read. What is left is the instant between settlement
 *  claiming calls and writing their line (or a crash there, which its
 *  recovery pass charges within minutes): the next read corrects the flag,
 *  and no money is lost either way. */
const FINAL_AFTER_MS = 60_000;

export interface RunCharges {
  /** runId → USD charged (positive), for every run with its own line: wallet
   *  and plan credit, its own line and its model calls' lines. */
  usd: Map<string, number>;
  /** runId → the part of `usd` a plan's credit paid. */
  covered: Map<string, number>;
  /** runId → the ledger's split of the run line's wallet charge by agent. */
  agents: Map<string, Record<string, number>>;
  /** runId → its model calls' lines (wallet + plan): split by who made the calls. */
  usage: Map<string, number>;
  /** runId → the rest of `usd` that `agents` does not split (plan credit on
   *  the run line, or a run line without a split). */
  unsplit: Map<string, number>;
  /** Runs with their own line that still have a model call to settle. */
  pending: Set<string>;
  /** FOL-660: runId → its finished calls at the door (model_usage), for
   *  the runs `runCharges` was asked to read them for, and could. */
  calls: Map<string, RunCallMoney[]>;
  /** The door's rows for exactly this record object, or undefined: rows are
   *  used only with the full record they were read for, never a summary of
   *  the same run (which lacks whose key each step ran on). */
  callsOf(r: RunRecord): RunCallMoney[] | undefined;
  /** FOL-660: runId → its own kind "run" line (wallet + plan), and its
   *  "usage" lines each with the settlement key that names its calls. */
  ownLine: Map<string, number>;
  usageLines: Map<string, { key: string | null; wallet: number; plan: number }[]>;
  /** FOL-713 B3b-4: runId → the step executions a change of the plan's
   *  credit booked on lines of their own (`run:<id>:exec:<executionId>`),
   *  each with its charge and the agent its line names — the run's money,
   *  as its own line is, never a model call's. */
  execLines: Map<string, { execution: string; usd: number; plan: number; agents: Record<string, number> }[]>;
  /** One run's whole charge split by agent: settled, or its estimate split
   *  the way the ledger will (observe.ts reads it). */
  agentsOf(r: RunRecord): Record<string, number>;
  /** One run's list price until it settles, its gateway tokens included:
   *  read from the door's own rows when they were read for it (FOL-660),
   *  else from what its steps reported. */
  estimate(r: RunRecord): number;
  /** FOL-660: each step's money, index-aligned with r.steps (stepMoney). */
  stepsOf(r: RunRecord): StepMoney[];
  /** One run's money and whether it is final, as runCharge / runSettled. */
  chargeOf(r: RunRecord): { usd: number; settled: boolean };
}

const pos = (n: unknown) => (typeof n === "number" && n > 0 ? n : 0);
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** A step's tokens the model gateway metered (foldrun's models): billed by
 *  the gateway's own line, so not in runMeter's price. */
export function gatewayTokenCost(s: RunRecord["steps"][number]): number {
  const tries = s.tries ?? [];
  if (tries.some((t) => t.supply || t.meteredAtDoor)) return tries.reduce((n, t) => n + (t.meteredAtDoor || t.supply === "foldrun" ? pos(t.costUsd) : 0), 0);
  return s.meteredAtDoor || s.supply === "foldrun" ? pos(s.costUsd) : 0;
}

/** One step's money (FOL-660): its part of the run's estimate, and of its
 *  charge once settled (null until then). */
export interface StepMoney {
  estimatedUsd: number;
  chargedUsd: number | null;
}

/** What one finished door call is charged: its cost at the margin it was
 *  held at, or for a row from before margins were kept, the margin now. */
function rowCharge(r: Pick<RunCallMoney, "costUsd" | "margin">): number {
  return r.margin !== null ? r.costUsd * r.margin : billing().modelChargeOf?.(r.costUsd) ?? r.costUsd;
}

/** The run's own line at list price, priced on the meter settlement
 *  charges (core runListMeter, platform settle.ts): compute, traffic, and
 *  tokens of any attempt the door did not meter. No waiver: a list price. */
function runLineList(r: RunRecord): number {
  return billing().price(runListMeter(r), null, r.pricing ?? null).totalUsd;
}

/** Each row's step position, by the step's meter id (FOL-660). A meter id
 *  two steps carry (a copied record) names no step; a row with none (a
 *  row from before, a call outside a step) names none either. */
function rowSteps(r: RunRecord, rows: RunCallMoney[]): (number | null)[] {
  const at = new Map<string, number | null>();
  r.steps.forEach((s, i) => {
    if (!s.meterId) return;
    at.set(s.meterId, at.has(s.meterId) ? null : i);
  });
  return rows.map((x) => (x.meter ? at.get(x.meter) ?? null : null));
}

/** The door's part of a run's money, per step and in all (FOL-660), in
 *  whole micro-dollars so the steps never sum past the run (Codex r3).
 *  A step the door named on its rows (`meter`) is its rows: every finished
 *  call of every attempt, the one in flight included, each at the margin it
 *  was held at — distinct calls add, none is counted twice. A step with no
 *  named row (a run from before the door named steps, or a step that made
 *  no door call) is what it reported at its attempts' ends. Rows naming no
 *  step add only what those steps' reports do not already hold; that part
 *  is tied to no step (`unattributed`). A call still streaming is in
 *  neither: what is shown counts what has ended. */
function doorParts(r: RunRecord, rows: RunCallMoney[]): { perStep: number[]; total: number } {
  const steps = r.steps ?? [];
  const where = rowSteps(r, rows);
  const fromRows = steps.map(() => 0);
  const named = steps.map(() => false);
  let unnamed = 0;
  rows.forEach((x, j) => {
    const i = where[j];
    if (i !== null && i !== undefined) {
      fromRows[i] += rowCharge(x);
      named[i] = true;
    } else unnamed += rowCharge(x);
  });
  const raw = steps.map((s, i) => {
    if (named[i]) return fromRows[i];
    const g = s.carriedFrom ? 0 : gatewayTokenCost(s);
    return g > 0 ? billing().modelChargeOf?.(g) ?? g : 0;
  });
  const reportedUnnamed = raw.reduce((n, v, i) => n + (named[i] ? 0 : v), 0);
  const unattributed = Math.max(0, unnamed - reportedUnnamed);
  const total = r6(raw.reduce((a, b) => a + b, 0) + unattributed);
  const parts = splitMicro(total, [...raw, unattributed]);
  return { perStep: parts.slice(0, steps.length), total };
}

/** What the gateway's tokens will be charged at: the price list × the margin. */
function gatewayCharge(r: RunRecord): number {
  const cost = (r.steps ?? []).reduce((n, s) => n + (s.carriedFrom || s.reusedFrom ? 0 : gatewayTokenCost(s)), 0);
  if (!(cost > 0)) return 0;
  return billing().modelChargeOf?.(cost) ?? cost;
}

/** `charge` split by agent: the gateway's part by each agent's own gateway
 *  tokens, the rest the way the ledger splits a run line. */
function splitByAgent(r: RunRecord, charge: number, gateway: number): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (k: string, n: number) => { if (n !== 0) out[k] = (out[k] ?? 0) + n; };
  const steps = r.steps ?? [];
  const byAgent = new Map<string, number>();
  for (const s of steps) if (!s.carriedFrom && !s.reusedFrom) byAgent.set(s.agent, (byAgent.get(s.agent) ?? 0) + gatewayTokenCost(s));
  const tokens = [...byAgent.values()].reduce((a, b) => a + b, 0);
  const g = Math.min(charge, gateway);
  if (g > 0 && tokens > 0) for (const [a, n] of byAgent) if (n > 0) add(a, (g * n) / tokens);
  const rest = tokens > 0 ? charge - g : charge;
  if (rest > 0) {
    const split = attributeToAgents(steps, rest, r.pricing ?? null);
    const sum = Object.values(split).reduce((a, b) => a + b, 0);
    const names = Object.keys(split);
    for (const [a, n] of Object.entries(split)) add(a, n);
    // Rounded per agent by the ledger: the difference to the largest share, so the parts sum to the charge.
    const largest = names.sort((x, y) => split[y] - split[x])[0];
    if (largest && rest !== sum) add(largest, rest - sum);
  }
  return out;
}

/** `opts.calls`: the runs whose door calls to read (FOL-660), each a FULL
 *  record — never a list's summary, which drops the fields that say whose
 *  key a step ran on, so its meter would count the door's tokens again. */
export async function runCharges(tenant: string, opts: { calls?: RunRecord[] } = {}): Promise<RunCharges> {
  const usd = new Map<string, number>(), covered = new Map<string, number>(), unsplit = new Map<string, number>(), usage = new Map<string, number>();
  const agents = new Map<string, Record<string, number>>();
  const calls = new Map<string, RunCallMoney[]>();
  const ownLine = new Map<string, number>();
  const usageLines = new Map<string, { key: string | null; wallet: number; plan: number }[]>();
  const execLines = new Map<string, { execution: string; usd: number; plan: number; agents: Record<string, number> }[]>();
  let pending = new Set<string>();
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  try {
    // Read before and after the ledger, and kept if either says so: a
    // settlement landing between the reads, or a call opened between them,
    // leaves the run pending one read longer, never final without its line.
    const before = await runsWithUnsettledCalls(tenant);
    const firstRead = Date.now();
    const young = new Set<string>();
    const lines = new Map<string, { wallet: number; plan: number }>();
    const book = await readLedger(tenant);
    // Written between a period's end and its renewal: what the renewed plan
    // then paid is its part, given back to the wallet.
    const gaveBack = renewalPaid(book);
    for (const e of book) {
      if (typeof e.runId !== "string") continue;
      // Historical draws include the plan portion in the line’s charge.
      const historicalDraw = e.split?.coveredUsd === undefined && e.draw ? pos(e.draw.plan) : 0;
      const wallet = pos(-e.usd) - historicalDraw, plan = pos(e.split?.coveredUsd) + historicalDraw, back = gaveBack.get(e) ?? 0;
      if (e.kind === "run") {
        add(ownLine, e.runId, wallet + plan);
        add(usd, e.runId, wallet + plan);
        add(covered, e.runId, plan + back);
        // The ledger split the wallet part by agent; a line without a split leaves it all to be split at read.
        if (e.agents) agents.set(e.runId, e.agents);
        if (!((Date.parse(e.landedAt ?? e.t) || 0) <= firstRead - FINAL_AFTER_MS)) young.add(e.runId);
        // The agents of a historical line, and of one a period's credits paid, split its whole charge.
        const inAgents = e.agents ? wallet + historicalDraw + periodPaidUsd(e) : 0;
        add(unsplit, e.runId, wallet + plan - inAgents);
      } else if (e.kind === "adjustment" && e.reason === "usage" && typeof e.key === "string" && e.key.startsWith(`run:${e.runId}:exec:`)) {
        // A step execution a boundary booked before the run's own line
        // (FOL-713 B3b-4): the run's own money, by the agent its line names.
        const per = execLines.get(e.runId) ?? [];
        per.push({ execution: e.key.slice(`run:${e.runId}:exec:`.length), usd: wallet + plan, plan: plan + back, agents: { ...(e.agents ?? {}) } });
        execLines.set(e.runId, per);
      } else if (e.kind === "adjustment" && e.reason === "usage") {
        const u = lines.get(e.runId) ?? { wallet: 0, plan: 0 };
        u.wallet += wallet - back; u.plan += plan + back;
        lines.set(e.runId, u);
        const per = usageLines.get(e.runId) ?? [];
        per.push({ key: typeof e.key === "string" ? e.key : null, wallet, plan });
        usageLines.set(e.runId, per);
      }
    }
    // Model lines count once the run has its own line: before that the run
    // reads at its estimate, which holds its gateway tokens.
    for (const [id, u] of lines) {
      if (!usd.has(id)) continue;
      add(usd, id, u.wallet + u.plan);
      add(covered, id, u.plan);
      add(usage, id, u.wallet + u.plan);
    }
    // Booked executions count once the run has its own line too (before
    // that the run reads at its estimate, which holds their work).
    for (const [id, xs] of execLines) {
      if (!usd.has(id)) continue;
      for (const x of xs) {
        add(usd, id, x.usd);
        add(covered, id, x.plan);
      }
    }
    for (const m of [usd, covered, unsplit, usage]) for (const [id, n] of m) m.set(id, r6(n));
    pending = new Set([...before, ...young, ...(await runsWithUnsettledCalls(tenant))]);
  } catch (err) {
    // An unreadable ledger is not a page error: every run reads as estimated.
    opsError("billing.run_charges_failed", err, { tenant });
    usd.clear();
  }
  // The door's own rows for the runs asked about (FOL-660): what it
  // metered call by call, every attempt's, the one still going included.
  // A store that cannot be read leaves the run on its steps' own figures.
  if (opts.calls?.length) {
    try {
      const want = opts.calls.map((r) => r.id);
      for (const id of want) calls.set(id, []);
      for (const row of await runCallRows(tenant, want)) calls.get(row.runId)?.push(row);
    } catch (err) {
      opsError("billing.run_calls_failed", err, { tenant });
      calls.clear();
    }
  }
  // With the door's rows: the run line at list price plus every finished
  // call at its own charge — a second model's spend is one of those rows,
  // so sideCostUsd is not added again. Without them: what it was before.
  const full = new WeakSet<object>(opts.calls ?? []);
  const callsOf = (r: RunRecord) => (full.has(r) ? calls.get(r.id) : undefined);
  const estimate = (r: RunRecord) => {
    const rows = callsOf(r);
    if (!rows) return r6(platform.runSpend(r) + gatewayCharge(r));
    // Each half in whole micro-dollars, as the steps split them.
    return r6(r6(runLineList(r)) + doorParts(r, rows).total);
  };
  const stepsOf = (r: RunRecord): StepMoney[] => stepMoneyOf(r, out);
  const out: RunCharges = {
    usd, covered, agents, usage, unsplit, pending, calls, callsOf, ownLine, usageLines, execLines, estimate, stepsOf,
    agentsOf: (r) => {
      // Until it settles, the figure runCharge shows, split the way the ledger will.
      if (!runSettled(r, out)) return splitByAgent(r, runCharge(r, out), gatewayCharge(r));
      // The ledger's split of the run line, then the model lines by who made
      // the calls (their actual amount, not an estimate), then the rest.
      const split = { ...(agents.get(r.id) ?? {}) };
      // Each booked execution to the agent its line names (FOL-713 B3b-4).
      for (const x of execLines.get(r.id) ?? []) for (const [a, n] of Object.entries(x.agents)) split[a] = r6((split[a] ?? 0) + n);
      const models = usage.get(r.id) ?? 0, rest = unsplit.get(r.id) ?? 0;
      if (models + rest > 0) for (const [a, n] of Object.entries(splitByAgent(r, models + rest, models))) split[a] = (split[a] ?? 0) + n;
      return split;
    },
    chargeOf: (r) => ({ usd: runCharge(r, out), settled: runSettled(r, out) }),
  };
  return out;
}

/** Read each original payer's ledger once for a list, before redacting the runs. */
export async function runChargesFor(tenant: string, runs: readonly { id: string; billingOrigin?: string }[]) {
  const groups = new Map<string, string[]>();
  for (const run of runs) {
    const origin = run.billingOrigin ?? tenant;
    const ids = groups.get(origin) ?? [];
    ids.push(run.id);
    groups.set(origin, ids);
  }
  const charges = new Map<string, RunCharges>();
  await Promise.all([...groups].map(async ([origin, ids]) => {
    const ledger = await runCharges(origin);
    for (const id of ids) charges.set(id, ledger);
  }));
  return (run: { id: string }) => charges.get(run.id);
}

/** Each step's money (FOL-660), index-aligned with r.steps.
 *
 *  Estimate: the step's door calls (doorParts: its finished rows, or what
 *  it reported when the door named none of them to it), plus its
 *  part of the run line's list price by the ledger's step weights.
 *  Charge (settled runs only): its part of each posted line — a usage
 *  line's wallet part over all that line's uncovered calls and its plan
 *  part over all its covered calls (two denominators: a waived line gives
 *  0, a mixed line gives each kind its whole part), and the run line by the
 *  step weights. A call tied to no step keeps its share off every step, so
 *  the steps sum to the run's charge less that. Without the door's rows,
 *  the steps' own reported gateway tokens stand in for the estimate; the
 *  usage lines are then tied to no step (which step made a waived or a
 *  tool-only call is not known), only the run line is split (Codex r3). */
export function stepMoneyOf(r: RunRecord, charges: RunCharges): StepMoney[] {
  const steps = r.steps ?? [];
  const rows = charges.callsOf(r);
  const est = steps.map(() => 0);
  const charged = steps.map(() => 0);
  const settled = runSettled(r, charges);
  // FOL-713 B3b-4: a booked execution's line goes to the step that ran it;
  // the run's own line is split over the steps it still charges (a step
  // whose every execution here was booked is charged on those lines alone).
  const booked = charges.execLines.get(r.id) ?? [];
  const bookedIds = new Set(booked.map((x) => x.execution));
  const ranHere = (s: RunRecord["steps"][number]) => (s.executionsHere?.length ? s.executionsHere : s.executionId ? [s.executionId] : []);
  // Each step weighed by what the final line charges of it: its rows of
  // executions no boundary booked (a loop step may have both; Codex on
  // B3b-4a, r1). A step with no tagged rows weighs as before.
  const ownSteps = steps.map((s0) => {
    // Its rows and any go a dead worker saved but never wrote as one (FOL-713 B3b-4).
    const s = { ...s0, tries: executionTries(s0) };
    // A step that ran (its rows, or saved goes) weighs whatever its status now (a later loop cycle skipped it).
    if (s.tries.length && s.status !== "completed" && s.status !== "failed") s.status = "failed";
    const tagged = (s.tries ?? []).some((t) => t.execution);
    if (!tagged) return bookedIds.size && ranHere(s).length && ranHere(s).every((x) => bookedIds.has(x)) ? { ...s, status: "skipped" as const } : s;
    // This run's own executions only (a carried step keeps its source run's
    // ids until it runs again here: executionRun says whose they are).
    const here = s.executionRun === r.id ? ranHere(s) : [];
    // (A row from before the field, on a step not carried: this run's work.)
    const left = (s.tries ?? []).filter((t) => (t.execution ? here.includes(t.execution) && !bookedIds.has(t.execution) : !s.carriedFrom));
    if (!left.length) return { ...s, status: "skipped" as const };
    const sum = (k: "costUsd" | "computeSecs") => left.reduce((n, t) => n + (t[k] ?? 0), 0);
    return { ...s, carriedFrom: undefined, tries: left, costUsd: sum("costUsd"), computeSecs: sum("computeSecs") };
  });
  const chargeBooked = () => {
    for (const x of booked) {
      const i = steps.findIndex((s) => !s.subagentOf && ranHere(s).includes(x.execution));
      if (i >= 0) charged[i] += x.usd;
    }
  };
  if (rows) {
    const where = rowSteps(r, rows);
    attributeToSteps(steps, runLineList(r), r.pricing ?? null).forEach((n, i) => (est[i] += n));
    doorParts(r, rows).perStep.forEach((n, i) => (est[i] += n));
    if (settled) {
      attributeToSteps(ownSteps, charges.ownLine.get(r.id) ?? 0, r.pricing ?? null).forEach((n, i) => (charged[i] += n));
      chargeBooked();
      for (const line of charges.usageLines.get(r.id) ?? []) {
        if (!line.key) continue;
        const mine = rows.map((x, j) => ({ x, i: where[j] })).filter((p) => p.x.settledKey === line.key);
        for (const [part, kind] of [[line.wallet, false], [line.plan, true]] as const) {
          const group = mine.filter((p) => p.x.covered === kind);
          splitMicro(part, group.map((p) => rowCharge(p.x))).forEach((n, k) => {
            const i = group[k].i;
            if (i !== null && i !== undefined) charged[i] += n;
          });
        }
      }
    }
  } else {
    // The steps' own figures: the run's estimate without the door's rows.
    attributeToSteps(steps, platform.runSpend(r), r.pricing ?? null).forEach((n, i) => (est[i] += n));
    // The run's gateway charge, priced once on the total as the run's figure
    // is, then split by each step's reported tokens (Codex r4).
    splitMicro(gatewayCharge(r), steps.map((s) => (s.carriedFrom ? 0 : gatewayTokenCost(s)))).forEach((n, i) => (est[i] += n));
    if (settled) {
      attributeToSteps(ownSteps, charges.ownLine.get(r.id) ?? 0, r.pricing ?? null).forEach((n, i) => (charged[i] += n));
      chargeBooked();
    }
  }
  return steps.map((_, i) => ({ estimatedUsd: r6(est[i]), chargedUsd: settled ? r6(charged[i]) : null }));
}

/** Whether a run's charge is final: its own line is written and none of
 *  its model calls is left to settle (FOL-635). A line under a minute old
 *  is not final yet (FINAL_AFTER_MS). */
export function runSettled(r: { id: string }, charges?: RunCharges): boolean {
  return !!charges?.usd.has(r.id) && !charges.pending.has(r.id);
}

/** One run's money as the API answers it (FOL-157): what the ledger charged
 *  (null until it settles — the worker settles a run as it ends, its model
 *  calls within minutes, and an hourly pass retries one that failed to),
 *  what it costs at the list price meanwhile, which of the two is final, and
 *  how much of the charge a plan's credit paid (FOL-635). */
export async function runMoney(tenant: string, r: RunRecord, charges?: RunCharges): Promise<{ chargedUsd: number | null; coveredUsd: number | null; estimatedUsd: number; settled: boolean }> {
  charges ??= await runCharges(r.billingOrigin ?? tenant, { calls: [r] });
  const settled = runSettled(r, charges);
  return {
    chargedUsd: settled ? charges.usd.get(r.id) ?? null : null,
    coveredUsd: settled ? charges.covered.get(r.id) ?? 0 : null,
    estimatedUsd: charges.estimate(r),
    settled,
  };
}

/** One run's money and each step's (FOL-658), from one read of the ledger
 *  and the door's rows: the run route answers both. */
export async function runMoneyWithSteps(tenant: string, r: RunRecord): Promise<{ money: Awaited<ReturnType<typeof runMoney>>; steps: StepMoney[] }> {
  const charges = await runCharges(r.billingOrigin ?? tenant, { calls: [r] });
  return { money: await runMoney(tenant, r, charges), steps: charges.stepsOf(r) };
}

/** A run's money: charged once settled; until then its list price, or what
 *  the ledger already holds if that is more. */
export function runCharge(r: RunRecord, charges?: RunCharges): number {
  if (!charges) return platform.runSpend(r) + gatewayCharge(r);
  const held = charges.usd.get(r.id);
  if (held !== undefined && runSettled(r, charges)) return held;
  return Math.max(held ?? 0, charges.estimate(r));
}

/** One agent's part of a run's money, summing to runCharge once settled. */
export function agentCharge(r: RunRecord, agent: string, charges?: RunCharges): number {
  if (!charges) return splitByAgent(r, runCharge(r), gatewayCharge(r))[agent] ?? 0;
  return charges.agentsOf(r)[agent] ?? 0;
}
