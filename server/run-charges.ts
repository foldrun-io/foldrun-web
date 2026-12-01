// What each run was charged, from the ledger (FOL-54 step 2): the one money
// figure every overview shows. A run the ledger has not settled yet (still
// going, or just finished) is shown at its list price and marked estimated —
// never as the provider's token cost, which is not what anyone is billed.

import { opsError } from "@/lib/ops-log.ts";
import { readLedger, attributeToAgents } from "@/platform/ledger";
import { platform } from "@/lib/platform";
import type { RunRecord } from "@/lib/store";

export interface RunCharges {
  /** runId → USD charged (positive), for every settled run of the account:
   *  its own line and its model calls' lines, wallet and plan credit alike. */
  usd: Map<string, number>;
  /** runId → the ledger's split of the run line's wallet charge by agent. */
  agents: Map<string, Record<string, number>>;
  /** runId → the part of `usd` that `agents` does not split: its model calls
   *  and what a plan covered (split by agent at read, as the ledger would). */
  unsplit: Map<string, number>;
}

/** What one ledger line charged a run: the wallet's part and the plan
 *  credit's part (split.coveredUsd, which is not in `usd`). */
const lineCharge = (e: { usd: number; split?: { coveredUsd?: number } }) => Math.max(0, -e.usd) + Math.max(0, e.split?.coveredUsd ?? 0);

export async function runCharges(tenant: string): Promise<RunCharges> {
  const out: RunCharges = { usd: new Map(), agents: new Map(), unsplit: new Map() };
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  try {
    const usage = new Map<string, number>();
    for (const e of await readLedger(tenant)) {
      if (typeof e.runId !== "string") continue;
      if (e.kind === "run") {
        // A run is settled when its own line is written (FOL-54); the plan's
        // part of it is charged too, only not to the wallet (FOL-635).
        add(out.usd, e.runId, lineCharge(e));
        add(out.unsplit, e.runId, Math.max(0, e.split?.coveredUsd ?? 0));
        if (e.agents) out.agents.set(e.runId, e.agents);
      } else if (e.kind === "adjustment" && e.reason === "usage") {
        // foldrun's models: settled apart, one "usage" line per run every few
        // minutes (model-settle.ts) — part of what the run was charged (FOL-635).
        add(usage, e.runId, lineCharge(e));
      }
    }
    // Model lines count once the run has its own line: before that the run
    // is still estimated at its list price, which already holds its tokens.
    for (const [id, n] of usage) {
      if (!out.usd.has(id)) continue;
      add(out.usd, id, n);
      add(out.unsplit, id, n);
    }
    for (const [id, n] of out.usd) out.usd.set(id, Math.round(n * 1e6) / 1e6);
  } catch (err) {
    // An unreadable ledger is not a page error: every run reads as estimated.
    opsError("billing.run_charges_failed", err, { tenant });
  }
  return out;
}

/** One run's money as the API answers it (FOL-157): what the ledger charged
 *  (null until it settles — the worker settles a run as it ends, and an
 *  hourly pass retries one that failed to), what it costs at the list price
 *  meanwhile, and which of the two is final. */
export async function runMoney(tenant: string, r: RunRecord): Promise<{ chargedUsd: number | null; estimatedUsd: number; settled: boolean }> {
  const charged = (await runCharges(tenant)).usd.get(r.id) ?? null;
  return { chargedUsd: charged, estimatedUsd: platform.runSpend(r), settled: charged !== null };
}

/** A run's money: charged once settled, its list price until then. */
export function runCharge(r: RunRecord, charges?: RunCharges): number {
  return charges?.usd.get(r.id) ?? platform.runSpend(r);
}

/** One agent's part of a run's money: the ledger's split once settled; until
 *  then the run's one list price, split as the ledger will split it (pricing
 *  the agent's steps alone would add the run fee per agent — Codex review). */
export function agentCharge(r: RunRecord, agent: string, charges?: RunCharges): number {
  if (charges?.usd.has(r.id)) {
    const extra = charges.unsplit.get(r.id) ?? 0;
    const rest = extra > 0 ? (attributeToAgents(r.steps, extra)[agent] ?? 0) : 0;
    return (charges.agents.get(r.id)?.[agent] ?? 0) + rest;
  }
  return attributeToAgents(r.steps, platform.runSpend(r))[agent] ?? 0;
}
