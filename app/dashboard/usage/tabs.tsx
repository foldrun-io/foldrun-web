// The Usage page's Tokens, Compute and Rates tabs and the credits block
// (FOL-125). Server components over what GET /v1/account/usage and GET /v1/account/usage/rates
// answer: the page and the API read the same function, so they cannot differ.

import { $el, $rich, $t } from "@/i18n";
import { Calculator, Coins } from "lucide-react";
import { Callout, Chip, EmptyState, SectionTitle, Stat, StatGrid } from "@foldrun/ui/react/page";
import { DataTable } from "@foldrun/ui/react/table";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { LocalTime } from "@/components/local-time";
import { toolUnitLabel } from "@/components/value-labels";
import { moneyAt, usd, usdExact } from "@/components/money";
import { creditsRate } from "@/lib/run-budget";
import { METER_NAMES, SUPPLY_NAMES, allowanceLine, fmtCredits, fmtQuantity, fmtTokens, rateUnit } from "@/components/usage-format";
import type { UsageBreakdowns } from "@/platform/usage-breakdown";
import type { MeterRates, PricingCatalogue } from "@/platform/billing";

const dim = <span className="text-fg-subtle">—</span>;

/** The two credit pots, apart: plan credits cannot pay for tokens on
 *  foldrun's models, bought credits can. Null where the caller may not read the wallet. */
export function CreditsBlock({ c }: { c: UsageBreakdowns["credits"] }) {
  if (!c) return null;
  const plan = c.plan;
  // A subscriber's plan is its allowance; the plan credits below are only what
  // is left of an old grant, which a subscription has none of.
  const bars = plan?.status === "active" ? allowanceLine(c.allowance) : null;
  return (
    <section className="mb-10">
      <SectionTitle title={$t("usage.tabs.yourCredits")} description={bars && c.allowance?.monthUnset ? $t("usage.tabs.oneCreditIsOneCent") : bars ? $t("usage.tabs.oneCreditAllowanceFirst") : plan?.paysForTokens ? $t("usage.tabs.oneCreditOneWallet") : $t("usage.tabs.oneCreditIsOneCentTwo")} />
      <StatGrid className="md:grid-cols-3 xl:grid-cols-3">
        {plan?.status === "active" && c.allowance?.credit ? (
          <Stat
            label={$t("usage.tabs.planCreditLeft")}
            value={usd(c.allowance.credit.leftUsd)}
            sub={<>{$t("usage.tabs.planCreditOfSpent", { credit: usd(c.allowance.credit.usd), spent: usd(c.allowance.credit.usedUsd) })} · {$t("usage.tabs.planCreditEnds")} <LocalTime iso={c.allowance.credit.endsAt} /></>}
          />
        ) : bars ? (
          <Stat
            label={$t("usage.tabs.planAllowance")}
            // No monthly allowance set up (FOL-780): said as it is, never "no limit".
            value={c.allowance?.monthUnset ? $t("usage.tabs.monthAllowanceNotConfiguredTitle") : bars.monthPct === null ? $t("usage.tabs.noLimitThisMonth") : $t("usage.tabs.usedThisMonth", { pct: bars.monthPct })}
            sub={c.allowance?.monthUnset ? $t("usage.tabs.planCoveredUsageUnavailable") : bars.monthResetsAt ? <>{$rich("usage.tabs.theMonthResets", { localTime: $el(<LocalTime iso={bars.monthResetsAt} />) })}</> : undefined}
          />
        ) : (
          <Stat
            label={$t("usage.tabs.planCredits")}
            value={moneyAt(c.pots.planUsd, creditsRate())}
            sub={plan ? String(plan.name) : $t("usage.tabs.noPlan")}
          />
        )}
        <Stat
          label={$t("usage.tabs.boughtCredits")}
          value={moneyAt(c.pots.boughtUsd, creditsRate())}
          sub={c.boughtOldestExpiresAt ? <>{$rich("usage.tabs.theOldestExpires", { localTime: $el(<LocalTime iso={c.boughtOldestExpiresAt} />) })}</> : $t("usage.tabs.topUpsLast12Months")}
        />
        <Stat
          label={$t("usage.tabs.plan")}
          value={plan?.name ?? "—"}
        />
      </StatGrid>
      {plan?.resetsAt && (
        <p className="mt-2 px-1 text-xs text-fg-muted">
          {$t("usage.tabs.thePlanRenews")} <LocalTime iso={plan.resetsAt} />.
        </p>
      )}
    </section>
  );
}

