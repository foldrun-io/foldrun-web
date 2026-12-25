"use client";

// What the account's steps run on (PUT/DELETE /v1/organization/model): its own
// model key, or — where the platform offers them — foldrun's models, the
// platform's keys for one provider, billed in credits at the price list.
// The own key is sent once and never shown again — only its last four
// characters. Choosing foldrun's models leaves a stored key where it is, so
// switching back is one click.

import { useCreditsRate } from "@/components/credits-rate";
import { $rich, $t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@foldrun/ui/react/link";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Chip, Field, SettingsCard } from "@foldrun/ui/react/page";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { Input } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { CopyButton } from "@foldrun/ui/react/copy-block";
import type { AccountModel } from "@/server/account-model";
import { noSupplyStatus } from "@/components/model-key-status";
import { fmtTokens, longPromptPrice } from "@/components/usage-format";
import type { FoldrunModelsView } from "@/platform/model-choice";
import { usdDp, moneyAt, costAt } from "@/components/money";

/** ownKeys: may an account bring its own key on this platform at all
 *  (models.byok, a platform admin's switch). False: no own-key form. */
export type AccountModelView = Omit<AccountModel, "runsOn"> & { runsOn: AccountModel["runsOn"] | "organization"; foldrunModels: FoldrunModelsView; ownKeys?: boolean };

const usd = (n: number) => usdDp(n, n === 0 || n >= 0.01 ? 2 : 4);

export function ModelKey({
  tenant,
  initial,
  presets,
  mayEdit,
  oneWallet = false,
}: {
  tenant: string;
  initial: AccountModelView;
  presets: { name: string; title: string; needsBaseUrl: boolean }[];
  mayEdit: boolean;
  /** One wallet: subscription credits pay everything, then top-ups. */
  oneWallet?: boolean;
}) {
  const router = useRouter();
  const [model, setModel] = useState<AccountModelView>(initial);
  const fm = model.foldrunModels;
  const ownKey = model.runsOn === "account" || model.runsOn === "organization";
  const ownKeys = model.ownKeys !== false;
  const ready = fm.providers.filter((p) => p.available);
  // Which panel is open: what the account runs on now, until the person
  // picks the other one (nothing changes until they save).
  const [mode, setMode] = useState<"own" | "foldrun">(initial.source);
  const [supply, setSupply] = useState<string>(initial.supply ?? ready[0]?.name ?? "anthropic");
  const [provider, setProvider] = useState(initial.provider ?? "anthropic");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [format, setFormat] = useState("anthropic");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = presets.find((p) => p.name === provider);
  const custom = provider === "custom";
  const showBaseUrl = custom || Boolean(preset?.needsBaseUrl);

  const send = async (method: "PUT" | "DELETE", choice?: { source: "own" | "foldrun"; supply?: string }) => {
    setBusy(true);
    setError(null);
    try {
      const body = choice
        ? { ...choice, ifVersion: model.choiceVersion }
        : {
            provider,
            apiKey,
            ...(showBaseUrl ? { baseUrl } : {}),
            ...(custom ? { format } : {}),
            // A key saved from this panel is one the person means to run on.
            ...(model.source === "foldrun" ? { source: "own", ifVersion: model.choiceVersion } : {}),
          };
      const res = await fetch("/v1/organization/model", {
        method,
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": crypto.randomUUID() },
        body: method === "PUT" ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as AccountModelView & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setModel(data);
      setApiKey("");
      // The no-key banner and Getting started are drawn by the server; ask
      // for them again so a saved key clears them and a removed one brings
      // them back (FOL-15).
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const chosen = fm.providers.find((p) => p.name === model.supply);
  const status =
    model.runsOn === "foldrun"
      ? fm.refused || !chosen?.available
        ? { label: $t("settings.model-key.foldrunSModelsRefused"), variant: "bad" as const, text: $t("settings.model-key.runsAreRefusedUntilThisIs", { own: ownKeys ? "yes" : "no", v0: String(chosen?.title ?? model.supply), v1: String(fm.refused ?? chosen?.reason ?? $t("settings.model-key.notAvailable2")) }) }
        : { label: $t("settings.model-key.foldrunSModels"), variant: "good" as const, text: $t("settings.model-key.billedInCreditsAtThePrice", { title: String(chosen.title) }) }
      : model.runsOn === "subscription"
      ? { label: $t("settings.model-key.claudeSubscription"), variant: "good" as const, text: oneWallet ? $t("settings.model-key.subscriptionWallet") : $t("settings.model-key.claudeOnYourClaudeCodePlan") }
      : ownKey
      ? { label: $t("settings.model-key.yourOwnKey"), variant: "good" as const, text: `${model.provider ?? "custom"} ${model.keyHint ?? ""} · ${model.baseUrl ?? ""}` }
      : model.runsOn === "platform"
        ? { label: $t("settings.model-key.platformKey"), variant: "warn" as const, text: $t("settings.model-key.thisAccountRunsOnThePlatform") }
        : { ...noSupplyStatus(ownKeys), variant: "bad" as const };

  return (
    <SettingsCard
      id="model-key"
      title={ownKeys ? $t("settings.model-key.modelKey") : $t("settings.model-key.models")}
      description={$t("settings.model-key.whatEveryStepOnThisAccount")}
      hint={error ? <span role="alert" className="text-danger">{error}</span> : !ownKeys ? undefined : <>{$rich("settings.model-key.anAgentTermOrAgentsMd", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}</>}
    >
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-sunken px-3 py-2">
        <Chip tone={status.variant}>{status.label}</Chip>
        <span className="min-w-0 break-all font-mono text-xs text-fg-muted">{status.text}</span>
      </div>
      {!ownKeys && model.runsOn === "none" && (
        <p className="mt-2 text-sm text-fg-muted">{$rich("settings.model-key.pickAPlan", { link: (chunks) => <Link href="/dashboard/billing" className="underline underline-offset-2">{chunks}</Link> })}</p>
      )}
      {ownKeys && fm.offered && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={$t("settings.model-key.whatThisAccountRunsOn")}>
          {(
            [
              { id: "own", title: $t("settings.model-key.yourOwnApiKey"), text: $t("settings.model-key.youPayYourProviderDirectlyAny") },
              { id: "foldrun", title: $t("settings.model-key.foldrunSModels"), text: $t("settings.model-key.noProviderAccountNeededBilledIn") },
            ] as const
          ).map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={mode === o.id}
              onClick={() => setMode(o.id)}
              className={`rounded-lg border p-3 text-start transition-colors ${mode === o.id ? "border-fg bg-sunken" : "border-line bg-surface hover:border-line-strong"}`}
            >
              <span className="block text-sm font-medium text-fg">
                {o.title}
                {(o.id === "foldrun" ? model.runsOn === "foldrun" : ownKey) && <span className="ms-2 text-xs font-normal text-success">{$t("settings.model-key.inUse")}</span>}
              </span>
              <span className="mt-0.5 block text-xs text-fg-muted">{o.text}</span>
            </button>
          ))}
        </div>
      )}
      {(mode === "foldrun" || !ownKeys) && fm.offered ? (
        <FoldrunPanel
          fm={fm}
          supply={supply}
          setSupply={setSupply}
          inUse={model.source === "foldrun" ? model.supply : null}
          mayEdit={mayEdit}
          busy={busy}
          onUse={() => void send("PUT", { source: "foldrun", supply })}
        />
      ) : !ownKeys ? (
        model.set && mayEdit ? (
          <button type="button" disabled={busy} onClick={() => void send("DELETE")} className={`mt-3 ${buttonVariants({ variant: "secondary" })}`}>{$t("settings.model-key.removeUnusedKey", { v0: String(model.keyHint ?? "") })}</button>
        ) : null
      ) : (
        <>
          <p className="mt-4 text-sm text-fg-muted">
            {$rich("settings.model-key.everyStepRunsOnThisKey2", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code>, strong: (chunks) => <strong>{chunks}</strong> })}
          </p>
        {mayEdit && (
          <form
            className="mt-3 grid gap-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send("PUT");
            }}
          >
            <Field label={$t("settings.model-key.provider")}>
              <Select className="w-full" value={provider} onChange={(e) => setProvider(e.target.value)}>
                {presets.map((p) => (
                  <option key={p.name} value={p.name}>{p.title}</option>
                ))}
                <option value="custom">{$t("settings.model-key.customEndpoint")}</option>
              </Select>
            </Field>
            <Field label={$t("settings.model-key.apiKey")}>
              <Input type="password" autoComplete="off" required className="font-mono" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={model.set ? $t("settings.model-key.replaceTheCurrentKey") : $t("settings.model-key.pasteYourApiKey")} />
            </Field>
            {showBaseUrl && (
              <Field label={$t("settings.model-key.baseUrl")} className="sm:col-span-2">
                <Input type="url" required className="font-mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…" />
              </Field>
            )}
            {custom && (
              <Field label={$t("settings.model-key.format")}>
                <Select className="w-full" value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="anthropic">{$t("settings.model-key.anthropicMessages")}</option>
                  <option value="openai">{$t("settings.model-key.openaiChatCompletions")}</option>
                </Select>
              </Field>
            )}
            <div className="flex items-end gap-2 sm:col-span-2">
              <button type="submit" disabled={busy || !apiKey} className={buttonVariants({ variant: "primary" })}>{model.source === "foldrun" ? $t("settings.model-key.saveKeyAndUseIt") : model.set ? $t("settings.model-key.replaceKey") : $t("settings.model-key.saveKey")}</button>
              {model.set && (
                <button type="button" disabled={busy} onClick={() => void send("DELETE")} className={buttonVariants({ variant: "secondary" })}>{$t("settings.model-key.remove")}</button>
              )}
            </div>
          </form>
        )}
          {model.source === "foldrun" && mayEdit && (
            <button type="button" disabled={busy} onClick={() => void send("PUT", { source: "own" })} className={`mt-2 ${buttonVariants({ variant: "secondary" })}`}>
              {model.set ? $t("settings.model-key.useMyKeyInsteadOfFoldrun", { v0: String(model.keyHint ?? "") }) : $t("settings.model-key.stopUsingFoldrunSModels")}
            </button>
          )}
        </>
      )}
      {(fm.catalog ?? []).some((m) => m.available || m.topUp || m.api.available || m.walletSupply) && <ProxyModels fm={fm} tenant={tenant} />}
    </SettingsCard>
  );
}

