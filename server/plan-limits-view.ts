// What GET /v1/organization/limits answers, and what the dashboard's Plan page
// shows (FOL-713 step 6): one reader for both, so they never disagree.

import { listApiKeys } from "@/server/auth";
import { databaseEnabled } from "@/platform/db";
import { liveKeyCountDb } from "@/platform/api-keys-db";
import { accountsOwnedBy, listMembers } from "@/server/users";
import { projectNames } from "@/server/workspace-cap";
import { flowCounts } from "@/server/workspace-policy";
import { runningWorkCounts } from "@/platform/queue";
import { computeInUse } from "@/platform/limits";
import { runningBrowseCount } from "@/platform/browse-jobs";
import { customerTrackingStatus, trackedCount } from "@/platform/tracked-customers";
import { billing } from "@/platform/billing";
import { PLAN_LIMITS, PLAN_TIERS, allowedOf, largestCount, planLimitsView, type PlanLimitKind, type PlanLimitName, type PlanLimitValue, type PlanTier } from "@/platform/plan-limits";

export interface LimitRow {
  name: PlanLimitName;
  kind: PlanLimitKind;
  per: "person" | "account";
  /** The account's figure; null: not set (limits off). */
  allowed: PlanLimitValue;
  /** What it holds now, a whole number (an amount rounded up); null where the caller may not see the whole account. */
  used: number | null;
  /** An amount's exact value (vCPU or GiB may be fractional); `used` beside it stays whole for callers that read it as one. */
  usedAmount?: number | null;
  /** Past it, new work waits for room; nothing is refused (slice 2). */
  waits?: true;
  /** What an amount is measured in (slice 3; slice 4's run length in minutes). */
  unit?: "vCPU" | "GiB" | "minutes" | "×" | "GB" | "days";
  /** Shown only, never enforced (slice 6, owner 5 Dec 2026): what the plan
   *  keeps at least. */
  display?: true;
  /** End customers (slice 1b): recorded only, or refused past the figure
   *  for a NEW id; since when; and whether a missing beat reset the marker. */
  trustLevel?: import("@/platform/billing").TrustLevel;
  phase?: "record-only" | "enforced";
  recordingFrom?: string | null;
  enforcedFrom?: string | null;
  reset?: true;
}

export interface LimitsBody {
  on: boolean;
  plan: PlanTier | null;
  exempt?: true;
  problem?: string;
  limits: LimitRow[];
  /** Ultra's column only while it is on sale or this organization's. */
  plans: (Record<Exclude<PlanTier, "ultra">, Record<PlanLimitName, PlanLimitValue>> & Partial<Record<"ultra", Record<PlanLimitName, PlanLimitValue>>>) | null;
  forSale: string[];
}

/** Who is asking: a person (their own accounts owned) or a key, and the
 *  projects they may open (null: all, so the account's counts too). */
export interface LimitsViewer {
  kind: "user" | "key";
  id: string;
  workspaces: string[] | null;
}

async function usedOf(tenant: string, viewer: LimitsViewer, owned: string[] | null): Promise<Record<PlanLimitName, number | null>> {
  const wide = viewer.workspaces === null;
  const flows = wide ? flowCounts(tenant) : null;
  const now = Date.now();
  const all = wide ? await listApiKeys(tenant) : [];
  const live = (k: (typeof all)[number]) => !k.revokedAt && !(k.expiresAt && Date.parse(k.expiresAt) <= now);
  // As the plan counts them (api-keys-db.ts liveKeyCountDb): a rotation's
  // predecessor counts only once its replacement is gone.
  const byId = new Map(all.map((k) => [k.id, k]));
  const liveLater = (k: (typeof all)[number]): boolean => {
    for (let id = k.replacedBy, n = 0; id && n < 64; n++) {
      const r = byId.get(id);
      if (!r) return false;
      if (live(r)) return true;
      id = r.replacedBy;
    }
    return false;
  };
  // With a database, the very count admission uses (Codex code r4 #2).
  const work = wide ? await runningWorkCounts(tenant) : null;
  const held = wide ? computeInUse(tenant) : null;
  const liveKeys = !wide ? null : databaseEnabled() ? await liveKeyCountDb(tenant) : all.filter((k) => live(k) && k.origin !== "cli-login" && !liveLater(k)).length;
  return {
    teams_owned: owned ? owned.length : null,
    members: wide ? (await listMembers(tenant)).length : null,
    projects: wide ? (await projectNames(tenant)).size : null,
    api_keys: liveKeys,
    scheduled_flows: flows ? flows.scheduled : null,
    schedule_min_minutes: null,
    a2a_publish: flows ? flows.published : null,
    runs_at_once: work ? work.runs : null,
    koder_sessions_at_once: work ? work.codeTurns : null,
    browsers_at_once: wide ? await runningBrowseCount(tenant) : null,
    compute_vcpu: held ? held.vcpu : null,
    compute_memory_gib: held ? held.memGiB : null,
    sandbox_vcpu: null,
    sandbox_memory_gib: null,
    // Slice 4: a run's own length is on its run page; the lane is a setting.
    run_minutes: null,
    fast_lane: null,
    // Slice 5: a rate, not a count; the API page shows the minute's numbers.
    api_rate: null,
    // Slice 8: what is stored is on the Usage page, past the figure charged.
    storage_gb: null,
    // Slice 7: a switch on the plan; nothing to count.
    fable_models: null,
    // Slice 1b: the live tracked ids, the account's whole count.
    end_customers: wide ? await trackedCount(tenant) : null,
    // Slice 6: shown only, nothing to count.
    history_days: null,
    audit_days: null,
  };
}

