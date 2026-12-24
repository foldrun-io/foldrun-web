// The Usage page's Tokens, Compute and Rates tabs and the credits block
// (FOL-125). Server components over what GET /v1/organization/usage and GET /v1/organization/usage/rates
// answer: the page and the API read the same function, so they cannot differ.

import type { ComponentProps } from "react";
import { withLearnMore } from "@/components/learn-more";
import { $el, $rich, $t } from "@/i18n";
import { Calculator, Coins } from "lucide-react";
import { Callout, Chip, EmptyState, SectionTitle, Stat, StatGrid } from "@foldrun/ui/react/page";
import { DataTable, TableCard } from "@foldrun/ui/react/table";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { LocalTime } from "@/components/local-time";
import { toolUnitLabel } from "@/components/value-labels";
import { creditsFigure, creditsSaid, moneyAt, usd, usdExact } from "@/components/money";
import { creditsRate } from "@/lib/run-budget";
import { METER_NAMES, SUPPLY_NAMES, allowanceLine, fmtCredits, fmtQuantity, fmtTokens, longPromptPrice, rateUnit, weekCapLine, creditsShown, usdShown } from "@/components/usage-format";
import type { UsageBreakdowns } from "@/platform/usage-breakdown";
import type { MeterRates, OneWallet, PricingCatalogue, SubscriberPrices } from "@/platform/billing";

const dim = <span className="text-fg-subtle">—</span>;

/** Wallet credits and the subscription allowance. Null where the caller may not read the wallet. */
export function CreditsBlock({ c }: { c: UsageBreakdowns["credits"] }) {
  if (!c) return null;
  if (c.wallet) return <WalletBlock w={c.wallet} />;
  const plan = c.plan;
  const bars = plan?.status === "active" ? allowanceLine(c.allowance) : null;
  const week = plan?.status === "active" && !c.allowance?.monthUnset ? weekCapLine(c.allowance) : null;
  return (
    <section className="mb-10">
      <SectionTitle title={$t("usage.tabs.yourCredits")} description={bars && !c.allowance?.monthUnset ? withLearnMore($t("usage.tabs.oneCreditAllowanceFirst"), "budgets-and-billing#what-a-credit-buys") : $t("usage.tabs.oneCreditIsOneCent")} />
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
        ) : null}
        {week && (
          <Stat
            label={$t("usage.tabs.weeklyLimit")}
            value={$t("usage.tabs.usedThisWeek", { pct: week.pct })}
            sub={<>{$rich("usage.tabs.theWeekResets", { localTime: $el(<LocalTime iso={week.resetsAt} />) })}</>}
          />
        )}
        <Stat
          label={$t("usage.tabs.creditBalance")}
          value={moneyAt(c.pots.boughtUsd, creditsRate())}
          sub={c.boughtOldestExpiresAt ? <>{$rich("usage.tabs.theOldestExpires", { localTime: $el(<LocalTime iso={c.boughtOldestExpiresAt} />) })}</> : undefined}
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

