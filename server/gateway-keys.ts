// Gateway keys (10 Nov 2026), as the key list shows them: where the gateway
// is, whether this install offers it, and what each gateway key has spent.
// The spend is the platform's own record (model_usage, job `gateway:<id>`,
// open estimates included) — the same sums the gateway door's limits read.

import { databaseEnabled } from "@/platform/db";
import { dayOf, spentByJob, walletSpentByJob } from "@/platform/model-usage";
import { chargeMargin } from "@/platform/model-gateway";
import { providerOfModel } from "@/platform/gateway-door";
import { onSubscriptionNow, ownModelKeysOn } from "@/platform/model-choice";
import { billing } from "@/platform/billing";
import { meterJobOf, modelGrantOf, type GatewayModels } from "@/platform/api-keys-db";
import { addressFor } from "@/server/iran-front";

/** The gateway's address, for ANTHROPIC_BASE_URL: FOLDRUN_GATEWAY_URL, or
 *  null where this install has none (infra routes a host to the door). With
 *  the request, a caller in Iran gets the install's Iran front instead
 *  (FOL-398, server/iran-front.ts). */
export function gatewayUrl(req?: { headers: Headers }): string | null {
  return addressFor(req, process.env.FOLDRUN_GATEWAY_URL?.trim().replace(/\/+$/, "") || null);
}

/** Whether a gateway key may be minted here: the door reads its keys from
 *  the platform's database. */
export const gatewayOffered = (): boolean => databaseEnabled();

/** Whether this account's gateway keys are paid as its plan's (one key,
 *  owner 2 Dec 2026): the account is on its Claude subscription, so a key
 *  that does not serve end customers goes through the login pool with no
 *  dollar limit of its own — the gateway's own test (gateway-door.ts
 *  onPlanKey: accountRoute "login", own keys off), with the plan read now.
 *  An account the operator runs on its own credential is not on it. What
 *  Settings asks and shows follows it: a subscriber is never asked for a
 *  dollar amount (subscription LOCK, 26 Nov 2026). */
export async function gatewayKeysOnPlan(tenant: string): Promise<boolean> {
  if (!gatewayOffered() || ownModelKeysOn()) return false;
  return onSubscriptionNow(tenant).catch(() => false);
}

const TIERS = ["opus", "sonnet", "haiku"] as const;

/**
 * A gateway key's model map (Part A5), checked: an object of the tiers
 * Claude Code names (opus, sonnet, haiku), each a model the gateway serves —
 * `provider/model` or a known prefix — that foldrun's price list prices (a
 * call on it would be refused otherwise). A login key maps to Claude models
 * only: the operator's Claude login pays for nothing else. Null clears it.
 */
export function checkModels(input: unknown, login: boolean, priced = (provider: string, model: string) => Boolean(billing().modelPrice?.(provider, model))): { models: GatewayModels | null } | { error: string } {
  if (input === null) return { models: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "models must be an object: { opus?, sonnet?, haiku? }, each a model such as openai/gpt-6 — or null to clear" };
  const out: GatewayModels = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!(TIERS as readonly string[]).includes(k)) return { error: `models: ${k} is not a tier — opus, sonnet or haiku` };
    if (v === null || v === "") continue;
    if (typeof v !== "string" || v.length > 120) return { error: `models.${k} must be a model name` };
    const r = providerOfModel(v.trim());
    if (!r) return { error: `models.${k}: ${v} names no provider foldrun offers — write anthropic/, openai/, gemini/, deepseek/, kimi/, zai/, qwen/, minimax/ or mimo/ before the model` };
    if (login && r.provider !== "anthropic") return { error: `models.${k}: a login gateway key is for Claude models only` };
    if (!login && !priced(r.provider, r.model)) return { error: `models.${k}: ${v} has no price on foldrun's models — pick a model on the price list (\`foldrun organization model prices\`)` };
    out[k as (typeof TIERS)[number]] = v.trim();
  }
  return { models: Object.keys(out).length ? out : null };
}

export interface GatewaySpend {
  capUsd: number | null;
  dailyUsd: number | null;
  spentUsd: number;
  todayUsd: number;
  /** An account key: what bought credits paid for its calls (FOL-208). */
  walletSpentUsd?: number;
}

/** Each gateway key with what it has spent in all and today (UTC). */
export async function withGatewaySpend<K extends { id: string; tenant: string; purpose?: string; scope?: unknown; gateway?: { capUsd: number | null; dailyUsd: number | null; credential?: "login" | "account"; walletUsd?: number | null; models?: GatewayModels; principal?: string } }>(keys: K[], now = new Date()): Promise<(K | (K & { gateway: GatewaySpend }))[]> {
  const day = dayOf(now);
  return Promise.all(
    keys.map(async (k) => {
      // A login key is not metered: there is no spend to show. An API key
      // with a model grant (one key) shows its spend like a gateway key.
      const grant = modelGrantOf(k as Parameters<typeof modelGrantOf>[0]);
      if (!grant || !k.gateway || k.gateway.credential === "login") return k;
      const job = meterJobOf(k.id, k.gateway);
      // As charged — each call at the margin it was held at — the unit the
      // limits are in. Finished calls only, as the status line shows them: a
      // call in flight is held at its worst case, which is not spent (FOL-588).
      const m = chargeMargin();
      const account = k.gateway.credential === "account";
      const done = { finished: true };
      const [spentUsd, todayUsd, walletSpentUsd] = await Promise.all([spentByJob(k.tenant, job, undefined, m, done), spentByJob(k.tenant, job, day, m, done), account ? walletSpentByJob(k.tenant, job, m, done) : Promise.resolve(0)]);
      // The whole grant (its model map included), plus what it has spent.
      return { ...k, gateway: { ...k.gateway, capUsd: k.gateway.capUsd ?? null, dailyUsd: k.gateway.dailyUsd ?? null, spentUsd, todayUsd, ...(account ? { walletSpentUsd } : {}) } };
    }),
  );
}

/** An account key's wallet budget as sent: a JSON number from 0 to
 *  100000, checked before it is rounded to cents (Codex: -0.001 is refused,
 *  never 0); null for anything else. Create and PATCH read it alike. */
export function walletAmount(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100_000) return null;
  return Math.round(v * 100) / 100;
}
