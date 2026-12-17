// Everything an editor could suggest for this workspace. Names only — secrets
// are listed by name and never by value, same as the settings page.

import { NextRequest } from "next/server";
import { requireCaller, errorResponse } from "@/server/api";
import { AGENT_LOCAL_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
import { workspaceDir } from "@/lib/store";
import { listStorage, requireWorkspace } from "@/lib/storage";
import { libraryDir } from "@/lib/library";
import { listSecrets } from "@/lib/secrets";
import { projectVocabulary } from "@/lib/project-vocabulary";
import { platform } from "@/lib/platform";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { parseProvider, accountDir } from "@/lib/store";
import { providerPreset } from "@/lib/providers";
import { catalogCompletions, gatewayCompletions, readCatalog } from "@/lib/catalog";
import { foldrunModelsView } from "@/platform/model-choice";
import { cachedModelCompletions, familyCompletions, supplyCompletions } from "@/server/model-completions";
import { accountModelSupply, describeAccountModel } from "@/server/account-model";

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

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    // A name with no workspace is a 404 as on its siblings (30 Oct 2026),
    // not an empty answer that reads as "nothing here".
    requireWorkspace(tenant, workspace);
    const dir = workspaceDir(tenant, workspace);
    // The account library is shared by every workspace: a caller scoped to
    // some of them is not listed its tools, scripts, skills or types — the
    // library routes need every workspace (requireAccountWide), and so does
    // this (FOL-237), as for the account's secrets below.
    const wide = actor.workspaces === null;
    const files = (() => {
      try {
        return listStorage(tenant, workspace);
      } catch {
        return []; // single-workspace mode: files/ is a plain folder
      }
    })();
    const vocab = projectVocabulary(dir, {
      tenant,
      storageFiles: files,
      libraryDir: wide ? libraryDir(tenant) : undefined,
      galleryDir: platform.galleryDir(),
      includeHumanOnlySkills: pinnedBefore(req, AGENT_LOCAL_VERSION),
      secrets: listSecrets(tenant, workspace).filter((s) => wide || s.scope === "workspace").map((s) => s.name),
    });

    // The gateway's catalogue, when one is declared — workspace over account,
    // like the runner resolves it. The first cold request shares a catalogue
    // lookup only when the gateway declares no model names to offer yet.
    const writtenProvider = readAgentsMdKeys(dir).provider ?? readAgentsMdKeys(accountDir(tenant)).provider;
    // The runner refuses a written block when own keys are disabled.
    if (writtenProvider && platform.ownModelKeys?.(tenant) === false) return versionedJson(req, vocab);
    const provider = parseProvider(writtenProvider);
    if (provider?.baseUrl) {
      const mapped = [...new Set(Object.values(provider.models))].map((id) => ({ id, hint: provider.name ?? "" }));
      vocab.models = await providerModels(provider.baseUrl, provider.format, mapped);
    } else {
      // foldrun's own catalogue, every model by its real name (owner, 16 Dec
      // 2026: "no need to keep claude at the top … fully dynamic"): what it
      // costs and who pays, beside each. A failed read falls back to the supply.
      // Only where a step runs on foldrun's models (chosen, or the team's
      // subscription): on its own key, a provider: block or the platform's
      // credential, foldrun's names would fail at run time (Codex review).
      // Where it is not offered or cannot be read, the family names below
      // (16 Dec 2026: an empty model: list read as "frontmatter is broken").
      const supply = accountModelSupply(tenant);
      const catalogue = supply === "foldrun" || supply === "subscription"
        ? await cachedModelCompletions(tenant, foldrunModelsView).catch(() => [])
        : [];
      if (catalogue.length) vocab.models = catalogue;
      else if (supply === "foldrun") vocab.models = supplyCompletions(platform.modelSupply?.(tenant));
      else if (supply === "account") {
        const own = describeAccountModel(tenant);
        if (own.baseUrl) vocab.models = await providerModels(own.baseUrl, own.format, [], true);
        else if ((own.provider ?? "anthropic") === "anthropic" && own.format === "anthropic") vocab.models = familyCompletions();
      } else if (supply === "platform" || supply === "subscription") vocab.models = familyCompletions();
    }
    return versionedJson(req, vocab);
  } catch (err) {
    return errorResponse(err);
  }
}