/** One wallet: the two kinds of credits and this week's part, as GET /v1/usage says them. */
function WalletBlock({ w }: { w: OneWallet }) {
  const at = (iso: string) => $el(<LocalTime iso={iso} />);
  return (
    <section className="mb-10">
      <SectionTitle title={$t("usage.tabs.walletTitle")} description={w.subscription ? $t("usage.tabs.walletDescription") : $t("usage.tabs.walletDescriptionTopUp")} />
      <StatGrid className={w.subscription ? "md:grid-cols-4 xl:grid-cols-4" : "md:grid-cols-2 xl:grid-cols-2"}>
        <Stat label={$t("usage.tabs.walletLeft")} value={creditsSaid(w.leftCredits)} />
        {w.subscription && (
          <Stat
            label={$t("usage.tabs.walletSubscription")}
            value={$t("usage.tabs.walletLeftOf", { left: creditsFigure(w.subscription.leftCredits), of: creditsFigure(w.subscription.ofCredits) })}
            sub={<>{$rich("usage.tabs.walletEnds", { localTime: at(w.subscription.endsAt) })}</>}
          />
        )}
        {w.week && (
          <Stat
            label={$t("usage.tabs.walletWeek")}
            value={$t("usage.tabs.walletLeftOf", { left: creditsFigure(w.week.leftCredits), of: creditsFigure(w.week.ofCredits) })}
            sub={<>{$rich("usage.tabs.theWeekResets", { localTime: at(w.week.resetsAt) })}</>}
          />
        )}
        <Stat
          label={$t("usage.tabs.walletTopUp")}
          value={creditsSaid(w.topUp.leftCredits)}
          sub={w.topUp.nextEndsAt && w.topUp.nextEndsCredits !== null ? <>{$rich("usage.tabs.walletTopUpEnds", { credits: creditsSaid(w.topUp.nextEndsCredits), localTime: at(w.topUp.nextEndsAt) })}</> : undefined}
        />
      </StatGrid>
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
        {$t("usage.tabs.tokensOnFoldrunSPriceWith")}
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
            columns={[{ label: $t("usage.tabs.reserved") }, { label: $t("usage.tabs.size") }, { label: $t("usage.tabs.steps"), align: "end" }, { label: $t("usage.tabs.hours"), align: "end" }, { label: $t("usage.tabs.creditsPerHour"), align: "end" }]}
            rows={c.bySize.map((s) => ({
              key: s.size,
              cells: [
                $t("usage.tabs.vcpuGibGibDisk", { v0: String(fmtQuantity(s.vcpu)), v1: String(fmtQuantity(s.memGiB)), v2: String(fmtQuantity(s.diskGiB)) }),
                <span key="s" className="font-medium">{s.size === "unrecorded" ? $t("values.size.unrecorded") : s.size}</span>,
                s.steps,
                fmtQuantity(s.hours),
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

/** `sold`: this organization's brand sells a subscription. `own`: what Claude
 *  costs from its subscription credits (one wallet), or null. */
export function RatesTab({ rates, catalogue, planId, sold = true, own = null }: { rates: MeterRates | null; catalogue: PricingCatalogue | null; planId: string | null; sold?: boolean; own?: SubscriberPrices | null }) {
  if (!rates && !catalogue) {
    return <EmptyState icon={<Coins />} title={$t("usage.tabs.nothingIsBilledHere")} description={$t("usage.tabs.thisInstallDoesNotChargeFor")} />;
  }
  // Sold on one wallet: every size says its credits, not dollars of Claude.
  const inCredits = (catalogue?.subscriptions ?? []).some((p) => p.creditsPerMonth !== undefined);
  // A million tokens: dollars as before; on one wallet its credits under them.
  // `mine`: from the subscription's credits; a dash where the listed price is paid.
  const tokenPrice = (n: number | null | undefined, mine = false) => {
    if (n === null || n === undefined) return dim;
    if (!inCredits || !catalogue) return usd(n);
    return (
      <span className={mine ? "whitespace-nowrap font-medium text-success" : "whitespace-nowrap"}>
        {usdShown(n)}
        <span className="block text-xs font-normal text-fg-subtle">{$t("components.money.credits", { amount: creditsShown(n / catalogue.creditUsd), n: n / catalogue.creditUsd })}</span>
      </span>
    );
  };
  const yours = new Map((own?.prices ?? []).map((p) => [`${p.provider}:${p.model}`, p]));
  return (
    <>
      {rates && (
        <WideTable
          head={0}
          title={$t("usage.tabs.whatYouAreCharged")}
          minWidth="min-w-[520px]"
          columns={[{ label: $t("usage.tabs.meter") }, { label: $t("usage.tabs.rate"), align: "end" }, { label: $t("usage.tabs.inCredits"), align: "end" }]}
          rows={[
            ["vCPU", rates.vcpuUsdPerHour, $t("usage.tabs.perVcpuHour")],
            ["RAM", rates.ramUsdPerGibHour, $t("usage.tabs.perGibHour")],
            [$t("usage.tabs.sandboxDisk"), rates.diskUsdPerGibMonth, $t("usage.tabs.perGibMonth")],
            [$t("usage.tabs.storageOverYourPlanSAllowance"), rates.storageUsdPerGbMonth, $t("usage.tabs.perGbMonth")],
            [$t("usage.tabs.trafficIn"), rates.networkInUsdPerGb, $t("usage.tabs.perGb")],
            [$t("usage.tabs.trafficOut"), rates.networkOutUsdPerGb, $t("usage.tabs.perGb")],
          ].map(([name, rate, per]) => ({
            key: String(name),
            cells: [name, <span key="r">{usdExact(rate as number)} <span className="text-fg-subtle">{per}</span></span>, fmtCredits((rate as number) / rates.creditUsd)],
          }))}
        />
      )}
      {catalogue && sold && (
        <div className="mt-4">
          {/* The one subscription's sizes, as Billing → Plan sells them (27 Nov 2026): the same catalogue, every figure the console's. */}
          <WideTable
            head={0}
            title={$t("usage.tabs.subscriptionSizes")}
            minWidth="min-w-[560px]"
            columns={[
              { label: $t("usage.tabs.plan") }, { label: $t("usage.tabs.price"), align: "end" },
              ...(inCredits
                ? [{ label: $t("usage.tabs.creditsAMonth"), align: "end" as const }, { label: $t("usage.tabs.creditsAWeek"), align: "end" as const }, { label: $t("usage.tabs.claudePrice"), align: "end" as const }]
                : [{ label: $t("usage.tabs.modelAMonth"), align: "end" as const }]),
            ]}
            rows={(catalogue.subscriptions ?? []).map((p) => ({
              key: p.id,
              cells: [
                <span key="n" className="font-medium">{p.name}{p.id === planId && <Chip tone="good" className="ms-2">{$t("usage.tabs.yours")}</Chip>}</span>,
                $t("usage.tabs.per30Days", { usd: usd(p.priceUsd) }),
                ...(inCredits
                  ? [
                      p.creditsPerMonth === undefined ? dim : creditsFigure(p.creditsPerMonth),
                      p.creditsPerWeek === undefined ? dim : creditsFigure(p.creditsPerWeek),
                      p.claudeDiscount === undefined ? dim : $t("usage.tabs.claudeListOver", { discount: creditsFigure(p.claudeDiscount) }),
                    ]
                  // No monthly allowance set for the size (FOL-780): its plan-covered
                  // calls are refused, never "not limited".
                  : [p.model.monthUsd === null ? <span key="m" className="text-fg-subtle">{$t("usage.tabs.monthAllowanceNotConfigured")}</span> : usd(p.model.monthUsd)]),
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
          <WideTable
            head={0}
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
                    {t.minimum && <span className="block text-xs text-fg-subtle">{t.minimum === "1 minute" ? $t("usage.tabs.atLeastMinute") : $t("usage.tabs.atLeast", { minimum: t.minimum })}</span>}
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
          <WideTable
            head={1}
            title={$t("usage.tabs.tokensOnFoldrunSModelsProvider", { margin: String(catalogue.models.margin) })}
            minWidth={own ? "min-w-[900px]" : "min-w-[640px]"}
            columns={[{ label: $t("usage.tabs.provider") }, { label: $t("usage.tabs.model") }, { label: $t("usage.tabs.input1m"), align: "end" }, { label: $t("usage.tabs.output1m"), align: "end" }, { label: $t("usage.tabs.cacheRead1m"), align: "end" }, ...(own ? [{ label: $t("usage.tabs.yourInput1m"), align: "end" as const }, { label: $t("usage.tabs.yourOutput1m"), align: "end" as const }] : [])]}
            rows={catalogue.models.prices.flatMap(({ provider, model, fast, ...standard }) =>
              [standard, ...(fast ? [fast] : [])].map(m => ({
                key: `${provider}:${model}:${m === fast ? "fast" : "standard"}`,
                cells: [
                  provider,
                  <span key="m">
                    <span className="font-mono text-sm">{model}</span>
                    {m === fast && <Chip className="ms-2" tone="info">{$t("usage.tabs.fastTopUps")}</Chip>}
                    {m.over && <span className="block text-xs text-fg-subtle">{longPromptPrice(m.over, usd)}</span>}
                  </span>,
                  tokenPrice(m.inputPerMTok),
                  tokenPrice(m.outputPerMTok),
                  tokenPrice(m.cacheReadPerMTok),
                  ...(own ? (["inputPerMTok", "outputPerMTok"] as const).map((k) => tokenPrice(m === fast ? null : yours.get(`${provider}:${model}`)?.[k], true)) : []),
                ],
              })))}
          />
          {own && <p className="mt-2 max-w-3xl px-1 text-sm leading-relaxed text-fg-muted">{$t("usage.tabs.yourPriceNote", { discount: creditsFigure(own.discount) })}</p>}
        </div>
      )}
      {catalogue && catalogue.models.soon.length > 0 && (
        <Callout tone="info" className="mt-4">{$t("usage.tabs.comingToFoldrunSModels", { join: catalogue.models.soon.join(", ") })}</Callout>
      )}
    </>
  );
}

/** A platform tool's name, for a line that has no unit beside it. */
export function toolTitle(tool: string): string {
  return platformToolTitle(tool === "docs_read" ? "docs" : tool, "") ?? tool;
}

/** A platform tool's name in the reader's language (the catalogue's title is
 *  core's English): by tool and, for extract, by what it reads. */
function platformToolTitle(tool: string, unit: string): string | undefined {
  if (tool === "web_search") return $t("values.tool.web_search");
  if (tool === "web_fetch") return $t("values.tool.web_fetch");
  if (tool === "web_browse") return $t("values.tool.web_browse");
  if (tool === "docs") return $t("values.tool.docs");
  if (tool === "extract") {
    // What one charge covers, or the list has two rows of one name.
    if (/minute/.test(unit)) return $t("values.tool.extract_transcribe");
    if (unit === "scanned page") return $t("usage.tabs.extractScannedPage");
    return unit === "page" ? $t("usage.tabs.extractPage") : $t("values.tool.extract_text");
  }
  return undefined;
}

/** A price table with more columns than a phone holds: under `md` each row is
 *  its own block, `head`'s cell on top and every other one beside its column's
 *  name, so no price is off the side of the screen. */
function WideTable({ head, title, columns, rows, minWidth }: Pick<ComponentProps<typeof DataTable>, "title" | "columns" | "rows" | "minWidth"> & { head: number }) {
  return (
    <>
      <div className="hidden md:block"><DataTable title={title} columns={columns} rows={rows} minWidth={minWidth} /></div>
      <TableCard className="md:hidden">
        <p className="border-b border-line-faint px-4 py-2 text-[13px] text-fg-muted">{title}</p>
        <ul className="divide-y divide-line-faint">
          {rows.map((r) => (
            <li key={r.key} className="px-4 py-3 text-sm text-fg">
              {r.cells[head]}
              <dl className="mt-2 space-y-1.5">
                {columns.map((c, i) => i !== head && (
                  <div key={i} className="flex items-baseline justify-between gap-4">
                    <dt className="text-[13px] text-fg-muted">{c.label}</dt>
                    <dd className="text-end tabular-nums">{r.cells[i]}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </TableCard>
    </>
  );
}
