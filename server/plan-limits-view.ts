// What GET /v1/account/limits answers, and what the dashboard's Plan page
// shows (FOL-713 step 6): one reader for both, so they never disagree.

import { listApiKeys } from "@/server/auth";
import { accountsOwnedBy, listMembers } from "@/server/users";
import { projectNames } from "@/server/workspace-cap";
import { flowCounts } from "@/server/workspace-policy";
import { PLAN_LIMITS, PLAN_TIERS, allowedOf, planLimitsView, type PlanLimitKind, type PlanLimitName, type PlanLimitValue, type PlanTier } from "@/platform/plan-limits";

export interface LimitRow {
  name: PlanLimitName;
  kind: PlanLimitKind;
  per: "person" | "account";
  /** The account's figure; null: not set (limits off). */
  allowed: PlanLimitValue;
  /** What it holds now; null where the caller may not see the whole account. */
  used: number | null;
}

export interface LimitsBody {
  on: boolean;
  plan: PlanTier | null;
  exempt?: true;
  problem?: string;
  limits: LimitRow[];
  plans: Record<PlanTier, Record<PlanLimitName, PlanLimitValue>> | null;
  forSale: string[];
}

/** Who is asking: a person (their own accounts owned) or a key, and the
 *  projects they may open (null: all, so the account's counts too). */
export interface LimitsViewer {
  kind: "user" | "key";
  id: string;
  workspaces: string[] | null;
}

async function usedOf(tenant: string, viewer: LimitsViewer): Promise<Record<PlanLimitName, number | null>> {
  const wide = viewer.workspaces === null;
  const flows = wide ? flowCounts(tenant) : null;
  const now = Date.now();
  const liveKeys = wide ? (await listApiKeys(tenant)).filter((k) => !k.revokedAt && !(k.expiresAt && Date.parse(k.expiresAt) <= now) && k.origin !== "cli-login").length : null;
  return {
    teams_owned: viewer.kind === "user" ? await accountsOwnedBy(viewer.id) : null,
    members: wide ? (await listMembers(tenant)).length : null,
    projects: wide ? (await projectNames(tenant)).size : null,
    api_keys: liveKeys,
    scheduled_flows: flows ? flows.scheduled : null,
    schedule_min_minutes: null,
    a2a_publish: flows ? flows.published : null,
  };
}

/** The account's limits as every surface shows them. */
export async function limitsBody(tenant: string, viewer: LimitsViewer): Promise<LimitsBody> {
  const view = await planLimitsView(tenant);
  if (!view) return { on: false, plan: null, limits: [], plans: null, forSale: [] };
  const used = await usedOf(tenant, viewer);
  const on = view.on && !view.exempt;
  const plans = Object.fromEntries(PLAN_TIERS.map((t) => [t, Object.fromEntries(PLAN_LIMITS.map((d) => [d.name, view.on ? view.table[t][d.name] : null]))])) as LimitsBody["plans"];
  return {
    on,
    plan: view.exempt ? null : view.tier,
    ...(view.exempt && view.on ? { exempt: true as const } : {}),
    ...(view.problem ? { problem: view.problem } : {}),
    limits: PLAN_LIMITS.map((d) => ({ name: d.name, kind: d.kind, per: d.per, allowed: on ? allowedOf(view, d.name) : null, used: used[d.name] })),
    plans,
    forSale: view.forSale,
  };
}

/** Is a row over its figure (an account that moved down)? */
export function overLimit(r: LimitRow): boolean {
  if (r.used === null || r.allowed === null || r.allowed === "unlimited") return false;
  if (r.kind === "switch") return r.allowed === false && r.used > 0;
  return r.kind === "count" && typeof r.allowed === "number" && r.used > r.allowed;
}