function FastPrice({ rates }: { rates: FoldrunModelsView["prices"][number]["fast"] }) {
  return rates ? <span className="block font-sans text-xs text-fg-muted">
    {$t("usage.tabs.fastPrice", { input: usd(rates.inputPerMTok), output: usd(rates.outputPerMTok) })}
    {rates.over && <span className="block">{longPromptPrice(rates.over, usd)}</span>}
  </span> : null;
}

/** Every model behind foldrun's proxy (23 Nov 2026): what a `model:` line or
 *  `/model` may name, what each costs, and whether the plan pays for it. */
function ProxyModels({ fm, tenant }: { fm: FoldrunModelsView; tenant: string }) {
  const code = (chunks: React.ReactNode) => <code className="font-mono">{chunks}</code>;
  const tiers = Object.entries(fm.codeTiers ?? {});
  const fastRates = new Map(fm.prices.map(p => [`${p.provider}/${p.model}`, p.fast]));
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const byProvider = new Map<string, FoldrunModelsView["catalog"]>();
  for (const model of fm.catalog) {
    if (!`${model.id} ${model.providerTitle} ${model.aliases?.join(" ") ?? ""} ${model.walletSupply ?? ""}`.toLowerCase().includes(query)) continue;
    const group = byProvider.get(model.providerTitle) ?? [];
    group.push(model);
    byProvider.set(model.providerTitle, group);
  }
  return (
    <div className="mt-6 grid min-w-0 gap-2 border-t border-line-faint pt-4">
      <h3 className="text-sm font-medium text-fg">{$t("settings.model-key.proxyModels")}</h3>
      <p className="text-xs text-fg-muted">{$rich("settings.model-key.proxyModelsHelp", { code })}</p>
      {tiers.length > 0 && (
        <p className="text-xs text-fg-muted">
          {tiers.map(([tier, t], i) => (
            <span key={tier}>
              {i > 0 && <span className="mx-1.5 text-fg-subtle">·</span>}
              {$rich("settings.model-key.tierRunsOn", { tier, id: t?.id ?? "", code })}
            </span>
          ))}
        </p>
      )}
      <Input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={$t("settings.model-key.filterModels")}
        aria-label={$t("settings.model-key.filterModels")}
        className="max-w-sm"
      />
      {byProvider.size === 0 && <p role="status" className="text-xs text-fg-muted">{$t("settings.model-key.noMatchingModels")}</p>}
      {Array.from(byProvider, ([provider, models]) => (
        <Disclosure
          key={`${provider}:${query ? "filtered" : "all"}`}
          summary={provider}
          defaultOpen={Boolean(query)}
          className="border-b border-line-faint py-1"
          summaryClassName="min-h-8 text-sm font-medium text-fg"
          contentClassName="overflow-x-auto pb-2"
        >
          <table className="w-full text-start text-xs">
            <thead className="text-fg-subtle">
              <tr>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.model")}</th>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.provider2")}</th>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.in")}</th>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.out")}</th>
                <th className="py-1 font-medium" />
              </tr>
            </thead>
            <tbody className="text-fg-secondary">
              {models.map((m) => (
                <tr key={m.id} className={`border-t border-line-faint ${m.available ? "" : "opacity-60"}`}>
                  <td className="py-1 pe-3">
                    <span className="flex items-center gap-2">
                      <code className="font-mono text-fg">{m.id}</code>
                      <CopyButton value={m.id} label={m.id} />
                    </span>
                    {m.aliases?.length ? <span className="block text-xs text-fg-subtle">{m.aliases.join(" · ")}</span> : null}
                    {m.over && <span className="block text-xs text-fg-subtle">{$t("settings.model-key.overPrompt", { tokens: fmtTokens(m.over.overPromptTokens), input: usd(m.over.inputPerMTok), output: usd(m.over.outputPerMTok) })}</span>}
                    <FastPrice rates={fastRates.get(m.id)} />
                    {m.provisional && <span className="block text-xs text-fg-subtle">{$t("settings.model-key.provisionalPrice")}</span>}
                  </td>
                  <td className="py-1 pe-3">
                    {m.providerTitle}
                    {m.walletSupply && <span className="block text-xs text-fg-muted">{m.walletSupply === "bedrock" ? $t("settings.model-key.bedrock") : m.walletSupply === "login-pool" ? $t("settings.model-key.gatewayOnly") : $t("settings.model-key.gatewayFirst")}</span>}
                    {m.api?.covered && <span className="block text-xs text-fg-muted">{$t("settings.model-key.directPlan")}</span>}
                    {!m.available && <span className="ms-1 text-fg-subtle">({$t("settings.model-key.notAvailableNow")})</span>}
                    {m.walletOnly && !m.available && m.topUp && <span className="block text-xs text-fg-subtle">{$rich("settings.model-key.walletOnlyTopUp", { link: (chunks) => <Link href={`/dashboard/billing${tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`} className="underline underline-offset-2">{chunks}</Link> })}</span>}
                  </td>
                  <td className="py-1 pe-3 font-mono">{usd(m.inputPerMTok)}</td>
                  <td className="py-1 pe-3 font-mono">{usd(m.outputPerMTok)}</td>
                  <td className="py-1">
                    <Chip tone={m.covered ? "good" : "default"}>{m.walletOnly ? $t("settings.model-key.walletOnly") : m.covered ? $t("settings.model-key.coveredByPlan") : $t("settings.model-key.payAsYouGo")}</Chip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Disclosure>
      ))}
      {byProvider.size > 0 && <p className="text-xs text-fg-subtle">{$t("settings.model-key.usdPerMillionTokensOfInput")}</p>}
    </div>
  );
}

