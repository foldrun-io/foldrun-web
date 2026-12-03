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
import { readLedger, attributeToAgents } from "@/platform/ledger";
import { billing } from "@/platform/billing";
import { runsWithUnsettledCalls } from "@/platform/model-usage";
import { platform } from "@/lib/platform";
import type { RunRecord } from "@/lib/store";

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
  /** One run's whole charge split by agent: settled, or its estimate split
   *  the way the ledger will (observe.ts reads it). */
  agentsOf(r: RunRecord): Record<string, number>;
  /** One run's list price until it settles, its gateway tokens included. */
  estimate(r: RunRecord): number;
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

export async function runCharges(tenant: string): Promise<RunCharges> {
  const usd = new Map<string, number>(), covered = new Map<string, number>(), unsplit = new Map<string, number>(), usage = new Map<string, number>();
  const agents = new Map<string, Record<string, number>>();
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
    for (const e of await readLedger(tenant)) {
      if (typeof e.runId !== "string") continue;
      const wallet = pos(-e.usd), plan = pos(e.split?.coveredUsd);
      if (e.kind === "run") {
        add(usd, e.runId, wallet + plan);
        add(covered, e.runId, plan);
        // The ledger split the wallet part by agent; a line without a split leaves it all to be split at read.
        if (e.agents) agents.set(e.runId, e.agents);
        if (!((Date.parse(e.t) || 0) <= firstRead - FINAL_AFTER_MS)) young.add(e.runId);
        add(unsplit, e.runId, plan + (e.agents ? 0 : wallet));
      } else if (e.kind === "adjustment" && e.reason === "usage") {
        const u = lines.get(e.runId) ?? { wallet: 0, plan: 0 };
        u.wallet += wallet; u.plan += plan;
        lines.set(e.runId, u);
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
    for (const m of [usd, covered, unsplit, usage]) for (const [id, n] of m) m.set(id, r6(n));
    pending = new Set([...before, ...young, ...(await runsWithUnsettledCalls(tenant))]);
  } catch (err) {
    // An unreadable ledger is not a page error: every run reads as estimated.
    opsError("billing.run_charges_failed", err, { tenant });
    usd.clear();
  }
  const estimate = (r: RunRecord) => r6(platform.runSpend(r) + gatewayCharge(r));
  const out: RunCharges = {
    usd, covered, agents, usage, unsplit, pending, estimate,
    agentsOf: (r) => {
      // Until it settles, the figure runCharge shows, split the way the ledger will.
      if (!runSettled(r, out)) return splitByAgent(r, runCharge(r, out), gatewayCharge(r));
      // The ledger's split of the run line, then the model lines by who made
      // the calls (their actual amount, not an estimate), then the rest.
      const split = { ...(agents.get(r.id) ?? {}) };
      const models = usage.get(r.id) ?? 0, rest = unsplit.get(r.id) ?? 0;
      if (models + rest > 0) for (const [a, n] of Object.entries(splitByAgent(r, models + rest, models))) split[a] = (split[a] ?? 0) + n;
      return split;
    },
    chargeOf: (r) => ({ usd: runCharge(r, out), settled: runSettled(r, out) }),
  };
  return out;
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
export async function runMoney(tenant: string, r: RunRecord): Promise<{ chargedUsd: number | null; coveredUsd: number | null; estimatedUsd: number; settled: boolean }> {
  const charges = await runCharges(tenant);
  const settled = runSettled(r, charges);
  return {
    chargedUsd: settled ? charges.usd.get(r.id) ?? null : null,
    coveredUsd: settled ? charges.covered.get(r.id) ?? 0 : null,
    estimatedUsd: charges.estimate(r),
    settled,
  };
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