export function TokensTab({ u }: { u: UsageBreakdowns }) {
  const t = u.tokens;
  if (t.byModel.length === 0) {
    return <EmptyState icon={<Coins />} title={$t("usage.tabs.noModelCallsInThisPeriod")} description={$t("usage.tabs.callsShowHereByProviderAnd")} />;
  }
  return (
    <>
      <StatGrid className="mb-8 md:grid-cols-3 xl:grid-cols-3">
        <Stat label={$t("usage.tabs.modelCalls")} value={t.totals.calls} />
        <Stat label={$t("usage.tabs.billed")} value={`${fmtCredits(t.totals.billedCredits)} credits`} sub={$t("usage.tabs.foldrunSModelsOnly")} />
        <Stat label={$t("usage.tabs.onYourOwnKey")} value={fmtTokens(t.totals.byokTokens)} sub={$t("usage.tabs.tokensBilledByYourProvider0")} />
      </StatGrid>
      <DataTable
        title={$t("usage.tabs.byProviderAndModel")}
        minWidth="min-w-[760px]"
        columns={[
          { label: $t("usage.tabs.provider") }, { label: $t("usage.tabs.model") }, { label: $t("usage.tabs.key") },
          { label: $t("usage.tabs.calls"), align: "end" }, { label: $t("usage.tabs.in"), align: "end" }, { label: $t("usage.tabs.cached"), align: "end" },
          { label: $t("usage.tabs.out"), align: "end" }, { label: $t("usage.tabs.billed"), align: "end" },
        ]}
        rows={t.byModel.map((r) => ({
          key: `${r.supply}:${r.provider}:${r.model}`,
          cells: [
            r.provider,
            <span key="m">
              <span className="font-mono text-sm">{r.speed === "fast" ? r.model.replace(/ \(fast\)$/, "") : r.model}</span>
              {r.speed === "fast" && <Chip className="ms-2" tone="info">{$t("usage.tabs.fast")}</Chip>}
            </span>,
            <Chip key="s" tone={r.supply === "own" ? "default" : "info"}>{SUPPLY_NAMES[r.supply] ?? r.supply}</Chip>,
            r.calls,
            fmtTokens(r.inputTokens),
            <Tooltip key="c" label={$t("usage.tabs.readFromThePromptCacheWritten", { v0: String(fmtTokens(r.cacheReadTokens)), v1: String(fmtTokens(r.cacheWriteTokens)) })}>
              <span>{r.cacheReadTokens + r.cacheWriteTokens > 0 ? fmtTokens(r.cacheReadTokens + r.cacheWriteTokens) : dim}</span>
            </Tooltip>,
            fmtTokens(r.outputTokens),
            r.supply === "own" ? (
              <Tooltip key="b" label={r.billedNote ?? $t("usage.tabs.yourOwnKeyTheProviderBills")}>
                <span className="text-fg-muted">{$t("usage.tabs.0Credits")}</span>
              </Tooltip>
            ) : (
              <Tooltip key="b" label={`${r.providerCostUsd !== undefined ? $t("usage.tabs.providerPrice", { v0: String(usdExact(r.providerCostUsd)) }) : $t("usage.tabs.providerPriceMargin")}${r.estimatedCalls ? $t("usage.tabs.callSChargedAtAnEstimate", { estimatedCalls: String(r.estimatedCalls) }) : ""}`}>
                <span className="font-medium">{$t("usage.tabs.credits", { fmtCredits: fmtCredits(r.billedCredits) })}</span>
              </Tooltip>
            ),
          ],
        }))}
      />
      <p className="mt-3 max-w-3xl px-1 text-sm leading-relaxed text-fg-muted">
        {u.credits?.plan?.paysForTokens ? $t("usage.tabs.tokensFromTheWallet") : $t("usage.tabs.tokensOnFoldrunSPriceWith")}
      </p>
    </>
  );
}

