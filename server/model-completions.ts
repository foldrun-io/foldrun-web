// The editor's model: list from foldrun's own catalogue (owner, 16 Dec 2026:
// every model by its real name, nothing fixed at the top).

import { foldrunModelsView, onSubscriptionNow, type FoldrunModelsView } from "@/platform/model-choice";
import { CLAUDE_FAMILIES } from "@/lib/model-names";
import { catalogCompletions, gatewayCompletions, readCatalog } from "@/lib/catalog";
import { platform } from "@/lib/platform";
import { providerPreset } from "@/lib/providers";
import { parseProvider } from "@/lib/store";
import { accountModelSupply, describeAccountModel } from "@/server/account-model";

/** What the dashboard words a model's hint from (messages, never here): its
 *  price per million tokens in and out, who pays, and whether it can run. */
export interface ModelFacts {
  in: string;
  out: string;
  payer: "plan" | "topups";
  state: "ok" | "topup" | "off";
}

/** A price as it is, never rounded to nothing: $0.004 stays $0.004. */
export function usd(v: number): string {
  return `$${Number(v.toFixed(v > 0 && v < 0.01 ? 6 : 2))}`;
}

export type ModelCompletion = { id: string; hint: string; facts: ModelFacts };

/** Model family choices when the supply has no catalogue IDs to show. */
export function familyCompletions(): { id: string; hint: string; family: true }[] {
  return CLAUDE_FAMILIES.map((f) => ({ id: f, hint: "model family", family: true as const }));
}

/** The runner's configured provider/model IDs when the billing catalogue is
 * unavailable. Claude's own supply can also resolve its family aliases. */
export function supplyCompletions(supply: import("@/lib/model-supply").SupplyAnswer | undefined) {
  if (supply?.kind !== "foldrun") return [];
  const ids = [...new Set(Object.values(supply.tiers).filter(Boolean))];
  return ids.length ? ids.map((id) => ({ id: `${supply.provider}/${id}`, hint: supply.provider }))
    : supply.provider === "anthropic" ? familyCompletions() : [];
}

/** One completion per catalogue model: its `provider/model` name as a step
 *  writes it, with the facts the dashboard words in the reader's language
 *  and an English hint for any other client. */
export function modelCompletions(view: FoldrunModelsView): ModelCompletion[] {
  return view.catalog.map((m) => {
    const facts: ModelFacts = {
      in: usd(m.inputPerMTok),
      out: usd(m.outputPerMTok),
      payer: m.covered ? "plan" : "topups",
      // Foldrun's models refused to the whole team (switched off, denied):
      // nothing runs but what its subscription covers (Codex review).
      state: m.available && (!view.refused || m.covered) ? "ok" : m.topUp ? "topup" : "off",
    };
    const tail = facts.state === "topup" ? " · top up to use" : facts.state === "off" ? " · not available now" : "";
    return { id: m.id, hint: `${facts.in}/${facts.out} per MTok · ${facts.payer === "plan" ? "plan credit" : "top-ups"}${tail}`, facts };
  });
}

// The catalogue reads plans and wallets: kept a minute per team, so opening
// editors does not wait on billing each time (Codex review). A top-up shows
// within the minute.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; models: Promise<ModelCompletion[]> }>();

/** Editors opening at once share one read; a failed read is not kept. */
export function cachedModelCompletions(tenant: string, load: (tenant: string) => Promise<FoldrunModelsView>, now = Date.now()): Promise<ModelCompletion[]> {
  const hit = cache.get(tenant);
  if (hit && now - hit.at < CACHE_MS) return hit.models;
  if (cache.size >= 5000) cache.clear();
  const models = load(tenant).then(modelCompletions);
  const entry = { at: now, models };
  cache.set(tenant, entry);
  models.catch(() => {
    if (cache.get(tenant) === entry) cache.delete(tenant);
  });
  return models;
}

export function resetModelCompletionsCacheForTests(): void {
  cache.clear();
}

/** Refresh the plan before either Settings section can choose a model
 *  supply. The sections then share one lazy catalogue read. */
export async function settingsModelCatalogue(tenant: string, load = foldrunModelsView, refresh = onSubscriptionNow): Promise<() => Promise<FoldrunModelsView>> {
  await refresh(tenant);
  let view: Promise<FoldrunModelsView> | undefined;
  return () => view ??= load(tenant).catch((err) => {
    view = undefined;
    throw err;
  });
}

// The account key is never sent by the editor. Only refresh an account
// catalogue known to be public. Project gateways may publish their own list.
async function providerModels(baseUrl: string, format: string | null, mapped: { id: string; hint: string }[], accountKey = false) {
  const base = baseUrl.replace(/\/+$/, "");
  const publicList = base === providerPreset("openrouter")?.baseUrl;
  const anthropic = base === providerPreset("anthropic")?.baseUrl;
  const privateList = anthropic || base === providerPreset("openai")?.baseUrl;
  const names = privateList || (accountKey && !publicList)
    ? catalogCompletions(readCatalog(baseUrl, format))
    : await gatewayCompletions(baseUrl, mapped, format);
  if (names.length) return names;
  if (mapped.length) return mapped;
  return anthropic && format === "anthropic" ? familyCompletions() : [];
}

/** The catalogue of the supply an editor's scope runs on. */
export async function editorModelCompletions(tenant: string, writtenProvider: unknown, requestCatalogue?: () => Promise<FoldrunModelsView>) {
  if (writtenProvider && platform.ownModelKeys?.(tenant) === false) return undefined;
  const provider = parseProvider(writtenProvider);
  if (provider?.baseUrl) {
    const mapped = [...new Set(Object.values(provider.models))].map((id) => ({ id, hint: provider.name ?? "" }));
    return providerModels(provider.baseUrl, provider.format, mapped);
  }

  const supply = accountModelSupply(tenant);
  const catalogue = supply === "foldrun" || supply === "subscription"
    ? await (requestCatalogue
      ? requestCatalogue().then(modelCompletions)
      : cachedModelCompletions(tenant, foldrunModelsView)).catch(() => [])
    : [];
  if (catalogue.length) return catalogue;
  if (supply === "foldrun") return supplyCompletions(platform.modelSupply?.(tenant));
  if (supply === "account") {
    const own = describeAccountModel(tenant);
    if (own.baseUrl) return providerModels(own.baseUrl, own.format, [], true);
    if ((own.provider ?? "anthropic") === "anthropic" && own.format === "anthropic") return familyCompletions();
  }
  if (supply === "platform" || supply === "subscription") return familyCompletions();
}