/** foldrun's models: pick a provider, see what it costs, use it. */
function FoldrunPanel({
  fm,
  supply,
  setSupply,
  inUse,
  mayEdit,
  busy,
  onUse,
}: {
  fm: FoldrunModelsView;
  supply: string;
  setSupply: (s: string) => void;
  inUse: string | null;
  mayEdit: boolean;
  busy: boolean;
  onUse: () => void;
}) {
  const rate = useCreditsRate();
  const p = fm.providers.find((x) => x.name === supply);
  const prices = fm.prices.filter((x) => x.provider === supply);
  const tiers = Object.entries(p?.tiers ?? {});
  const priced = new Set(prices.map((x) => x.model));
  return (
    <div className="mt-3 grid min-w-0 gap-3">
      {fm.refused && <p className="text-sm text-danger">{fm.refused}</p>}
      <Field label={$t("settings.model-key.provider")} className="sm:w-64">
        <Select className="w-full" value={supply} onChange={(e) => setSupply(e.target.value)}>
          {fm.providers.map((x) => (
            <option key={x.name} value={x.name} disabled={!x.available}>
              {x.title}
              {x.available ? "" : $t("settings.model-key.notAvailable")}
            </option>
          ))}
        </Select>
      </Field>
      {tiers.length > 0 && (
        <p className="text-xs text-fg-muted">
          <span className="me-1.5">{$rich("settings.model-key.anAgentSModel", { code: (chunks) => <code className="font-mono">{chunks}</code> })}</span>
          {tiers.map(([tier, m], i) => (
            <span key={tier}>
              {i > 0 && <span className="mx-1.5 text-fg-subtle">·</span>}
              <code className="font-mono">{tier}</code> → <code className="font-mono">{m}</code>
              {!priced.has(m) && <span className="ms-1 text-danger">{$t("settings.model-key.notPricedRefused")}</span>}
            </span>
          ))}
        </p>
      )}
      {prices.length > 0 ? (
        <Disclosure summary={$t("settings.model-key.providerRates")} contentClassName="overflow-x-auto pt-2">
          <table className="w-full text-start text-xs">
            <thead className="text-fg-subtle">
              <tr>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.model")}</th>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.in")}</th>
                <th className="py-1 pe-3 font-medium">{$t("settings.model-key.out")}</th>
                <Tooltip label={$t("settings.model-key.cacheRead")}>
                  <th className="py-1 pe-3 font-medium">{$t("settings.model-key.cachedIn")}</th>
                </Tooltip>
                <th className="py-1 font-medium">{$t("settings.model-key.cacheWrite")}</th>
              </tr>
            </thead>
            <tbody className="font-mono text-fg-secondary">
              {prices.map((x) => (
                <tr key={x.model} className="border-t border-line-faint">
                  <td className="py-1 pe-3 text-fg">
                    {x.model}
                    {x.over && <span className="block font-sans text-xs text-fg-subtle">{$t("settings.model-key.overPrompt", { tokens: fmtTokens(x.over.overPromptTokens), input: usd(x.over.inputPerMTok), output: usd(x.over.outputPerMTok) })}</span>}
                    <FastPrice rates={x.fast} />
                  </td>
                  <td className="py-1 pe-3">{usd(x.inputPerMTok)}</td>
                  <td className="py-1 pe-3">{usd(x.outputPerMTok)}</td>
                  <td className="py-1 pe-3">{x.cacheReadPerMTok === null ? "—" : usd(x.cacheReadPerMTok)}</td>
                  <td className="py-1">{x.cacheWritePerMTok === null ? "—" : usd(x.cacheWritePerMTok)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-fg-subtle">{$t("settings.model-key.usdPerMillionTokensOfInput")}</p>
        </Disclosure>
      ) : (
        <p className="text-xs text-fg-muted">{$t("settings.model-key.noModelsArePricedForThis")}</p>
      )}
      <p className="text-xs text-fg-muted">
        {$rich("settings.model-key.spentToday", { usd: costAt(fm.spentTodayUsd, rate), span: (chunks) => <span className="font-mono text-fg">{chunks}</span> })}
        {fm.dailyCapUsd !== null ? (
          <>
            {" "}{$rich("settings.model-key.ofADailyCapUtcCalls", { usd: moneyAt(fm.dailyCapUsd, rate), span: (chunks) => <span className="font-mono text-fg">{chunks}</span> })}
          </>
        ) : (
          $t("settings.model-key.noDailyCap")
        )}{" "}{$t("settings.model-key.chargedFromYourCreditBalanceCalls")}
      </p>
      {mayEdit && (
        <div>
          <button type="button" disabled={busy || !p?.available || Boolean(fm.refused) || inUse === supply} onClick={onUse} className={buttonVariants({ variant: "primary" })}>
            {inUse === supply ? $t("settings.model-key.runningOn", { v0: String(p?.title ?? supply) }) : $t("settings.model-key.useFoldrunSModels", { v0: String(p?.title ?? supply) })}
          </button>
        </div>
      )}
    </div>
  );
}
