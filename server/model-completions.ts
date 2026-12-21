// The editor's model choices follow the supply that will run the step.

import { localizedModel } from "@/components/model-key-status";
import { availableCatalogueModels, foldrunModelsView, onSubscriptionNow, type FoldrunModelsView } from "@/platform/model-choice";
import { CLAUDE_FAMILIES } from "@/lib/model-names";
import { SUPPLY_TITLES, supplyFamilyModels } from "@/lib/model-supply";
import { catalogCompletions, gatewayCompletions, readCatalog } from "@/lib/catalog";
import { platform } from "@/lib/platform";
import { providerPreset } from "@/lib/providers";
import { parseProvider } from "@/lib/store";
import { accountModelSupply, describeAccountModel } from "@/server/account-model";

/** A runnable model's price per million tokens in and out and who pays. */
export interface ModelFacts {
  walletSupply?: FoldrunModelsView["catalog"][number]["walletSupply"];
  in: string;
  out: string;
  payer: "plan" | "topups";
  state: "ok";
}

/** A price as it is, never rounded to nothing: $0.004 stays $0.004. */
export function usd(v: number): string {
  return `$${Number(v.toFixed(v > 0 && v < 0.01 ? 6 : 2))}`;
}

export type ModelCompletion = { id: string; hint: string; facts: ModelFacts };

/** Model family choices when the supply has no catalogue IDs to show. */
export function familyCompletions(hint = "Anthropic · model family"): { id: (typeof CLAUDE_FAMILIES)[number]; hint: string; family: true }[] {
  return CLAUDE_FAMILIES.map((f) => ({ id: f, hint, family: true as const }));
}

/** One completion per catalogue model: its `provider/model` name as a step
 *  writes it, with the provider, price and payer in the hint. */
export function modelCompletions(view: FoldrunModelsView): ModelCompletion[] {
  return availableCatalogueModels(view, "steps").map((m) => {
    const facts: ModelFacts = {
      ...(m.walletSupply ? { walletSupply: m.walletSupply } : {}),
      in: usd(m.inputPerMTok),
      out: usd(m.outputPerMTok),
      payer: m.covered ? "plan" : "topups",
      state: "ok",
    };
    return { id: m.id, hint: `${m.providerTitle} · ${facts.in}/${facts.out} per MTok · ${m.payer ?? (facts.payer === "plan" ? "plan credit" : "credits")}`, facts };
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
  if (supply === "platform" || supply === "foldrun" || supply === "subscription") {
    const base = platform.modelSupply?.(tenant);
    const familyHint = base?.kind === "foldrun"
      ? `${SUPPLY_TITLES[base.provider]} · ${base.via === "login" ? "subscription" : "wallet top-ups"}`
      : supply === "subscription" ? "Anthropic · subscription" : "Anthropic · operator credential · credits";
    const mappings = base?.kind === "foldrun" && base.provider !== "anthropic" ? supplyFamilyModels(base.tiers) : null;
    const families = base?.kind === "refused" ? [] : familyCompletions(familyHint).filter(({ id }) => !mappings || Boolean(mappings[id]));
    if (supply === "platform" && process.env.FOLDRUN_MODEL_DOOR !== "1") return families;
    const catalogue = await (requestCatalogue
      ? requestCatalogue().then(modelCompletions)
      : cachedModelCompletions(tenant, foldrunModelsView)).catch(() => []);
    // Keep translations outside the per-organization catalogue cache.
    return [...catalogue.map(localizedModel), ...families];
  }
  if (supply === "account") {
    const own = describeAccountModel(tenant);
    if (own.baseUrl) return providerModels(own.baseUrl, own.format, [], true);
    if ((own.provider ?? "anthropic") === "anthropic" && own.format === "anthropic") return familyCompletions();
  }
}