/** The account's limits as every surface shows them. */
export async function limitsBody(tenant: string, viewer: LimitsViewer): Promise<LimitsBody> {
  const view = await planLimitsView(tenant);
  if (!view) return { on: false, plan: null, limits: [], plans: null, forSale: [] };
  // A person (a `foldrun login` key arrives as one: the route resolves it
  // with cliLoginPerson, its stay checked; Codex code r2 #8).
  const owned = viewer.kind === "user" ? await accountsOwnedBy(viewer.id) : null;
  const used = await usedOf(tenant, viewer, owned);
  const on = view.on && !view.exempt;
  // A person's accounts owned: the largest figure among the plans of the
  // accounts they OWN decides, as a transfer reads it (Codex code r1 #11, r2
  // #5); with none owned, this account's. A plan that cannot be read fails
  // the answer (503), never a smaller figure (r2 #6).
  const teamsAllowed = async (): Promise<PlanLimitValue> => {
    if (!on) return null;
    if (!owned || !owned.length) return allowedOf(view, "teams_owned");
    const answers = await Promise.all(owned.map((a) => (a === tenant ? Promise.resolve(view) : planLimitsView(a))));
    return largestCount(answers.map((o) => (o && o.on && !o.exempt ? o.table[o.tier].teams_owned : null)));
  };
  const teams = await teamsAllowed();
  // Fable (slice 7) on this account is what the gateway and the plan's
  // credit read: the live plan's figure (billing().fableIncluded), not the
  // column a plan renewing in its grace holds the other limits to — it
  // gives no allowance in those days (Codex s7 r1 #5).
  // An overlay without the hook (mid-rollout) is read as the gateway reads
  // it: left out (Codex s7 r2 #3).
  const fable = on ? (billing().fableIncluded ? await billing().fableIncluded!(tenant) : false) : null;
  // End customers (slice 1b): where tracking stands, said beside the row.
  const status = await customerTrackingStatus(tenant);
  const trust = await billing().trustLimits?.(tenant);
  const customersRow = { phase: status.phase, recordingFrom: status.recordingFrom, enforcedFrom: status.enforcedFrom, ...(status.reset ? { reset: true as const } : {}) };
  const plans = Object.fromEntries(PLAN_TIERS.filter((t) => t !== "ultra" || view.tier === t || view.forSale.includes(t)).map((t) => [t, Object.fromEntries(PLAN_LIMITS.map((d) => [d.name, view.on ? view.table[t][d.name] : null]))])) as LimitsBody["plans"];
  return {
    on,
    plan: view.exempt ? null : view.tier,
    ...(view.exempt && view.on ? { exempt: true as const } : {}),
    ...(view.problem ? { problem: view.problem } : {}),
    limits: PLAN_LIMITS.map((d) => ({
      name: d.name,
      kind: d.kind,
      per: d.per,
      ...(trust && (d.name === "end_customers" || d.name === "history_days" || d.name === "audit_days") ? { trustLevel: trust.level } : {}),
      allowed: d.name === "end_customers" || d.name === "history_days" || d.name === "audit_days" ? trust?.[d.name] ?? null : !on ? null : d.name === "teams_owned" ? teams : d.name === "fable_models" ? fable : allowedOf(view, d.name),
      used: d.kind === "amount" && used[d.name] !== null ? Math.ceil((used[d.name] as number) - 1e-9) : used[d.name],
      ...(d.kind === "amount" ? { usedAmount: used[d.name] } : {}),
      ...(d.waits ? { waits: true as const } : {}),
      ...(d.unit ? { unit: d.unit } : {}),
      ...(d.display ? { display: true as const } : {}),
      ...(d.name === "end_customers" ? customersRow : {}),
    })),
    plans,
    forSale: view.forSale,
  };
}

/** Is a row over its figure (an account that moved down)? */
export function overLimit(r: LimitRow): boolean {
  if (r.used === null || r.allowed === null || r.allowed === "unlimited") return false;
  if (r.kind === "switch") return r.allowed === false && r.used > 0;
  return (r.kind === "count" || r.kind === "amount") && typeof r.allowed === "number" && (r.kind === "amount" ? (r.usedAmount ?? r.used) : r.used) > r.allowed;
}
