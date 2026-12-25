// The tool rows of both Observe pages (workspace and account). A row is a
// tool, titled by the qualified name it was recorded and grouped under
// (`mcp__foldrun_scripts__ask_person`, so a customer's script of that name is
// never foldrun's "Ask you"), or an HTTP route of an API ("GET /v1/customers"),
// which is a method and a path, shown exactly as recorded and never run
// through the tool resolver. The raw identity is the hover of a titled row.

import { $t, digits, figure } from "@/i18n";
import { toolLabel } from "@/components/tool-title";
import { isHttpRoute, type ToolRow } from "@/components/account-observe-model";
import type { Sampled, ToolStat } from "@/platform/observe";
import { Chip } from "@foldrun/ui/react/page";
import { Table, THead, TBody, TR, TH, TD } from "@foldrun/ui/react/table";
import { Tooltip } from "@foldrun/ui/react/tooltip";

const dash = <span className="text-fg-subtle">—</span>;

export const ms = (v: number | null) => (v === null ? "—" : figure(v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`));

// Deterministic grouping — toLocaleString on the server formats with the
// BOX's locale, and this page renders on the server.
export const num = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Characters as a reader sizes them: 52k, 1.2M. */
export const chars = (v: number | null) =>
  v === null ? "—" : figure(v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

/** p50 / p95 with the sample count they rest on, or just the worst case. */
export function Spread({ s, unit }: { s: Sampled; unit: (v: number | null) => string }) {
  if (s.n === 0) return <span className="text-fg-subtle">—</span>;
  if (s.p50 === null) {
    // Too few to summarise; the worst one is still a fact.
    return (
      <Tooltip label={$t("workspace.observe-page.sampleTooFewForPercentiles", { n: s.n, v1: s.n })}>
        <span className="text-fg-tertiary">
          ≤{unit(s.max)} <span className="text-fg-subtle">(n={digits(s.n)})</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip label={$t("workspace.observe-page.overSamples", { n: s.n })}>
      <span className="text-fg-tertiary">
        {unit(s.p50)} <span className="text-fg-subtle">/ p95 {unit(s.p95)}</span>
      </span>
    </Tooltip>
  );
}


/** One tool row's name: a route verbatim, any other tool as its title with the raw server and tool on hover. */
export function ObserveToolName({ tool, name }: { tool?: string; name: string }) {
  if (isHttpRoute({ tool, name })) return <span className="font-mono" data-kind="http">{name}</span>;
  const label = toolLabel(tool ?? name);
  return (
    <Tooltip label={label.hover}>
      <span data-kind="tool">{label.title}</span>
    </Tooltip>
  );
}

/** The workspace page's tools: calls, errors, latency, result size, who calls it. */
export function WorkspaceToolsTable({ tools }: { tools: ToolStat[] }) {
  return (
    <Table className="min-w-[640px]">
                  <THead>
                    <tr>
                      <TH>{$t("workspace.observe-page.tool")}</TH>
                      <TH className="text-end">{$t("workspace.observe-page.calls")}</TH>
                      <TH className="text-end">{$t("workspace.observe-page.errors")}</TH>
                      <TH>{$t("workspace.observe-page.latency")}</TH>
                      <Tooltip label={$t("workspace.observe-page.charactersEachResultPutIntoThe")}><TH>{$t("workspace.observe-page.resultSize")}</TH></Tooltip>
                      <TH>{$t("workspace.observe-page.calledBy")}</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {tools.map((t) => (
                      <TR key={t.tool ?? t.name}>
                        <TD className="text-xs text-fg"><ObserveToolName tool={t.tool} name={t.name} /></TD>
                        <TD className="text-end tabular-nums">{digits(t.calls)}</TD>
                        <TD className={`text-end tabular-nums ${t.errors ? "font-medium text-danger" : "text-fg-subtle"}`}>{t.errors || "—"}</TD>
                        <TD>
                          {t.measured === 0 ? (
                            <Tooltip label={$t("workspace.observe-page.thisToolDoesNotReportIts")}>
                              <span className="text-fg-subtle">
                                —
                              </span>
                            </Tooltip>
                          ) : (
                            <Spread s={t.ms} unit={ms} />
                          )}
                        </TD>
                        <Tooltip label={t.resultSize && t.resultSize.n > 0 ? $t("workspace.observe-page.charactersOverResultsOver10k", { v0: String(num(t.resultChars)), n: t.resultSize.n, heavyCalls: t.heavyCalls }) : $t("workspace.observe-page.noResultSizesRecordedYetFrom")} side="bottom">
                          <TD>
                            {t.resultSize && t.resultSize.n > 0 ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Spread s={t.resultSize} unit={chars} />
                                {t.heavyCalls > 0 && <Chip tone="warn">{$t("workspace.observe-page.heavy", { heavyCalls: t.heavyCalls })}</Chip>}
                              </span>
                            ) : (
                              dash
                            )}
                          </TD>
                        </Tooltip>
                        <TD className="text-xs text-fg-muted">{t.agents.join(", ")}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
  );
}

/** The account page's tools, merged across workspaces by their qualified identity. */
export function AccountToolsTable({ tools }: { tools: ToolRow[] }) {
  return (
    <Table>
                <THead>
                  <tr>
                    <TH>{$t("observe.page.tool")}</TH>
                    <TH className="text-end">{$t("observe.page.calls")}</TH>
                    <TH className="text-end">{$t("observe.page.errors")}</TH>
                    <TH className="text-end">{$t("observe.page.slowestP95")}</TH>
                    <TH>{$t("observe.page.usedBy")}</TH>
                  </tr>
                </THead>
                <TBody>
                  {tools.map((t) => (
                    <TR key={t.tool}>
                      <TD className="text-xs text-fg"><ObserveToolName tool={t.tool} name={t.name} /></TD>
                      <TD className="text-end tabular-nums">{digits(t.calls)}</TD>
                      <TD className={`whitespace-nowrap text-end tabular-nums ${t.errors ? "font-medium text-danger" : "text-fg-subtle"}`}>
                        {digits(t.errors)}
                        {t.errors > 0 && <span className="font-normal text-fg-subtle"> · {digits(Math.round((t.errors / t.calls) * 100))}%</span>}
                      </TD>
                      <Tooltip label={$t("observe.page.onlyToolsThatTimeThemselvesReport")}>
                        <TD className="text-end tabular-nums text-fg-muted">
                          {ms(t.p95ms)}
                        </TD>
                      </Tooltip>
                      <TD className="text-xs text-fg-muted">{t.workspaces.length === 1 ? t.workspaces[0] : `${t.workspaces.length} desks`}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
  );
}
