// Workspace settings: what belongs to this one workspace — its name, the
// endpoint its runs ride, its secrets, its triggers, and the way to delete
// it. cloudhost's settings: a narrow column of cards, tabs by ?tab=, the
// Danger zone last.

import { withLearnMore } from "@/components/learn-more";
import { readWorkspaceFileVia } from "@/lib/workspace-revisions";
import { createHash } from "node:crypto";
import { GuardedEditor } from "@/components/guarded-editor";
import { MoreMenu } from "@/components/versions";
import { $rich, $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import path from "node:path";
import { configMatter } from "@/lib/matter";
import { notFound } from "next/navigation";
import { DeleteButton } from "../../manage";
import { buttonVariants } from "@foldrun/ui/react/button";
import { workspaceDir, listFlows, parseProvider, accountDir, listWorkspaces } from "@/lib/store";
import { listSecrets } from "@/lib/secrets";
import { secretHealth, healthKey } from "@/lib/secret-health";
import { parseCron } from "@/platform/scheduler";
import { projectMoveViewerId } from "@/server/project-move";
import { moveReceipt, projectMoveOffersEnabled } from "@/server/project-move-offers";
import { projectMoveForSettings } from "@/platform/project-move-offers";
import { viewerRole, viewerScope } from "@/server/users";
import { can } from "@/platform/permissions";
import { workspaceBudgetStanding, accountCompute, computeHeld, roomWaiting, workspaceCompute } from "@/platform/limits";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { defaultsOf, accountDefaultsFor } from "@/components/defaults-model";
import { BudgetCard, TimezoneCard, NotifyCard, NetworkEnforceCard, OwnerCard, AlertsCard, JudgeCard, ComputeCard } from "@/components/defaults-cards";

import { Page, PageHeader, SettingsCard, EmptyState, Chip, Tag } from "@foldrun/ui/react/page";
import { OnThisPage, PageSection } from "@/components/page-sections";
import { CalendarClock, Webhook, Zap } from "lucide-react";
import { WorkspaceIdentity } from "@/components/workspace-identity";
import { AvatarEditor } from "@/components/avatar";
import { avatarUrl } from "@/platform/avatars";
import { setting } from "@/platform/settings";
import { SettingsSection } from "@/components/settings-shell";
import { ExportLink, ImportPackageButton } from "@/components/package-buttons";
import { connectionStatus } from "@/platform/oauth-connections";
import { listOAuthClients } from "@/platform/oauth-clients";
import { Connections } from "../../settings/connections";
import { PauseCard } from "@/components/pause-card";
import { ProjectMove } from "@/components/project-move";
import { ProjectRepo } from "@/components/project-repo";
import { pauseView } from "@/server/pause";

import { freshenDashboardProject } from "@/server/fresh";
import { requestLocale } from "@/server/locale";
export const dynamic = "force-dynamic";


export default async function WorkspaceSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string }>;
  searchParams: Promise<{ tenant?: string; tab?: string; add?: string }>;
}) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant, add } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  const moveViewerId = await projectMoveViewerId(tenant);
  const offersEnabled = projectMoveOffersEnabled();
  const moveOffer = moveViewerId ? await projectMoveForSettings(tenant, workspace) : null;

  // With each secret's health, keyed as GET /v1/secrets keys it — an
  // inherited account secret's health is the account entry's, not this one's.
  const health = await secretHealth(tenant);
  const secrets = listSecrets(tenant, workspace).map((s) => ({
    ...s,
    health: health[healthKey(s.name, s.scope === "workspace" ? "workspace" : "account", workspace)] ?? null,
  }));
  const flows = listFlows(tenant, workspace);
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const rest = tenant !== "default" ? `&tenant=${tenant}` : "";
  const scheduled = flows.filter((f) => f.trigger === "schedule" && f.schedule);
  const hooks = flows.filter((f) => f.trigger === "webhook");
  const role = await viewerRole();
  const managesWorkspace = role === null || can(role, "project:manage");
  const { budget, spentUsd: spent } = await workspaceBudgetStanding(tenant, workspace);
  const own = defaultsOf(readAgentsMdKeys(workspaceDir(tenant, workspace)));
  // The account's, as GET /v1/organization/defaults answers this person: limited to
  // some workspaces, its notify URL is "set", not shown (30 Oct 2026).
  const scope = await viewerScope();
  const inherited = accountDefaultsFor(defaultsOf(readAgentsMdKeys(accountDir(tenant))), scope);
  const endpoint = `/v1/projects/${workspace}`;
  const halt = await pauseView(tenant, workspace);

  // Which endpoint this workspace's model calls ride, resolved the way the
  // runner resolves it: the workspace's provider block, else the account's,
  // else the platform's. Read-only: a provider is a block in AGENTS.md, and
  // this card exists so nobody has to know that to answer "what will my
  // runs use?". The platform's own gateway stays unnamed on purpose.
  const frontOf = (base: string): Record<string, unknown> => {
    try {
      return configMatter(fs.readFileSync(path.join(base, "AGENTS.md"), "utf8")).data as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const wsProvider = parseProvider(frontOf(workspaceDir(tenant, workspace)).provider);
  const acctProvider = wsProvider?.baseUrl ? null : parseProvider(frontOf(accountDir(tenant)).provider);
  const effective = wsProvider?.baseUrl
    ? { label: wsProvider.baseUrl, source: $t("workspace.settings-page.thisWorkspaceSAgentsMd"), models: wsProvider.models }
    : acctProvider?.baseUrl
      ? { label: acctProvider.baseUrl, source: $t("workspace.settings-page.theAccountSAgentsMd"), models: acctProvider.models }
      : { label: $t("workspace.settings-page.theAccountSModelProvider"), source: $t("workspace.settings-page.settingsModels"), models: {} as Record<string, string> };
  const remaps = Object.entries(effective.models ?? {});
  // Edited here, on this page (owner, 12 Dec 2026): Files is only a way in.
  const agentsMd = "#agents-md";
  // Handed to its editor as read now, with its version: a timezone or
  // description saved beside it refreshes this, and a clean editor takes it.
  let projectAgentsMd = "";
  let projectAgentsMdSha: string | null = null;
  // Empty only when there is no file yet (saved only while there is still
  // none); a read that fails shows as an error, never as an empty file (Codex).
  let projectAgentsMdUnreadable = false;
  // The file the runner reads: AGENTS.md, else an older project's project.md
  // (core agents-md.ts) — never a new AGENTS.md laid over project.md (Codex).
  const wsDir = workspaceDir(tenant, workspace);
  const projectFileName = !fs.existsSync(path.join(wsDir, "AGENTS.md")) && fs.existsSync(path.join(wsDir, "project.md")) ? "project.md" : "AGENTS.md";
  try {
    projectAgentsMd = await readWorkspaceFileVia(tenant, workspace, projectFileName);
    projectAgentsMdSha = createHash("sha256").update(projectAgentsMd, "utf8").digest("hex");
  } catch {
    if (fs.existsSync(path.join(wsDir, projectFileName))) projectAgentsMdUnreadable = true;
  }


  return (
    <Page className="pb-16">
      <PageHeader
        className="mb-6"
        title={$t("workspace.settings-page.settings")}
        // Versions of the project's own file (AGENTS.md), the one thing on this page that is a file.
        actions={<MoreMenu target={{ tenant, source: { workspace }, path: projectFileName }} label={$t("components.versions.moreFor", { name: projectFileName })} />}
        description={
          <>
            {$rich("workspace.settings-page.whatBelongsToAloneKeysAccount", { workspace: workspace, span: (chunks) => <span className="font-mono text-fg-secondary">{chunks}</span>, link: (chunks) => <Link href={`/dashboard/settings${qs}`} className="font-medium text-link underline underline-offset-2">{chunks}</Link> })}
          </>
        }
      />
      {/* One page, no tabs (owner, 13 Dec 2026): its parts stacked, linked
          from the top; an old `?tab=` or `#section` link scrolls to its place. */}
      <OnThisPage
        label={$t("workspace.settings-page.settings")}
        items={[
          { id: "general", label: $t("workspace.settings-page.general") },
          { id: "policies", label: $t("workspace.settings-page.policies") },
          { id: "secrets", label: $t("workspace.settings-page.secrets"), badge: secrets.length || undefined },
          { id: "triggers", label: $t("workspace.settings-page.triggers"), badge: scheduled.length + hooks.length || undefined },
        ]}
      />

      <PageSection id="general" title={$t("workspace.settings-page.general")}>
        <div>
          <SettingsSection id="general">
            <WorkspaceIdentity
              tenant={tenant}
              workspace={workspace}
              description={listWorkspaces(tenant).find((w) => w.name === workspace)?.description ?? ""}
              webhookFlows={hooks.map((f) => f.name)}
            />
            <SettingsCard title={$t("workspace.settings-page.picture")} description={$t("workspace.settings-page.shownOnTheWorkspaceSCard")}>
              <AvatarEditor kind="workspace" id={workspace} name={workspace} src={avatarUrl(tenant, "workspace", workspace)} tenant={tenant} square />
            </SettingsCard>
            <TimezoneCard endpoint={endpoint} tenant={tenant} initial={own.timezone} inherited={inherited.timezone} />
          </SettingsSection>

          <SettingsSection id="provider">
            <SettingsCard
              title={$t("workspace.settings-page.modelProvider")}
              description={
                <>
                  {withLearnMore($rich("workspace.settings-page.whereThisTermSModelCalls", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code> }), "providers")}
                </>
              }
              hint={
                <Link href={`/dashboard/docs/providers${qs}`} className="text-link underline underline-offset-2">
                  {$t("workspace.settings-page.providersReference")}
                </Link>
              }
              footer={
                <Link href={agentsMd} className={buttonVariants({ variant: "secondary" })}>
                  {$t("workspace.settings-page.editAgentsMd")}
                </Link>
              }
            >
              <div className="rounded-md border border-line bg-sunken px-3 py-2">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <code className="break-all font-mono text-sm text-fg">{effective.label}</code>
                  <span className="text-xs text-fg-muted">{$t("workspace.settings-page.setBy", { source: effective.source })}</span>
                </div>
                {remaps.length > 0 && <p className="mt-1.5 font-mono text-xs text-fg-muted">{remaps.map(([tier, id]) => `${tier} → ${id}`).join(" · ")}</p>}
              </div>
            </SettingsCard>
          </SettingsSection>

          <SettingsSection id="agents-md" title="AGENTS.md">
            <SettingsCard title={$t("workspace.settings-page.projectAgentsMd")} description={withLearnMore($t("workspace.settings-page.projectAgentsMdBlurb"), "projects")}>
              {projectAgentsMdUnreadable ? (
                <p className="text-sm text-danger">{$t("workspace.settings-page.projectAgentsMdUnreadable")}</p>
              ) : (
                <GuardedEditor workspace={workspace} tenant={tenant} path={projectFileName} rows={18} hideSibling bare initialContent={projectAgentsMd} fileSha={projectAgentsMdSha} />
              )}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection id="repository">
            <ProjectRepo builtinEnabled={setting("git.enabled") === true} workspace={workspace} canEdit={role === null || can(role, "project:write")} gitHref={`/dashboard/settings?tab=advanced${rest}#git`} />
          </SettingsSection>

          <SettingsSection id="export">
            <SettingsCard
              title={$t("workspace.settings-page.exportAndImport")}
              description={withLearnMore($t("workspace.settings-page.thisWorkspaceAsAZipAgents"), "projects#export-and-import")}
              hint={$t("workspace.settings-page.importPreviewsWhatItAddsAnd")}
              footer={
                <>
                  <ImportPackageButton tenant={tenant} workspace={workspace} />
                  <ExportLink workspace={workspace} label={$t("workspace.settings-page.exportWorkspace")} />
                </>
              }
            />
          </SettingsSection>

          {moveViewerId && (
            <SettingsSection id="move">
              <ProjectMove tenant={tenant} workspace={workspace} userId={moveViewerId}
                offersEnabled={offersEnabled} initialOffer={moveOffer ? moveReceipt(moveOffer, "outgoing") : undefined} />
            </SettingsSection>
          )}

          <SettingsSection id="danger">
            <SettingsCard
              danger
              title={$t("workspace.settings-page.deleteThisWorkspace")}
              description={$t("workspace.settings-page.itsAgentsFlowsRunsSecretsAnd")}
              hint={$t("workspace.settings-page.theLedgerKeepsWhatItsRuns")}
              footer={<DeleteButton variant="button" endpoint={`/v1/projects/${workspace}`} tenant={tenant} confirmText={$t("workspace.settings-page.deleteWorkspaceAndEverythingInIt", { workspace: String(workspace) })} redirectTo={`/dashboard${qs}`} />}
            />
          </SettingsSection>
        </div>
      </PageSection>

      <PageSection id="policies" title={$t("workspace.settings-page.policies")}>
        <div>
          <SettingsSection id="governance" title={$t("workspace.settings-page.governance")} description={withLearnMore($t("workspace.settings-page.whoAnswersForThisWorkspaceS"), "four-jobs")}>
            {halt.workspace || halt.account ? <PauseCard workspace={workspace} tenant={tenant} scope="workspace" own={halt.workspace ?? null} heldByAccount={halt.account} mayManage={managesWorkspace} /> : null}
            <OwnerCard endpoint={endpoint} tenant={tenant} initial={own.owner} inherited={inherited.owner} />
            <BudgetCard endpoint={endpoint} tenant={tenant} initial={budget} spent={spent} />
            {/* This workspace's own pool (27 Oct 2026): what its running steps may hold together, inside the account's. */}
            <ComputeCard
              endpoint={endpoint}
              tenant={tenant}
              level="workspace"
              initial={own.compute}
              pool={workspaceCompute(tenant, workspace)}
              outer={await accountCompute(tenant)}
              inUse={computeHeld(tenant, [workspace]).workspaces[workspace] ?? { vcpu: 0, memGiB: 0, diskGiB: 0, steps: 0 }}
              waiting={roomWaiting(tenant, [workspace])}
            />
          </SettingsSection>

          <SettingsSection id="guardrail" title={$t("workspace.settings-page.guardrail")} description={withLearnMore($t("workspace.settings-page.whatThisWorkspaceSAgentsMay"), "network")}>
            <NetworkEnforceCard endpoint={endpoint} tenant={tenant} initial={own.networkEnforce || inherited.networkEnforce} inherited={inherited.networkEnforce} />
          </SettingsSection>

          <SettingsSection id="observability" title={$t("workspace.settings-page.observability")} description={withLearnMore($t("workspace.settings-page.whoIsToldAboutThisWorkspace"), "notifications")}>
            <NotifyCard
              endpoint={endpoint}
              tenant={tenant}
              testWorkspace={workspace}
              startAdding={add === "webhook"}
              initial={own.notify}
              inherited={inherited.notify}
              scopeNote={$t("workspace.settings-page.aWorkspaceSNotifyReplacesThe")}
            />
            <AlertsCard endpoint={endpoint} tenant={tenant} initial={own.alerts} inherited={inherited.alerts} />
          </SettingsSection>

          <SettingsSection id="evaluation" title={$t("workspace.settings-page.evaluation")} description={$t("workspace.settings-page.howThisWorkspaceSWorkIs")}>
            <JudgeCard endpoint={endpoint} tenant={tenant} initial={own.judge} inherited={inherited.judge} />
            <p className="px-1 text-sm text-fg-muted">
              {$rich("workspace.settings-page.itsEvalsAndTheirLastResults", { link: (chunks) => <Link href={`/dashboard/${workspace}/evals${qs}`} className="font-medium text-link underline underline-offset-2">{chunks}</Link> })}
            </p>
          </SettingsSection>

          {!halt.workspace && !halt.account && (
            <SettingsSection id="pause" title={$t("workspace.settings-page.dangerZone")} danger>
              <PauseCard workspace={workspace} tenant={tenant} scope="workspace" own={null} heldByAccount={null} mayManage={managesWorkspace} />
            </SettingsSection>
          )}
        </div>
      </PageSection>

      <PageSection id="secrets" title={$t("workspace.settings-page.secrets")}>
        <SettingsSection id="secrets" title={$t("workspace.settings-page.secrets")} description={withLearnMore($t("workspace.settings-page.credentialsThisWorkspaceSAgentsRead"), "secrets#scopes")}>
          <Connections
            tenant={tenant}
            secrets={secrets}
            clients={(await listOAuthClients(tenant)).map((c) => ({ name: c.name, scopes: c.scopes, ...(c.device_url ? { device_url: c.device_url } : {}) }))}
            connections={await connectionStatus(tenant)}
            workspace={workspace}
            heading={false}
          />
        </SettingsSection>
      </PageSection>

      <PageSection id="triggers" title={$t("workspace.settings-page.triggers")}>
        <SettingsSection
          id="triggers"
          title={$t("workspace.settings-page.triggers")}
          description={$t("workspace.settings-page.whatStartsAFlowHereWithout")}
          action={
            <Link href={`/dashboard/${workspace}/flows${qs}`} className={buttonVariants({ variant: "secondary" })}>
              {$t("workspace.settings-page.flows")}
            </Link>
          }
        >
          {scheduled.length === 0 && hooks.length === 0 ? (
            <EmptyState
              icon={<Zap />}
              title={$t("workspace.settings-page.noScheduledOrWebhookFlows")}
              description={
                <>
                  {$rich("workspace.settings-page.setTriggerInAFlowS", { code: (chunks) => <code className="font-mono">{chunks}</code> })}
                </>
              }
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <ul className="divide-y divide-line">
                {scheduled.map((f) => (
                  <li key={`cron-${f.file}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 sm:px-5">
                    <CalendarClock aria-hidden className="size-4 shrink-0 text-fg-muted" />
                    <Link href={`/dashboard/${workspace}/flows?flow=${encodeURIComponent(f.name)}&file=${encodeURIComponent(f.file)}${rest}`} className="min-w-0 flex-1 truncate text-sm font-medium text-fg hover:underline">
                      {f.name}
                    </Link>
                    {parseCron(f.schedule!) === null ? <Chip tone="bad">{$t("workspace.settings-page.invalidCron")}</Chip> : null}
                    <Tag mono>{f.schedule}</Tag>
                    <Tag>{f.timezone ?? "UTC"}</Tag>
                  </li>
                ))}
                {hooks.map((f) => (
                  <li key={`hook-${f.file}`} className="space-y-2 px-4 py-3.5 sm:px-5">
                    <div className="flex items-center gap-3">
                      <Webhook aria-hidden className="size-4 shrink-0 text-fg-muted" />
                      <Link href={`/dashboard/${workspace}/flows?flow=${encodeURIComponent(f.name)}&file=${encodeURIComponent(f.file)}${rest}`} className="min-w-0 flex-1 truncate text-sm font-medium text-fg hover:underline">
                        {f.name}
                      </Link>
                      <Tag>{$t("workspace.settings-page.webhook")}</Tag>
                    </div>
                    {/* A flow's address and token have one home (In/Out S1, FOL-786). */}
                    <Link href={`/dashboard/${workspace}/endpoints${rest ? `?${rest.replace(/^[?&]/, "")}` : ""}`} className="text-sm text-link underline underline-offset-2">
                      {$t("workspace.settings-page.addressOnFlowEndpoints")}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SettingsSection>
      </PageSection>
    </Page>
  );
}
