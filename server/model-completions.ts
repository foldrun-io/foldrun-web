// The editor's model: list from foldrun's own catalogue (owner, 16 Dec 2026:
// every model by its real name, nothing fixed at the top).

import type { FoldrunModelsView } from "@/platform/model-choice";
import { CLAUDE_FAMILIES } from "@/lib/model-names";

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

/** The family names (`fable`, `opus`, `sonnet`, `haiku`): what `model:`
 *  offers where the runner sends them to Claude itself and foldrun's
 *  catalogue is not offered or could not be read (the vocabulary route
 *  decides which teams). The hint promises no version. So the editor never
 *  offers nothing there (16 Dec 2026: an empty list read as "frontmatter is
 *  broken"). */
export function familyCompletions(): { id: string; hint: string; family: true }[] {
  return CLAUDE_FAMILIES.map((f) => ({ id: f, hint: "model family", family: true as const }));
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
