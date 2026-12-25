// How this account's model calls through the gateway went (FOL-581): by client
// and by model, then the newest calls one by one. Counts and words only — the
// page never shows what was said or done. A reply with several tool calls at
// once, or the same tool twice, is how "the app opens a window per step"
// shows up. Read from the same store as GET /v1/organization/diagnostics.

import { withLearnMore } from "@/components/learn-more";
import { DiagnosticsTraceCard } from "@/components/diagnostics-trace";
import { traceView } from "@/platform/gateway-trace";
import { can } from "@/platform/permissions";
import { viewerRole, viewerScope } from "@/server/users";
import fs from "node:fs";
import { Activity } from "lucide-react";
import { $t, figure } from "@/i18n";
import { Page, PageHeader, SectionTitle, EmptyState } from "@foldrun/ui/react/page";
import { DataTable } from "@foldrun/ui/react/table";
import { LocalTime } from "@/components/local-time";
import { fmtTokens } from "@/components/usage-format";
import { accountDir } from "@/lib/store";
import { gatewaySummary, recentGatewayCalls } from "@/platform/gateway-calls";
import { requestLocale } from "@/server/locale";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  await requestLocale();
  return { title: $t("observe.page.diagnosticsTitle") };
}

const secs = (ms: number) => figure(ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

export default async function DiagnosticsPage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  await requestLocale();
  const { tenant = "default" } = await searchParams;
  if (!fs.existsSync(accountDir(tenant))) return <Page><EmptyState icon={<Activity />} title={$t("observe.page.diagnosticsNoAccount")} /></Page>;
  // The whole account's calls: not for a member limited to some projects
  // (FOL-650), as GET /v1/organization/diagnostics refuses them.
  if ((await viewerScope()) !== null) return <Page><PageHeader title={$t("observe.page.diagnosticsTitle")} /><EmptyState icon={<Activity />} title={$t("observe.page.diagnosticsNeedsEveryWorkspace")} /></Page>;
  const [summary, calls, trace, role, scope] = await Promise.all([gatewaySummary(tenant, 7), recentGatewayCalls(tenant, { days: 1, limit: 100 }), traceView(tenant, 100), viewerRole(), viewerScope()]);
  const mayManage = (role === null || can(role, "project:manage")) && scope === null;
  const groups = (title: string, label: string, rows: typeof summary.byClient) => (
    <DataTable
      title={title}
      minWidth="min-w-[720px]"
      columns={[{ label }, { label: $t("observe.page.diagnosticsCalls"), align: "end" }, { label: $t("observe.page.diagnosticsFailed"), align: "end" }, { label: $t("observe.page.diagnosticsLimited"), align: "end" }, { label: $t("observe.page.diagnosticsP50P95"), align: "end" }, { label: $t("observe.page.diagnosticsTokens"), align: "end" }, { label: $t("observe.page.diagnosticsToolCalls"), align: "end" }, { label: $t("observe.page.diagnosticsParallel"), align: "end" }, { label: $t("observe.page.diagnosticsToolErrors"), align: "end" }]}
      rows={rows.map((r) => ({ key: String(r.key), cells: [<span key="k" className="font-medium">{String(r.key)}</span>, r.calls, r.failed || "—", r.limited || "—", `${secs(r.p50)} / ${secs(r.p95)}`, `${fmtTokens(r.inputTokens)} / ${fmtTokens(r.outputTokens)}`, r.toolCalls || "—", r.parallelRuns || "—", r.toolErrors || "—"] }))}
    />
  );
  return (
    <Page className="space-y-8 pb-16">
      <PageHeader title={$t("observe.page.diagnosticsTitle")} description={withLearnMore($t("observe.page.diagnosticsAbout"), "api-usage#diagnostics-how-your-model-calls-went")} />
      {summary.byClient.length === 0 ? <EmptyState icon={<Activity />} title={$t("observe.page.diagnosticsNone")} /> : (
        <>
          <section className="space-y-4">
          <SectionTitle title={$t("observe.page.diagnosticsLast7Days")} />
          {groups($t("observe.page.diagnosticsByClient"), $t("observe.page.diagnosticsClient"), summary.byClient)}
          {groups($t("observe.page.diagnosticsByModel"), $t("observe.page.diagnosticsModel"), summary.byModel)}
          </section>
          <section>
          <SectionTitle title={$t("observe.page.diagnosticsNewest")} />
          <DataTable
            minWidth="min-w-[820px]"
            columns={[{ label: $t("observe.page.diagnosticsWhen") }, { label: $t("observe.page.diagnosticsClient") }, { label: $t("observe.page.diagnosticsModel") }, { label: $t("observe.page.diagnosticsStatus"), align: "end" }, { label: $t("observe.page.diagnosticsTime"), align: "end" }, { label: $t("observe.page.diagnosticsToolsOffered"), align: "end" }, { label: $t("observe.page.diagnosticsToolCalls"), align: "end" }, { label: $t("observe.page.diagnosticsParallel"), align: "end" }, { label: $t("observe.page.diagnosticsToolErrors"), align: "end" }, { label: $t("observe.page.diagnosticsStop") }]}
            rows={calls.map((c) => ({ key: c.id, cells: [<LocalTime key="t" iso={c.at.toISOString()} className="whitespace-nowrap" />, <span key="c" className="whitespace-nowrap">{c.client}</span>, <span key="m" className="whitespace-nowrap">{c.model}</span>, c.status || "—", <span key="s" className="whitespace-nowrap">{secs(c.ms)}</span>, c.tools || "—", c.toolCalls || "—", c.parallelCalls > 1 ? c.parallelCalls : "—", c.toolErrors || "—", c.stopReason ?? "—"] }))}
          />
          </section>
        </>
      )}
      <DiagnosticsTraceCard tenant={tenant} on={trace.on} until={trace.until} mayManage={mayManage} />
      {mayManage && (trace.on || trace.steps.length > 0) && (
        <section>
          <SectionTitle title={$t("components.diagnostics-trace.stepsTitle")} />
          {trace.steps.length === 0 ? <p className="text-sm text-fg-muted">{$t("components.diagnostics-trace.stepsNone")}</p> : (
            <DataTable
              minWidth="min-w-[720px]"
              columns={[{ label: $t("observe.page.diagnosticsWhen") }, { label: $t("observe.page.diagnosticsClient") }, { label: $t("components.diagnostics-trace.tool") }, { label: $t("components.diagnostics-trace.input") }]}
              rows={(trace.steps as Array<{ id: string; at: Date; client: string; tool: string; input: string }>).map((t) => ({ key: t.id, cells: [<LocalTime key="t" iso={t.at.toISOString()} />, t.client, t.tool, <code key="i" className="break-all text-xs">{t.input}</code>] }))}
            />
          )}
        </section>
      )}
    </Page>
  );
}