export function ComputeTab({ u }: { u: UsageBreakdowns }) {
  const c = u.compute;
  const used = c.meters.some((m) => (m.quantity ?? 0) > 0 || m.credits > 0);
  if (!used && !c.planFee) {
    return <EmptyState icon={<Calculator />} title={$t("usage.tabs.noComputeInThisPeriod")} description={$t("usage.tabs.sandboxTimeStorageAndNetworkShow")} />;
  }
  return (
    <>
      <DataTable
        title={$t("usage.tabs.byMeter")}
        minWidth="min-w-[640px]"
        columns={[{ label: $t("usage.tabs.meter") }, { label: $t("usage.tabs.quantity"), align: "end" }, { label: $t("usage.tabs.rate"), align: "end" }, { label: $t("usage.tabs.credits2"), align: "end" }]}
        // The deprecated both-ways row stays in the API for older pins; the page shows each way.
        rows={c.meters.filter((m) => m.meter !== "network").map((m) => ({
          key: m.meter,
          cells: [
            <span key="n">
              <span className="font-medium">{METER_NAMES[m.meter] ?? m.meter}</span>
              {m.note && <span className="block max-w-xs text-xs text-fg-muted">{m.note}</span>}
            </span>,
            m.quantity === null ? dim : (
              <span key="q">
                {fmtQuantity(m.quantity)} <span className="text-fg-subtle">{m.unit}</span>
                {m.meter === "storage" && m.includedGb !== undefined && (
                  <span className="block text-xs text-fg-muted">{$t("usage.tabs.gbIncludedGbOver", { fmtQuantity: fmtQuantity(m.includedGb), fmtQuantity2: fmtQuantity(m.overGb ?? 0) })}</span>
                )}
                {m.meter === "storage" && <span className="block text-xs text-fg-muted">{$t("usage.tabs.yourFilesAndRunHistoryAs")}</span>}
                {m.sessions !== undefined && (
                  <span className="block text-xs text-fg-muted">
                    {/* No direction measured in the period (only older sessions): the total, never 0 and 0 (Codex). */}
                    {m.networkInGb !== undefined
                      ? $t("usage.tabs.gbInOut", { sessions: m.sessions, inGb: fmtQuantity(m.networkInGb), outGb: fmtQuantity(m.networkOutGb ?? 0) })
                      : m.networkUnsplitGb !== undefined
                        ? $t("usage.tabs.gbUnsplitOnly", { sessions: m.sessions, gb: fmtQuantity(m.networkUnsplitGb) })
                        : /* networkGb is GiB (older readers): shown in GB like the rest. */ $t("usage.tabs.gbMoved", { sessions: m.sessions, gb: fmtQuantity(((m.networkGb ?? 0) * 2 ** 30) / 1e9) })}
                    {m.networkInGb !== undefined && m.networkUnsplitGb !== undefined ? $t("usage.tabs.gbUnsplit", { gb: fmtQuantity(m.networkUnsplitGb) }) : null}
                  </span>
                )}
              </span>
            ),
            m.rateCreditsPerUnit === null ? dim : <span key="r">{fmtCredits(m.rateCreditsPerUnit)} <span className="text-fg-subtle">{$t("usage.tabs.per", { rateUnit: rateUnit(m.meter, m.unit) })}</span></span>,
            <span key="c" className="font-medium">{fmtCredits(m.credits)}</span>,
          ],
        }))}
      />
      {c.planFee && (
        <div className="mt-4">
          <DataTable
            title={$t("usage.tabs.planFee")}
            minWidth="min-w-[480px]"
            columns={[{ label: $t("usage.tabs.line") }, { label: $t("usage.tabs.fee"), align: "end" }, { label: $t("usage.tabs.creditsItGives"), align: "end" }]}
            rows={[{ key: "fee", cells: [<span key="l" className="font-medium">{c.planFee.label}</span>, usd(c.planFee.usd), fmtCredits(c.planFee.includedCredits)] }]}
          />
        </div>
      )}
      {c.bySize.length > 0 && (
        <div className="mt-4">
          <DataTable
            title={$t("usage.tabs.byStepSize")}
            minWidth="min-w-[640px]"
            columns={[{ label: $t("usage.tabs.size") }, { label: $t("usage.tabs.steps"), align: "end" }, { label: $t("usage.tabs.hours"), align: "end" }, { label: $t("usage.tabs.reserved"), align: "end" }, { label: $t("usage.tabs.creditsPerHour"), align: "end" }]}
            rows={c.bySize.map((s) => ({
              key: s.size,
              cells: [
                <span key="s" className="font-medium">{s.size === "unrecorded" ? $t("values.size.unrecorded") : s.size}</span>,
                s.steps,
                fmtQuantity(s.hours),
                $t("usage.tabs.vcpuGibGibDisk", { v0: String(fmtQuantity(s.vcpu)), v1: String(fmtQuantity(s.memGiB)), v2: String(fmtQuantity(s.diskGiB)) }),
                s.creditsPerHour === null ? dim : fmtCredits(s.creditsPerHour),
              ],
            }))}
          />
        </div>
      )}
      <p className="mt-3 max-w-3xl px-1 text-sm leading-relaxed text-fg-muted">
        {$rich("usage.tabs.computeIsPriced", { billed: u.billed ? "yes" : "no", credits: u.billed ? fmtCredits(u.billed.totalCredits) : "", strong: (chunks) => <strong className="font-medium text-fg">{chunks}</strong> })}
      </p>
    </>
  );
}

