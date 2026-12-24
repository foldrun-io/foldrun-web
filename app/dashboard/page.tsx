import { projectMoveNames } from "@/platform/project-move-fence";
// The account overview. Top to bottom, the questions a person running
// agents asks, each answered once:
//
//   the status line   — is it all right, what is running, what is next, money
//   Needs attention   — what is broken or waiting, platform's fault or desk's
//   Now & next        — running now and the next fires
//   Desks             — every workspace, its last runs as a strip
//
// It used to answer most of these two or three times (Alerts beside Needs
// attention, Recent runs beside the heartbeat, the heartbeat beside the
// workspace cards), each block added on top of the last. mission-control.tsx
// holds the pieces, which the workspace page shares.

import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { viewerScope } from "@/server/users";
import { scopeAllows } from "@/platform/scope";
import { listWorkspaces, listAllRuns } from "@/lib/store";
import { platform } from "@/lib/platform";
import { workspaceBudgetStanding } from "@/platform/limits";
import { walletNotice } from "@/server/billing-notices";
import { upcomingRuns } from "@/platform/scheduler";
import { avatarUrl } from "@/platform/avatars";
import { CreateForm } from "@/components/create";
import { DemoButton } from "./demo-button";
import { alertsFor, nowMs } from "@/components/overview-model";
import { AttentionPanel, Cells, NowNext, SpendPanel, outcomeRing } from "@/components/mission-control";
import { deskRows } from "@/components/desks-model";
import { needsList, heartbeats, nowBoard, spendWithin, fmtSpan, DAY_MS } from "@/components/mission-model";
import { accountIssues } from "@/server/issues";
import { runLite } from "@/server/run-lite";
import { runChargesFor } from "@/server/run-charges";
import { AutoRefresh } from "./run-button";
import { ImportPackageButton } from "@/components/package-buttons";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifySession, SESSION_COOKIE, viewerRole } from "@/server/users";
import { can } from "@/platform/permissions";
import { onboardingFor, onboardingPrefs } from "@/server/onboarding";
import { OnboardingCard, OnboardingReopen } from "@/components/onboarding-card";
import { SharedSessions } from "@/components/shared-sessions";
import Link from "@foldrun/ui/react/link";
import { Boxes, CircleDashed, Clock3, ListChecks, Plus } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { OUTCOME } from "@/components/outcome-model";
import { fmtIn } from "@/components/workspace-overview-model";
import { moneyShortAt } from "@/components/money";
import { creditsRate } from "@/lib/run-budget";
import { Page, ResourceCard, EmptyState } from "@foldrun/ui/react/page";
import { SplitOverview } from "@foldrun/ui/react/overview";
import { Status, StatusDot } from "@/components/status";
import { buttonVariants } from "@foldrun/ui/react/button";
import type { Row } from "@foldrun/ui/react/list";

