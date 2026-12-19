// Account-wide runs — every workspace your API key can see. The per-workspace
// view lives at /dashboard/<workspace>/runs and keeps the workspace nav.

import { $t } from "@/i18n";
import { RunSearch, RunQuery } from "@/components/run-search";
import { parseRunFilter, matchesRunFilter, isEmptyFilter } from "@/lib/runs-filter";
import { SEARCH_KEYS } from "@/components/run-views-model";
import { runChargesFor, runCharge, runSettled } from "@/server/run-charges";
import { listApiKeys } from "@/server/auth";
import { a2aKeyLabels } from "@/components/a2a-model";
import { listAllRuns, runDisplayStatus } from "@/lib/store";
import { viewerRole, viewerScope } from "@/server/users";
import { runFor, withoutPayer } from "@/server/run-links";
import { scopeAllows } from "@/platform/scope";
import { AutoRefresh } from "../run-button";
import Link from "@foldrun/ui/react/link";
import { Play } from "lucide-react";
import { Page, PageHeader, EmptyState } from "@foldrun/ui/react/page";
import { Pager } from "@foldrun/ui/react/pager";
import { buttonVariants } from "@foldrun/ui/react/button";
import {
  RunFilters,
  RunStats,
  RunsTable,
  whatRan,
  runSearchText,
  type RunRow,
  filterByWindow,
  pageOf,
  RUNS_PAGE_SIZE,
} from "@/components/runs-table";
import { RunsSelection } from "@/components/runs-bulk";
import { filterByQuery } from "@foldrun/ui/react/list-search-model";

import { requestLocale } from "@/server/locale";
import { listText } from "@/components/list-text";
export const dynamic = "force-dynamic";

export default async function RunsPage({
  searchParams,
}: {
  searchParams: Promise<{
    tenant?: string;
    workspace?: string;
    flow?: string;
    status?: string;
    since?: string;
    page?: string;
    q?: string;
    tool?: string;
    tool_error?: string;
    agent?: string;
    model?: string;
    min_tokens?: string;
    min_secs?: string;
    context?: string;
  }>;
}) {
  await requestLocale();
  const {
    tenant = "default",
    workspace: workspaceFilter,
    flow: flowFilter,
    status: statusFilter,
    since,
    page: pageParam,
    q = "",
  } = await searchParams;

  const scope = await viewerScope();
  // As the viewer may read them (FOL-657, Codex): a failure explanation kept
  // whole in the index may quote a release link. No session is dev mode.
  const role = await viewerRole();
  const stored = listAllRuns(tenant).filter((r) => scopeAllows(scope, r.workspace));
  const all: RunRow[] = stored.map((r) => (role === null ? withoutPayer(r) : runFor(r, { role })));
  // Nothing has ever run here: no stats and filters over nothing — the way
  // to a first run instead (the welcome flow's First run).
  if (!all.length) {
    return (
      <Page>
        <PageHeader title={$t("runs.page.allRuns")} description={$t("runs.page.everyRunAcrossEveryWorkspaceIn")} />
        <EmptyState
          icon={<Play />}
          title={$t("runs.page.noRunsYet")}
          description={$t("runs.page.aRunIsAFlowS")}
          action={
            <Link href={`/dashboard/welcome?step=run${tenant !== "default" ? `&tenant=${tenant}` : ""}`} className={buttonVariants({ variant: "primary", size: "md" })}>
              {$t("runs.page.runYourFirstFlow")}
            </Link>
          }
        />
      </Page>
    );
  }
  const chargesFor = await runChargesFor(tenant, stored);
  // Runs an outside agent started read "A2A · <key label>".
  const a2aLabels = all.some((r) => r.a2a || r.trigger === "a2a") ? a2aKeyLabels(await listApiKeys(tenant)) : {};

  // Choices come from the data, and each dimension's options are computed
  // from the runs the OTHER filters leave — so a chip is never offered that
  // would return an empty table.
  const workspaces = [...new Set(all.map((r) => r.workspace))].sort();
  const inWorkspace = workspaceFilter ? all.filter((r) => r.workspace === workspaceFilter) : all;
  const flows = [...new Set(inWorkspace.map((r) => whatRan(r.flow)))].sort();

  let runs = inWorkspace;
  if (flowFilter) runs = runs.filter((r) => whatRan(r.flow) === flowFilter);
  // Display status, not raw: a stopped run is `failed` on disk, and a filter
  // that disagrees with the badge in the row it filters is a bug people
  // report as "the filter is broken".
  if (statusFilter) runs = runs.filter((r) => runDisplayStatus(r) === statusFilter);
  runs = filterByQuery(filterByWindow(runs, since), q, runSearchText);
  // Search by what happened inside a run (FOL-72 step 9).
  const sp = await searchParams;
  const searchKept = Object.fromEntries(SEARCH_KEYS.map((k) => [k, (sp as Record<string, string | undefined>)[k] || undefined]));
  const { filter } = parseRunFilter({ get: (k: string) => (sp as Record<string, string | undefined>)[k] ?? null });
  if (!isEmptyFilter(filter)) runs = runs.filter((r) => matchesRunFilter(r as unknown as Parameters<typeof matchesRunFilter>[0], filter));

  const { rows, pages, page } = pageOf(runs, Number(pageParam) || 1);
  const tenantParam = tenant !== "default" ? `&tenant=${tenant}` : "";
  const current = { workspace: workspaceFilter, flow: flowFilter, status: statusFilter, since, q: q || undefined, ...searchKept };
  const filterQs = Object.entries(current)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join("&");

  return (
    <Page>
      <AutoRefresh active={runs.some((r) => r.status === "running" || r.status === "queued")} />
      <PageHeader title={$t("runs.page.allRuns")} description={$t("runs.page.everyRunAcrossEveryWorkspaceIn")} />

      <RunStats runs={runs} chargedUsd={runs.reduce((n, r) => n + runCharge(r, chargesFor(r)), 0)} />

      <div className="mb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <RunQuery value={q} placeholder={$t("runs.page.searchRunsIdFlowWorkspaceHeadline")} className="min-w-48 flex-1" />
          {/* Keyed by the search, so a saved view, back and forward reset its
              fields to what the URL says (Codex review). */}
          <RunSearch key={JSON.stringify(searchKept)} tenant={tenant} />
        </div>
        <RunFilters
          base="/dashboard/runs"
          current={current}
          workspaces={workspaces}
          flows={flows}
          tenantParam={tenantParam}
          total={runs.length}
        />
      </div>

      <RunsSelection
        tenant={tenant}
        runs={rows.map((r) => ({ workspace: r.workspace, id: r.id, status: runDisplayStatus(r) }))}
      >
        <RunsTable
          runs={rows}
          money={Object.fromEntries(rows.map((r) => [r.id, { usd: runCharge(r, chargesFor(r)), charged: runSettled(r, chargesFor(r)) }]))}
          a2aLabels={a2aLabels}
          tenant={tenant}
          tenantParam={tenantParam}
          emptyDescription={$t("runs.page.nothingMatchesTheseFiltersClearOne")}
        />
      </RunsSelection>
      <Pager text={listText()}
        base={`/dashboard/runs${filterQs ? `?${filterQs}` : ""}`}
        page={page}
        pages={pages}
        total={runs.length}
        pageSize={RUNS_PAGE_SIZE}
        tenantParam={tenantParam}
        labels={[$t("components.list-text.newerRuns"), $t("components.list-text.olderRuns")]}
      />
    </Page>
  );
}