export function RatesTab({ rates, catalogue, planId }: { rates: MeterRates | null; catalogue: PricingCatalogue | null; planId: string | null }) {
  if (!rates && !catalogue) {
    return <EmptyState icon={<Coins />} title={$t("usage.tabs.nothingIsBilledHere")} description={$t("usage.tabs.thisInstallDoesNotChargeFor")} />;
  }
  return (
    <>
      {rates && (
        <DataTable
          title={$t("usage.tabs.whatYouAreCharged")}
          minWidth="min-w-[520px]"
          columns={[{ label: $t("usage.tabs.meter") }, { label: $t("usage.tabs.rate"), align: "end" }, { label: $t("usage.tabs.inCredits"), align: "end" }]}
          rows={[
            ["vCPU", rates.vcpuUsdPerHour, "per vCPU-hour"],
            ["RAM", rates.ramUsdPerGibHour, "per GiB-hour"],
            [$t("usage.tabs.sandboxDisk"), rates.diskUsdPerGibMonth, "per GiB-month"],
            [$t("usage.tabs.storageOverYourPlanSAllowance"), rates.storageUsdPerGbMonth, "per GB-month"],
            [$t("usage.tabs.trafficIn"), rates.networkInUsdPerGb, $t("usage.tabs.perGb")],
            [$t("usage.tabs.trafficOut"), rates.networkOutUsdPerGb, $t("usage.tabs.perGb")],
          ].map(([name, rate, per]) => ({
            key: String(name),
            cells: [name, <span key="r">{usdExact(rate as number)} <span className="text-fg-subtle">{per}</span></span>, fmtCredits((rate as number) / rates.creditUsd)],
          }))}
        />
      )}
      {catalogue && (
        <div className="mt-4">
          {/* The one subscription's sizes, as Billing → Plan sells them (27 Nov 2026): the same catalogue, every figure the console's. */}
          <DataTable
            title={$t("usage.tabs.subscriptionSizes")}
            minWidth="min-w-[560px]"
            columns={[{ label: $t("usage.tabs.plan") }, { label: $t("usage.tabs.price"), align: "end" }, { label: $t("usage.tabs.modelAMonth"), align: "end" }]}
            rows={(catalogue.subscriptions ?? []).map((p) => ({
              key: p.id,
              cells: [
                <span key="n" className="font-medium">{p.name}{p.id === planId && <Chip tone="good" className="ms-2">{$t("usage.tabs.yours")}</Chip>}</span>,
                $t("usage.tabs.per30Days", { usd: usd(p.priceUsd) }),
                // No monthly allowance set for the size (FOL-780): its plan-covered
                // calls are refused, never "not limited".
                p.model.monthUsd === null ? <span key="m" className="text-fg-subtle">{$t("usage.tabs.monthAllowanceNotConfigured")}</span> : usd(p.model.monthUsd),
              ],
            }))}
          />
        </div>
      )}
      {catalogue && (
        <p className="mt-3 max-w-3xl px-1 text-sm leading-relaxed text-fg-muted">
          {$t("usage.tabs.aDefaultStepVcpuGibCosts", { vcpu: String(catalogue.example.vcpu), memGiB: String(catalogue.example.memGiB), fmtCredits: fmtCredits(catalogue.example.creditsPerHour) })}
        </p>
      )}
      {catalogue && (catalogue.tools ?? []).length > 0 && (
        <div className="mt-4">
          {/* The platform tools at the console's prices (FOL-569: extract per page, scanned page and minute read). */}
          <DataTable
            title={$t("usage.tabs.platformTools")}
            minWidth="min-w-[520px]"
            columns={[{ label: $t("usage.tabs.tool") }, { label: $t("usage.tabs.rate"), align: "end" }, { label: $t("usage.tabs.inCredits"), align: "end" }]}
            rows={(catalogue.tools ?? []).map((t) => ({
              key: `${t.tool}:${t.unit}`,
              cells: [
                platformToolTitle(t.tool, t.unit) ?? t.title ?? t.tool,
                t.forSale === false ? (
                  <span key="r" className="text-fg-subtle">{$t("usage.tabs.notForSale")}</span>
                ) : (
                  <span key="r">
                    {usdExact(t.usd)} <span className="text-fg-subtle">{$t("usage.tabs.perToolUnit", { unit: toolUnitLabel(t.unit) })}</span>
                    {t.minimum && <span className="block text-xs text-fg-subtle">{$t("usage.tabs.atLeast", { minimum: t.minimum })}</span>}
                  </span>
                ),
                t.forSale === false ? dim : fmtCredits(t.usd / catalogue.creditUsd),
              ],
            }))}
          />
          <p className="mt-2 max-w-3xl px-1 text-sm leading-relaxed text-fg-muted">{$t("usage.tabs.platformToolsNote")}</p>
        </div>
      )}
      {catalogue && catalogue.models.prices.length > 0 && (
        <div className="mt-4">
          <DataTable
            title={$t("usage.tabs.tokensOnFoldrunSModelsProvider", { margin: String(catalogue.models.margin) })}
            minWidth="min-w-[640px]"
            columns={[{ label: $t("usage.tabs.provider") }, { label: $t("usage.tabs.model") }, { label: $t("usage.tabs.input1m"), align: "end" }, { label: $t("usage.tabs.output1m"), align: "end" }, { label: $t("usage.tabs.cacheRead1m"), align: "end" }]}
            rows={catalogue.models.prices.flatMap(({ provider, model, fast, ...standard }) =>
              [standard, ...(fast ? [fast] : [])].map(m => ({
                key: `${provider}:${model}:${m === fast ? "fast" : "standard"}`,
                cells: [
                  provider,
                  <span key="m">
                    <span className="font-mono text-sm">{model}</span>
                    {m === fast && <Chip className="ms-2" tone="info">{$t("usage.tabs.fastTopUps")}</Chip>}
                    {m.over && <span className="block text-xs text-fg-subtle">{m.over.cacheReadPerMTok === null ? $t("usage.tabs.overPrompt", { tokens: fmtTokens(m.over.overPromptTokens), input: usd(m.over.inputPerMTok), output: usd(m.over.outputPerMTok) }) : $t("usage.tabs.overPromptCache", { tokens: fmtTokens(m.over.overPromptTokens), input: usd(m.over.inputPerMTok), output: usd(m.over.outputPerMTok), cacheRead: usd(m.over.cacheReadPerMTok) })}</span>}
                  </span>,
                  usd(m.inputPerMTok),
                  usd(m.outputPerMTok),
                  m.cacheReadPerMTok === null ? dim : usd(m.cacheReadPerMTok),
                ],
              })))}
          />
        </div>
      )}
      {catalogue && catalogue.models.soon.length > 0 && (
        <Callout tone="info" className="mt-4">{$t("usage.tabs.comingToFoldrunSModels", { join: catalogue.models.soon.join(", ") })}</Callout>
      )}
    </>
  );
}

/** A platform tool's name in the reader's language (the catalogue's title is
 *  core's English): by tool and, for extract, by what it reads. */
function platformToolTitle(tool: string, unit: string): string | undefined {
  if (tool === "web_search") return $t("values.tool.web_search");
  if (tool === "web_fetch") return $t("values.tool.web_fetch");
  if (tool === "web_browse") return $t("values.tool.web_browse");
  if (tool === "docs") return $t("values.tool.docs");
  if (tool === "extract") return /minute/.test(unit) ? $t("values.tool.extract_transcribe") : $t("values.tool.extract_text");
  return undefined;
}