import { requestLocale } from "@/server/locale";
export const dynamic = "force-dynamic";

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; create?: string; import?: string }>;
}) {
  await requestLocale();
  const { tenant = "default", create, import: importing } = await searchParams;
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const now = nowMs();

  // A member scoped to some workspaces sees only those, here as everywhere.
  const scope = await viewerScope();
  const { retired } = await projectMoveNames(tenant);
  const workspaces = listWorkspaces(tenant).filter((w) => !retired.has(w.name) && scopeAllows(scope, w.name));
  const runs = listAllRuns(tenant).filter((r) => scopeAllows(scope, r.workspace));
  // The balance and its alert are billing's to word (billing-notices.ts);
  // without billing there are none.
  const wallet = platform.edition() === "hosted" ? await walletNotice(tenant, tenant !== "default" ? `tenant=${tenant}` : "", scope === null) : null;

  const nearCap: { workspace: string; spent: number; budget: number; label: string }[] = [];
  for (const w of workspaces) {
    const standing = await workspaceBudgetStanding(tenant, w.name);
    if (!standing.budget) continue;
    if (standing.spentUsd >= standing.budget.usd * 0.8) {
      nearCap.push({ workspace: w.name, spent: standing.spentUsd, budget: standing.budget.usd, label: standing.label! });
    }
  }
  // Money only: approvals and failures are listed run by run above them.
  const money = alertsFor({
    wallet: wallet?.alert ?? null,
    nearCap,
    qs: tenant !== "default" ? `tenant=${tenant}` : "",
    creditsPerUsd: creditsRate(),
  });

  // Every run reduced once, read four ways.
  const chargesFor = await runChargesFor(tenant, runs);
  const lite = runs.map((r) => runLite(r, chargesFor(r)));
  const board = nowBoard(lite, now);
  // Waiting and stuck from the runs; failures, BLOCKED, BAD and platform
  // causes as issues, open until a person resolves them (FOL-54 step 3).
  const needs = needsList(lite, await accountIssues(tenant, scope, now, lite), now);
  const beats = heartbeats(workspaces.map((w) => w.name), lite, now, 20);
  const upcoming = upcomingRuns(tenant, 500).filter((u) => scopeAllows(scope, u.workspace));
  const desks = deskRows(
    workspaces.map((w) => ({ ...w, avatar: avatarUrl(tenant, "workspace", w.name) ?? undefined })),
    beats,
    upcoming,
  );
  const rest = tenant !== "default" ? `&tenant=${tenant}` : "";
  // Getting started: derived from the account, hidden per person.
  const person = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  const prefs = onboardingPrefs(person?.prefs);
  const onboarding = await onboardingFor(tenant, scope, prefs.hidden);
  const onboardingHidden = Boolean(prefs.dismissedAt);
  // A first-timer in an account with nothing in it starts in the welcome
  // flow, once: it records that they saw it, and they are never sent again.
  // Not when the page was asked to open a dialog, nor for someone who cannot
  // make a workspace, nor for a person who has hidden getting started.
  const role = person ? await viewerRole() : null;
  if (person && !workspaces.length && !prefs.welcomedAt && !onboardingHidden && !create && !importing && (role === null || can(role, "project:manage"))) {
    redirect(`/dashboard/welcome${qs}`);
  }
  const fresh = workspaces.length === 0;
  const showCard = !onboardingHidden && !onboarding.complete;

  const spendHref = `/dashboard/usage${qs}`;
  const rows: Row[] = desks.map((d) => {
    const last = d.beat.last;
    const ring = outcomeRing(last?.outcome);
    const href = `/dashboard/${d.name}${qs}`;
    const mark = <Avatar name={d.name} src={d.avatar ?? null} size="lg" square />;
    const lastLine = last ? (
      <>
        <StatusDot outcome={last.outcome} label="" />
        <span className="truncate">
          {$t("dashboard.page.ago", { what: last.what, label: OUTCOME[last.outcome].label, fmtSpan: fmtSpan(now - Date.parse(last.startedAt)) })}
        </span>
      </>
    ) : (
      <>
        <CircleDashed />
        <span className="truncate">{$t("dashboard.page.noRunsYet")}</span>
      </>
    );
    const nextLine = d.next ? (
      <>
        <Clock3 />
        <span className="truncate">
          {d.next.flow} {fmtIn(Math.max(0, Date.parse(d.next.at) - now))}
        </span>
      </>
    ) : null;
    return {
      key: d.name,
      search: [d.name, d.description, last?.what, last?.headline, d.next?.flow].filter(Boolean).join(" "),
      href,
      icon: <Avatar name={d.name} src={d.avatar ?? null} size="sm" square />,
      name: d.name,
      sub: d.description || $t("dashboard.page.agentsFlows", { agents: String(d.agents), flows: String(d.flows) }),
      cells: {
        status: <Status outcome={last?.outcome ?? "quiet"} label={last ? undefined : $t("dashboard.page.noRuns")} />,
        runs: <Cells beat={d.beat} n={12} tenant={tenant} />,
        next: d.next ? `${d.next.flow} ${fmtIn(Math.max(0, Date.parse(d.next.at) - now))}` : undefined,
        spend: moneyShortAt(d.beat.spend7dUsd, creditsRate()),
      },
      card: (
        <ResourceCard
          href={href}
          mark={mark}
          name={d.name}
          sub={$t("dashboard.page.agentFlow", { agents: String(d.agents), v1: d.agents, flows: String(d.flows), v3: d.flows })}
          status={d.beat.live ? "busy" : ring}
          statusLabel={d.beat.live ? `${d.beat.live} running` : last ? OUTCOME[last.outcome].hint : $t("dashboard.page.noRunsYet2")}
          lines={[lastLine, ...(nextLine ? [nextLine] : [])]}
        />
      ),
    };
  });

  return (
    <Page>
      {/* The create dialog has no button of its own on this page — Create
          new and the workspace switcher open it through ?create=project. */}
      <CreateForm
        noun={$t("common.workspaceOne")}
        placeholder="marketing"
        hint={$t("dashboard.page.itsOwnAgentsFlowsSecretsAnd")}
        tenant={tenant}
        options={[{ where: "account", label: $t("dashboard.page.account"), target: { endpoint: "/v1/projects", body: { template: true, ifAbsent: true } } }]}
        trigger={false}
        autoOpen={create === "project"}
        starter="new"
      />
      {/* Same idea for a package: Create new → Import workspace opens it through ?import=project. */}
      {importing === "project" && (
        <div className="hidden">
          <ImportPackageButton tenant={tenant} newWorkspace autoOpen />
        </div>
      )}
      {/* Live rows repaint themselves; the timer is for the board around them. */}
      <AutoRefresh active={board.length > 0} />
      <h1 className="sr-only">{$t("dashboard.page.workspace")}</h1>
      <SplitOverview
        search={$t("dashboard.page.searchWorkspace")}
        title={$t("dashboard.page.workspace")}
        actions={
          <Link href={`/dashboard?create=project${rest}`} className={buttonVariants({ variant: "secondary" })}>
            <Plus aria-hidden />
            {$t("dashboard.page.newWorkspace")}
          </Link>
        }
        columns={[
          { key: "status", header: $t("dashboard.page.lastRun") },
          { key: "runs", header: $t("dashboard.page.recentRuns"), hide: "lg" },
          { key: "next", header: $t("dashboard.page.next"), hide: "md" },
          { key: "spend", header: $t("dashboard.page.7Days"), align: "end", hide: "sm" },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={<Boxes />}
            title={$t("dashboard.page.noWorkspaceYet")}
            description={withLearnMore($t("dashboard.page.aWorkspaceHoldsItsOwnAgents"), "getting-started")}
            action={
              <>
                <DemoButton tenant={tenant} exists={false} then={`/dashboard/welcome?step=run${rest}`} label={$t("dashboard.page.tryTheDemoPipeline")} variant="primary" />
                <Link href={`/dashboard/welcome${qs}`} className={buttonVariants({ variant: "secondary", size: "md" })}>
                  <ListChecks aria-hidden />
                  {$t("dashboard.page.setUpStepByStep")}
                </Link>
              </>
            }
          />
        }
        left={
          fresh && !showCard && !needs.length && !money.length ? undefined : (
          <>
            {showCard && <OnboardingCard data={onboarding} qs={qs} canDismiss={Boolean(person)} />}
            {/* A new account has nothing to spend, watch or fix: no wall of
                empty panels, only the way in. */}
            {!fresh && (
              <SpendPanel
                dayUsd={spendWithin(lite, now, DAY_MS)}
                weekUsd={spendWithin(lite, now, 7 * DAY_MS)}
                balanceUsd={wallet?.balanceUsd ?? null}
                href={spendHref}
                balanceHref={`/dashboard/billing${qs}`}
              />
            )}
            {(!fresh || needs.length > 0 || money.length > 0) && (
              <AttentionPanel items={needs} alerts={money} tenant={tenant} issuesHref={`/dashboard/issues${qs}`} accountWide={scope === null} />
            )}
            {!fresh && <NowNext board={board} upcoming={upcoming} now={now} tenant={tenant} runsHref={`/dashboard/runs?status=running${rest}`} />}
          </>
          )
        }
      />
      {/* The shared sessions this person can join, in every team they are in (FOL-688): a person's, not a support view's. */}
      {person && !person.viewAs && !person.session?.audience && <SharedSessions />}
      {onboardingHidden && !onboarding.complete && (
        <div className="mt-8">
          <OnboardingReopen done={onboarding.done} total={onboarding.total} />
        </div>
      )}
    </Page>
  );
}
