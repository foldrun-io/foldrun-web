import { DoorAddButton } from "@/components/door-add-button";
import { FLAG_DESCRIPTION, labelOf } from "@/components/value-labels";
import { WEBHOOK_EVENT_LABEL } from "@/components/value-labels";
import { $rich, $t, brandWords, localized } from "@/i18n";
import { scopeAllows } from "@/platform/scope";
import { platform } from "@/lib/platform";
import Link from "@foldrun/ui/react/link";
import { CopyField } from "@/components/copy-field";
import { McpConnections } from "./mcp-connections";
import { connectionView, listGrants } from "@/server/mcp-oauth";
import { ScheduleInYourTime } from "./schedule-in-your-time";
import { cookies, headers } from "next/headers";
import { listApiKeys } from "@/server/auth";
import { isServiceKey } from "@/server/service-accounts";
import { can } from "@/platform/permissions";
import { verifySession, listMembers, listInvites, SESSION_COOKIE, viewerScope, viewerRole, viewerIdentity, viewerSeesTokens } from "@/server/users";
import { PauseCard } from "@/components/pause-card";
import { TelemetryCard } from "@/components/telemetry-card";
import { pauseView } from "@/server/pause";
import { TeamManager } from "./team";
import { accountDir, parseProvider } from "@/lib/store";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { defaultsOf, accountDefaultsFor } from "@/components/defaults-model";
import { TimezoneCard, NotifyCard, ConcurrencyCard, ComputeCard, DeployBlockCard, NetworkEnforceCard, OwnerCard, AlertsCard, JudgeCard } from "@/components/defaults-cards";
import { accountCompute, computeInUse, roomWaiting, waitingRunCount, waitingRunsCap } from "@/platform/limits";
import { billing } from "@/platform/billing";
import { AvatarEditor } from "@/components/avatar";
import { avatarUrl } from "@/platform/avatars";
import { listWorkspaces, listFlows } from "@/lib/store";
import { parseCron, cronMatches } from "@/platform/scheduler";
import { SettingsShell, SettingsSection, StatusRow } from "@/components/settings-shell";
import { SettingsCard, EmptyState, Chip, Tag, Callout } from "@foldrun/ui/react/page";
import { buttonVariants } from "@foldrun/ui/react/button";
import { CalendarClock, ScrollText } from "lucide-react";
import { settingsTabs, settingsHref, SECTION_TAB, SETTINGS_TABS, isDoorTab, type SettingsTab } from "./tabs";
import { CustomersCard } from "./customers";
import { GitConnections } from "./git";
import { TrackedCustomersCard } from "./tracked-customers";
import { customerTrackingStatus, listTrackedCustomers, trackedCount } from "@/platform/tracked-customers";
import { allowedOf, enforcedLimits } from "@/platform/plan-limits";
import { WebhookSubscriptionsCard } from "./webhook-subscriptions";
import { listSubscriptions, MAX_SUBSCRIPTIONS } from "@/platform/webhook-subscriptions";
import { withEndpoint } from "@/server/webhook-subscriptions";
import { WEBHOOK_EVENTS } from "@/lib/webhook-events";
import { customerLimits, listBlocked, CUSTOMER_DEFAULTS } from "@/platform/customers";
import { spendByCustomer } from "@/platform/model-usage";
import { chargeMargin } from "@/platform/model-gateway";
import { InlineEditor } from "@/components/inline-editor";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/** The file's sha256 as GET /v1/organization/agents-md answers it; null: no file. */
function accountMdSha(tenant: string): string | null {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(path.join(accountDir(tenant), "AGENTS.md"), "utf8")).digest("hex");
  } catch {
    return null;
  }
}

/** The account's own AGENTS.md, as GET /v1/organization/agents-md answers it. */
function accountAgentsMd(tenant: string): string {
  try {
    return fs.readFileSync(path.join(accountDir(tenant), "AGENTS.md"), "utf8");
  } catch {
    return "";
  }
}
import { BetaFeatures } from "./beta";
import { OnThisPage, PageSection } from "@/components/page-sections";
import { KeyManager, TickButton } from "./keys";
import { gatewayKeysOnPlan, gatewayOffered, gatewayUrl, withGatewaySpend } from "@/server/gateway-keys";
import { listSecrets } from "@/lib/secrets";
import { secretHealth, healthKey } from "@/lib/secret-health";
import { masterKeySource } from "@/lib/secrets";
import { connectionStatus } from "@/platform/oauth-connections";
import { Connections } from "./connections";
import { listOAuthClients } from "@/platform/oauth-clients";
import { AccountData } from "./close-account";
import { adminState } from "@/platform/admin";
import { versionInfo } from "@/server/release";
import { VersionFacts, ComponentTable } from "@/components/version-table";

import { ApiSettings } from "./api-settings";
import { apiFactsFor } from "@/server/api-facts";
import { effectiveFlags, betaProgram } from "@/platform/flags";
import { providerFactsFor } from "@/server/provider-facts";
import { ModelKey } from "./model-key";
import { describeAccountModel, modelPresetChoices } from "@/server/account-model";
import { editorModelCompletions, settingsModelCatalogue } from "@/server/model-completions";
import { ownModelKeysOn } from "@/platform/model-choice";
import { ProviderCheck } from "./provider-check";
import { nowMs } from "@/components/overview-model";
import { cloudagentOrigin, installOrigin } from "@/server/auth-flows";
import { settingText } from "@/platform/settings";

import { requestBrand, requestLocale } from "@/server/locale";
import { brandAddress, brandApiOrigin } from "@/server/brand";
export const dynamic = "force-dynamic";

/**
 * The next few fires of a cron, walked once.
 *
 * This used to be two functions that each walked forty days a minute at a
 * time — one for the ISO instant, one for the formatted strings — so every
 * scheduled flow on the page cost two full passes. With eight flows that was
 * tens of seconds of blocked event loop, long enough for a pooled database
 * connection to time out underneath the render and take the page down with
 * it. One walk, both answers.
 */
function nextFires(expr: string, timeZone: string, count = 2): { iso: string | null; local: string[] } {
  const cron = parseCron(expr);
  if (!cron) return { iso: null, local: [] };
  const local: string[] = [];
  let iso: string | null = null;
  const start = Math.floor(Date.now() / 60_000) * 60_000;
  for (let i = 1; i <= 60 * 24 * 40 && local.length < count; i++) {
    const t = new Date(start + i * 60_000);
    // Formatted in the SAME zone the cron was matched in. This said
    // t.toLocaleString() — matching in the flow's timezone and then rendering
    // in the server's, so a flow declared `0 8 * * *` in America/New_York
    // previewed as whatever 8am New York happens to be on the box's clock.
    // A schedule preview should read back the time you typed.
    if (!cronMatches(cron, t, timeZone)) continue;
    if (!iso) iso = t.toISOString();
    local.push(t.toLocaleString("en-AU", { timeZone, dateStyle: "medium", timeStyle: "short" }));
  }
  return { iso, local };
}

/** Why a flag is what it is, in the words the settings page shows. */
const FLAG_SOURCE: Record<string, string> = localized(() => ({
  account: $t("settings.page.setForThisAccount"),
  global: $t("settings.page.setForEveryAccount"),
  rollout: $t("settings.page.stagedRollout"),
  default: "default",
}));

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; connected?: string; connect_error?: string; tab?: string }>;
}) {
  await requestLocale();
  const { tenant = "default", connected, connect_error, tab: tabParam } = await searchParams;
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const amp = tenant !== "default" ? `&tenant=${tenant}` : "";

  // Who is signed in (nobody, under dev no-auth).
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  // The tab: one of the account's settings pages. An OAuth consent comes
  // back here with ?connected= — that answer is about a secret, so it opens
  // on Secrets.
  const asked = tabParam === "team" ? "members" : SETTINGS_TABS.includes(tabParam as SettingsTab) ? (tabParam as SettingsTab) : null;
  const tab: SettingsTab = asked === "members" && !session ? "general" : (asked ?? (connected || connect_error ? "secrets" : "general"));
  const tabs = settingsTabs(tenant, { team: Boolean(session), active: tab });

  // A member scoped to some workspaces sees only those, here as everywhere:
  // schedules, repositories, hooks and the invite form all list workspaces.
  const scope = await viewerScope();
  // A signing secret and a webhook URL (which carries its token) are what
  // an admin needs to wire a repository or a sender; the API hands them
  // only to project:manage (the rotate route), and so does this page.
  // No session — dev mode — is the owner.
  const role = await viewerRole();
  const managesWorkspaces = role === null || can(role, "project:manage");
  const visibleWorkspaces = listWorkspaces(tenant).filter((w) => scopeAllows(scope, w.name));
  const isOwner = role === null || role === "owner";
  const fm = readAgentsMdKeys(accountDir(tenant));
  // As GET /v1/organization/defaults answers this person: limited to some workspaces,
  // notify's URL and telemetry are "set", never shown (30 Oct 2026).
  const defaults = accountDefaultsFor(defaultsOf(fm), scope);

  const connectedNote =
    connected || connect_error ? (
      <Callout role={connected ? "status" : "alert"} tone={connected ? "success" : "danger"} title={connected ? $t("settings.page.connected") : $t("settings.page.connectFailed")} className="px-4 py-3">
        {connected ? (
          <>
            {$rich("settings.page.theCredentialLandedInTheSecret", { connected: connected, code: (chunks) => <code className="font-mono">{chunks}</code> })}
          </>
        ) : (
          connect_error
        )}
      </Callout>
    ) : undefined;

  // API keys, Connected apps (MCP setup included; ?tab=mcp is the same page)
  // and Event subscriptions are the team sidebar's doors:
  // each opens under its own heading, without Settings' tabs.
  const door = isDoorTab(tab) ? (tab as "api" | "mcp" | "apps" | "subscriptions") : null;
  const modelCatalogue = door ? null : await settingsModelCatalogue(tenant);
  const DOOR_TITLE = { api: $t("components.nav-model.apiKeys"), mcp: $t("components.nav-model.connectedApps"), apps: $t("components.nav-model.connectedApps"), subscriptions: $t("components.nav-model.eventSubscriptions") };
  const DOOR_ADD = {
    api: { target: "create-key", label: $t("settings.keys.createKey") },
    mcp: { target: "add-machine-client", label: $t("settings.mcp-connections.addAMachineClient") },
    apps: { target: "add-machine-client", label: $t("settings.mcp-connections.addAMachineClient") },
    subscriptions: { target: "add-subscription", label: $t("settings.webhook-subscriptions.add") },
  };
  const DOOR_BLURB = { api: $t("settings.page.doorApi"), mcp: $t("settings.page.doorApps"), apps: $t("settings.page.doorApps"), subscriptions: $t("settings.page.doorSubscriptions") };
  return (
    <SettingsShell
      title={door ? DOOR_TITLE[door] : $t("settings.page.settings")}
      subtitle={
        door ? DOOR_BLURB[door] : (
        <>
          {$rich("settings.page.accountWhoYouAreKeysSecrets", { tenant: tenant, span: (chunks) => <span className="font-mono text-fg-secondary">{chunks}</span> })}
        </>
        )
      }
      above={connectedNote}
      // Each door's add, in the header as on every page that holds things
      // (owner, 11 Dec 2026); it opens the form already on the page.
      actions={door ? <DoorAddButton target={DOOR_ADD[door].target} label={DOOR_ADD[door].label} /> : undefined}
    >
      {door ? (
        await ApiTab({ part: door, tenant, qs, scope, role, workspaces: visibleWorkspaces.map((w) => w.name) })
      ) : modelCatalogue && (
        <>
          {/* One page, no tabs (owner, 13 Dec 2026): every part stacked under
              its heading; an old `?tab=` or `#section` link scrolls to it. */}
          <OnThisPage
            label={$t("settings.page.settings")}
            // An old anchor whose section is a page of its own now (API keys, Backups…).
            routes={{
              team: settingsHref("members", tenant),
              ...Object.fromEntries(Object.entries(SECTION_TAB).filter(([, t]) => isDoorTab(t) || t === "backups" || t === "audit").map(([id]) => [id, settingsHref(id, tenant)])),
            }}
            items={[
              ...(session ? [{ id: "profile", label: $t("settings.page.profile"), href: `/dashboard/profile${qs}` }] : []),
              ...tabs.map((t) => {
                const url = new URL(t.href, "http://x");
                // Audit log and Backups are pages of their own: linked, not scrolled to.
                const away = url.pathname.startsWith("/dashboard/settings/");
                return away ? { id: url.pathname.split("/").pop()!, label: t.label, href: t.href } : { id: url.searchParams.get("tab") ?? "general", label: t.label };
              }),
            ]}
          />
          <PageSection id="general" title={$t("settings.tabs.general")}>{await GeneralTab({ tenant, qs, isOwner })}</PageSection>
          {session && <PageSection id="members" title={$t("settings.tabs.team")}>{await TeamTab({ session, role, scope, workspaces: visibleWorkspaces.map((w) => w.name) })}</PageSection>}
          <PageSection id="policies" title={$t("settings.tabs.policies")}>{await PoliciesTab({ tenant, scope, defaults, managesWorkspaces, provider: fm.provider, modelCatalogue })}</PageSection>
          <PageSection id="models" title={$t("settings.tabs.models")}>{await ModelsTab({ tenant, qs, scope, role, fm, modelCatalogue })}</PageSection>
          <PageSection id="secrets" title={$t("settings.tabs.secrets")}>{await SecretsTab({ tenant, scope, role })}</PageSection>
          <PageSection id="git" title={$t("settings.tabs.git")}><GitConnections manage={role === null || can(role, "secrets:write")} /></PageSection>
          <PageSection id="schedules" title={$t("settings.tabs.schedules")}>
            {/* Working out every schedule's next times is the page's dearest
                part: done only when asked for (Codex, 13 Dec 2026). */}
            {tab === "schedules" ? (
              <SchedulesTab tenant={tenant} qs={qs} amp={amp} workspaces={visibleWorkspaces.map((w) => w.name)} />
            ) : (
              <Link href={`/dashboard/settings?tab=schedules${amp}`} className={buttonVariants({ variant: "secondary" })}>
                {$t("settings.page.showSchedules")}
              </Link>
            )}
          </PageSection>
          <PageSection id="security" title={$t("settings.tabs.security")}><SecurityTab tenant={tenant} qs={qs} /></PageSection>
        </>
      )}
    </SettingsShell>
  );
}

type Session = Awaited<ReturnType<typeof verifySession>>;

/** Who is signed in, the account's face, its defaults, the build, and the way out. */
/** An admin of every workspace (PUT /v1/organization/beta's rule). */
async function canJoinBeta(): Promise<boolean> {
  const role = await viewerRole();
  return role !== null && can(role, "project:manage") && (await viewerScope()) === null;
}

async function GeneralTab({ tenant, qs, isOwner }: { tenant: string; qs: string; isOwner: boolean }) {
  const fm = readAgentsMdKeys(accountDir(tenant));
  const defaults = accountDefaultsFor(defaultsOf(fm), await viewerScope());
  const flags = await effectiveFlags(tenant);
  const closeRequestedAt = platform.edition() === "hosted" ? ((await adminState(tenant)).closeRequested?.at ?? null) : null;
  const info = versionInfo();
  return (
    <>
      <SettingsSection id="account">
        <SettingsCard title={$t("settings.page.accountPicture")} description={$t("settings.page.shownBesideTheAccountSName")}>
          <AvatarEditor kind="account" id={tenant} name={tenant} src={avatarUrl(tenant, "account", tenant)} tenant={tenant} />
        </SettingsCard>
        <SettingsCard
          title={$t("settings.page.billing")}
          footer={
            <>
              <Link href={`/dashboard/usage${qs}`} className={buttonVariants({ variant: "secondary" })}>
                {$t("settings.page.usage")}
              </Link>
              {platform.edition() === "hosted" && (
                <Link href={`/dashboard/wallet${qs}`} className={buttonVariants({ variant: "secondary" })}>
                  {$t("settings.page.wallet")}
                </Link>
              )}
            </>
          }
        />
      </SettingsSection>

      <SettingsSection id="defaults">
        <TimezoneCard endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.timezone} />
      </SettingsSection>

      <SettingsSection id="about">
        <SettingsCard
          title={$t("settings.page.about")}
          description={$t("settings.page.theVersionOfFoldrunThisInstall")}
          footer={
            <Link href={`/dashboard/whats-new${qs}`} className={buttonVariants({ variant: "secondary" })}>
              {$t("settings.page.whatSNew")}
            </Link>
          }
        >
          <div className="space-y-6">
            <VersionFacts info={info} />
            <ComponentTable info={info} />
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection id="beta">
        <SettingsCard title={$t("settings.page.betaFeatures")} description={$t("settings.page.getNewFeaturesBeforeTheyReach")} hint={<code className="font-mono text-xs">{brandWords().cli} organization beta on</code>}>
          <BetaFeatures
            initial={await betaProgram(tenant)}
            flags={flags.filter((f) => f.beta).map(({ name, description, on, source }) => ({ name, description, on, source }))}
            canChange={await canJoinBeta()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection id="flags">
        <SettingsCard title={$t("settings.page.featureFlags")} description={$t("settings.page.featuresThePlatformTurnsOnAccount")} hint={<code className="font-mono text-xs">{brandWords().cli} flags</code>} flush>
          <ul className="divide-y divide-line">
            {flags.map((f) => (
              <li key={f.name} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3 sm:px-6">
                <div className="min-w-0">
                  <p className="font-mono text-sm text-fg">{f.name}</p>
                  <p className="mt-0.5 text-sm text-fg-muted">{labelOf(FLAG_DESCRIPTION, f.name) === f.name ? f.description : labelOf(FLAG_DESCRIPTION, f.name)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs text-fg-muted">{FLAG_SOURCE[f.source]}</span>
                  <Chip tone={f.on ? "good" : "default"}>{f.on ? $t("values.switch.on") : $t("values.switch.off")}</Chip>
                </div>
              </li>
            ))}
          </ul>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection id="data">
        <AccountData account={tenant} owner={isOwner} hosted={platform.edition() === "hosted"} closeRequestedAt={closeRequestedAt} />
      </SettingsSection>
    </>
  );
}

/** Who can open this account, and what each person may do. */
async function TeamTab({ session, role, scope, workspaces }: { session: NonNullable<Session>; role: Awaited<ReturnType<typeof viewerRole>>; scope: Awaited<ReturnType<typeof viewerScope>>; workspaces: string[] }) {
  const members = (await listMembers(session.tenant)).map((m) => ({ ...m, avatar: avatarUrl(session.tenant, "user", m.id) }));
  // The links still out, for those who may take one back (GET
  // /v1/organization/invites answers the same, through the same function).
  const invites = role === null || can(role, "organization:manage") ? await listInvites(session.tenant, { scope }) : [];
  return (
    <SettingsSection id="members">
      <TeamManager members={members} invites={invites} self={session.email} workspaces={workspaces} />
    </SettingsSection>
  );
}

/** The four jobs (frontmatter-fields.ts JOBS): governance, guardrail, observability, evaluation. */
async function PoliciesTab({
  tenant,
  scope,
  defaults,
  managesWorkspaces,
  provider,
  modelCatalogue,
}: {
  tenant: string;
  scope: Awaited<ReturnType<typeof viewerScope>>;
  defaults: ReturnType<typeof accountDefaultsFor>;
  managesWorkspaces: boolean;
  provider: unknown;
  modelCatalogue: Awaited<ReturnType<typeof settingsModelCatalogue>>;
}) {
  const [halt, models] = await Promise.all([
    pauseView(tenant, null, scope),
    scope === null ? editorModelCompletions(tenant, provider, modelCatalogue) : undefined,
  ]);
  const pause = <PauseCard tenant={tenant} scope="account" own={halt.account} mayManage={managesWorkspaces && scope === null} />;
  const pausedOnTheirOwn = Object.keys(halt.workspaces ?? {});
  const secretNames = scope === null ? listSecrets(tenant).map(secret => secret.name) : [];
  return (
    <>
      {/* Each card holds its own copy of its key: keyed by that value, it is
          remounted when the value changes on the server (the AGENTS.md editor
          below wrote it) and never because a sibling card saved, so pending
          edits elsewhere are kept (Codex review). */}
      <SettingsSection id="governance" title={$t("settings.page.governance")} description={$t("settings.page.whoAnswersForTheAgentsWhat")}>
        {halt.account && pause}
        <OwnerCard key={`owner:${JSON.stringify(defaults.owner ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.owner} />
        {/* The plan's number, not the install's alone: until 26 Oct 2026 this read only FOLDRUN_PLAN_CONCURRENCY, so a customer on a plan saw the wrong figure. */}
        <ConcurrencyCard
          key={`concurrency:${JSON.stringify(defaults.concurrency ?? null)}`}
          endpoint="/v1/organization/defaults"
          tenant={tenant}
          initial={defaults.concurrency}
          plan={(await billing().plan(tenant))?.concurrency ?? (Number(settingText("FOLDRUN_PLAN_CONCURRENCY")) > 0 ? Number(settingText("FOLDRUN_PLAN_CONCURRENCY")) : null)}
        />
        <ComputeCard
          key={`compute:${JSON.stringify(defaults.compute ?? null)}`}
          endpoint="/v1/organization/defaults"
          tenant={tenant}
          initial={defaults.compute}
          pool={await accountCompute(tenant)}
          inUse={computeInUse(tenant, scope)}
          waiting={roomWaiting(tenant, scope)}
          runsWaiting={{ waiting: scope ? null : waitingRunCount(tenant), limit: (await waitingRunsCap(tenant)).limit }}
        />
        <DeployBlockCard key={`deployBlock:${JSON.stringify(defaults.deployBlock ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.deployBlock} />
        <p className="px-1 text-sm text-fg-muted">{$t("settings.page.alsoGovernanceTheAccountBudgetBilling")}</p>
      </SettingsSection>

      <SettingsSection id="guardrail" title={$t("settings.page.guardrail")} description={$t("settings.page.whatTheAgentsMayReachAnd")}>
        <NetworkEnforceCard key={`networkEnforce:${JSON.stringify(defaults.networkEnforce ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.networkEnforce} />
        <p className="px-1 text-sm text-fg-muted">{$t("settings.page.eachAgentSOwnLimitsNetwork")}</p>
      </SettingsSection>

      <SettingsSection id="observability" title={$t("settings.page.observability")} description={$t("settings.page.whatRunsRecordAndWhoIs")}>
        <NotifyCard key={`notify:${JSON.stringify(defaults.notify ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.notify} memberNames={(await listMembers(tenant)).map(m => m.email)} secretNames={secretNames} scopeNote={$t("settings.page.everyWorkspaceInheritsThisUntilIt")} />
        <AlertsCard key={`alerts:${JSON.stringify(defaults.alerts ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.alerts} />
        <TelemetryCard key={`telemetry:${JSON.stringify(defaults.telemetry ?? null)}`} tenant={tenant} initial={defaults.telemetry} secretNames={secretNames} mayEdit={managesWorkspaces && scope === null} />
      </SettingsSection>

      <SettingsSection id="evaluation" title={$t("settings.page.evaluation")} description={$t("settings.page.howTheAgentsWorkIsJudged")}>
        <JudgeCard key={`judge:${JSON.stringify(defaults.judge ?? null)}`} endpoint="/v1/organization/defaults" tenant={tenant} initial={defaults.judge} />
      </SettingsSection>

      <SettingsSection id="agents-md" title="AGENTS.md" description={$t("settings.page.theAccountSOwnAgentsMd")}>
        {scope !== null ? (
          <p className="px-1 text-sm text-fg-muted">{$t("settings.page.itIsEveryWorkspaceSOnly")}</p>
        ) : (
          <SettingsCard title={$t("settings.page.theAccountSAgentsMd")} description={$t("settings.page.proseEveryAgentReadsAboveIts")}>
            <InlineEditor accountFile models={models} accountFileSha={accountMdSha(tenant)} tenant={tenant} path="AGENTS.md" initialContent={accountAgentsMd(tenant)} rows={18} hideSibling bare />
            {!managesWorkspaces && <p className="mt-2 text-xs text-fg-muted">{$t("settings.page.anAdminSavesChangesYoursWould")}</p>}
          </SettingsCard>
        )}
      </SettingsSection>

      {!halt.account && (
        <SettingsSection id="pause-runs" title={$t("settings.page.dangerZone")} danger>
          {pause}
          {pausedOnTheirOwn.length > 0 && <p className="px-1 text-sm text-fg-muted">{$t("settings.page.pausedOnTheirOwnEachResumes", { join: pausedOnTheirOwn.join(", ") })}</p>}
        </SettingsSection>
      )}
      {halt.account && pausedOnTheirOwn.length > 0 && <p className="px-1 text-sm text-fg-muted">{$t("settings.page.pausedOnTheirOwnEachResumes", { join: pausedOnTheirOwn.join(", ") })}</p>}
    </>
  );
}

/** Where model calls go for every workspace that does not name its own provider. */
async function ModelsTab({
  tenant,
  qs,
  scope,
  role,
  fm,
  modelCatalogue,
}: {
  tenant: string;
  qs: string;
  scope: Awaited<ReturnType<typeof viewerScope>>;
  role: Awaited<ReturnType<typeof viewerRole>>;
  fm: ReturnType<typeof readAgentsMdKeys>;
  modelCatalogue: Awaited<ReturnType<typeof settingsModelCatalogue>>;
}) {
  const provider = parseProvider(fm.provider);
  // The provider check, as GET /v1/organization/providers answers it — for a
  // scoped member, the account's blocks and its own workspaces' only.
  const { configured: providerConfigured, lastCheck: providerLast } = await providerFactsFor(tenant, scope);
  return (
    <SettingsSection id="provider">
      <ModelKey tenant={tenant} initial={{ ...describeAccountModel(tenant), foldrunModels: await modelCatalogue(), ownKeys: ownModelKeysOn() }} presets={modelPresetChoices()} mayEdit={role === null || can(role, "secrets:write")} />
      <SettingsCard
        id="gateway"
        title={$t("settings.page.yourOwnGateway")}
        description={
          <>
            {$rich("settings.page.toBringYourOwnGatewayAdd", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}
          </>
        }
        hint={
          <Link href={`/dashboard/docs/providers${qs}`} className="text-link underline underline-offset-2">
            {$t("settings.page.providersReference")}
          </Link>
        }
      >
        <div className="rounded-md border border-line bg-sunken px-3 py-2">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <code className="break-all font-mono text-sm text-fg">{provider?.baseUrl ?? "none"}</code>
            <span className="text-xs text-fg-muted">{provider?.baseUrl ? $t("settings.page.setByTheAccountSAgents") : $t("settings.page.noProviderBlockInTheAccount")}</span>
          </div>
          {provider?.models && Object.keys(provider.models).length > 0 && (
            <p className="mt-1.5 font-mono text-xs text-fg-muted">
              {Object.entries(provider.models)
                .map(([tier, id]) => `${tier} → ${id}`)
                .join(" · ")}
            </p>
          )}
        </div>
      </SettingsCard>
      <ProviderCheck tenant={tenant} configured={providerConfigured} initial={providerLast} mayCheck={(role === null || can(role, "run:start")) && scope === null} />
    </SettingsSection>
  );
}

/** API keys, connecting an AI app over MCP, and the API's version and limits. */
async function ApiTab({
  part,
  tenant,
  qs,
  scope,
  role,
  workspaces,
}: {
  /** Which door: API keys (keys, using one, the API, customers), Connected apps (with MCP setup; "mcp" is its old address), Outgoing webhooks. */
  part: "api" | "mcp" | "apps" | "subscriptions";
  tenant: string;
  qs: string;
  scope: Awaited<ReturnType<typeof viewerScope>>;
  role: Awaited<ReturnType<typeof viewerRole>>;
  workspaces: string[];
}) {
  // CloudAgent's pages name CloudAgent's API address (server/brand.ts).
  const origin = brandApiOrigin(await requestBrand()) ?? installOrigin() ?? $t("settings.page.httpsThisInstall");
  // The CLI's word and environment names of this page's brand (`koder`, KODER_ on CloudAgent).
  const w = brandWords();
  // MCP is connected on the dashboard's own address (OAuth discovery names it): CloudAgent's, on its pages.
  if (part === "apps" || part === "mcp") {
    // Connected apps holds MCP setup too (owner, 10 Dec 2026): connect an AI
    // app, then see and revoke it, on one page.
    const mcpOrigin = (await requestBrand()) === "cloudagent" ? (cloudagentOrigin() ?? installOrigin() ?? $t("settings.page.httpsThisInstall")) : origin;
    // Connected apps (OAuth, /v1/mcp and the REST API): an admin sees every one, anyone else their own.
    const seesAllConnections = role === null || can(role, "keys:manage");
    // Their own by user id, never by address (FOL-682): an address can move.
    const me = (await viewerIdentity())?.id ?? null;
    const connections = (await listGrants(tenant)).filter((g) => seesAllConnections || (me !== null && g.userId === me)).map(connectionView);
    return (
      <>
        <McpSection origin={mcpOrigin} qs={qs} />
        <SettingsSection id="mcp-connections">
          <McpConnections connections={connections} everyone={seesAllConnections} projectNames={workspaces} />
        </SettingsSection>
      </>
    );
  }
  if (part === "subscriptions") return <SubscriptionsSection tenant={tenant} scope={scope} role={role} />;
  // A service account's keys are its project's (In/Out S2): on that project's
  // Service accounts, to whoever manages it, never on the team's list.
  const keys = await withGatewaySpend((await listApiKeys(tenant)).filter((k) => !isServiceKey(k)));
  const apiFacts = await apiFactsFor(tenant, scope, { headers: await headers() });
  return (
    <>
      {/* KeyManager carries its own create card and list. */}
      <SettingsSection id="api-keys">
        <KeyManager
          tenant={tenant}
          keys={keys}
          now={nowMs()}
          workspaces={workspaces}
          scoped={scope !== null}
          // Model access is offered on hosted installs to administrators of every project.
          gateway={gatewayOffered() && scope === null ? { url: brandAddress(gatewayUrl({ headers: await headers() }), await requestBrand(), "gateway"), onPlan: await gatewayKeysOnPlan(tenant) } : null}
          // For an A2A key: each workspace's flows, and which are published.
          a2aFlows={Object.fromEntries(workspaces.map((w) => [w, listFlows(tenant, w).map((f) => ({ name: f.name, published: f.a2a?.publish === true }))]))}
        />
      </SettingsSection>

      <SettingsSection id="using-a-key">
        <SettingsCard title={$t("settings.page.usingAKey")} description={$t("settings.page.setItInTheShellThen")} flush>
          <pre className="overflow-x-auto bg-sunken px-5 py-4 font-mono text-xs leading-relaxed text-fg-secondary sm:px-6">
            {`export ${w.env}_TOKEN=fr_api_...
export ${w.env}_URL=${origin}

# deploy a folder of markdown — checked before it goes live
${w.cli} deploy ./my-workspace --to my-workspace${w.env === "FOLDRUN" ? "" : ` --url "$${w.env}_URL" --token "$${w.env}_TOKEN"`}

# call an agent and wait for the answer
curl -X POST "$${w.env}_URL/v1/projects/my-workspace/agents/writer/run?wait=true" \\
  -H "Authorization: Bearer $${w.env}_TOKEN" \\
  -d '{"task":"draft a reply"}'`}
          </pre>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection id="api" title="API" description={$t("settings.page.howFastThisAccountMayCall")}>
        <ApiSettings facts={apiFacts} qs={qs} />
      </SettingsSection>

      <SettingsSection id="customers">
        {/* The whole account's customers: their limits, the block list and their
            spend. Not for a member limited to some projects (FOL-649, FOL-650),
            as GET /v1/customers and /v1/customers/usage refuse them. */}
        {scope === null ? (
          <>
          <CustomersCard
            tenant={tenant}
            limits={await customerLimits(tenant)}
            defaults={CUSTOMER_DEFAULTS}
            blocked={await listBlocked(tenant)}
            spend={await spendByCustomer(tenant, 7, chargeMargin())}
            canManage={role === null || can(role, "project:manage")}
          />
          {/* The end customers the plan counts (plan limits slice 1b): an
              admin's over every project alone, as the routes are. */}
          {(role === null || can(role, "project:manage")) && (await trackedCustomersProps(tenant))}
          </>
        ) : (
          <SettingsCard title={$t("settings.customers.customers")} description={$t("settings.customers.customersNeedEveryWorkspace")} />
        )}
      </SettingsSection>

    </>
  );
}

/** MCP: connect an AI app (Claude, Cursor…) to this team. */
function McpSection({ origin, qs }: { origin: string; qs: string }) {
  const w = brandWords();
  return (
    <>
      <SettingsSection id="mcp">
        <SettingsCard
          title={$t("settings.page.connectAnAiAppMcp")}
          description={
            <>
              {$rich("settings.page.claudeCodeClaudeDesktopCursorAnd", { span: (chunks) => <span className="font-mono">{chunks}</span> })}
            </>
          }
          hint={
            <Link href={`/dashboard/docs/mcp${qs}`} className="text-link underline underline-offset-2">
              {$t("settings.page.mcpDocs")}
            </Link>
          }
        >
          <div className="space-y-3">
            <CopyField label={$t("components.copy-field.mcpEndpoint")} value={`${origin}/v1/mcp`} />
            <pre className="overflow-x-auto rounded-md border border-line bg-sunken p-3 font-mono text-xs leading-relaxed text-fg-secondary">
              {`${$t("settings.page.mcpSignInComment", { cli: w.cli })}
claude mcp add ${w.cli} -- ${w.cli} mcp
codex mcp add ${w.cli} -- ${w.cli} mcp

# straight to the platform, with a key from the API keys page
claude mcp add --transport http ${w.cli} ${origin}/v1/mcp \\
  --header "Authorization: Bearer fr_api_..."

# Claude Desktop, Cursor: in the app's MCP settings
{ "mcpServers": { "${w.cli}": { "command": "${w.cli}", "args": ["mcp"] } } }`}
            </pre>
            <p className="text-sm text-fg-muted">
              {$t("settings.page.claudeAiAndOtherAppsThat")}
            </p>
          </div>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

/** Webhooks: the team's own events, sent to a URL of yours (FOL-683). */
async function SubscriptionsSection({
  tenant,
  scope,
  role,
}: {
  tenant: string;
  scope: Awaited<ReturnType<typeof viewerScope>>;
  role: Awaited<ReturnType<typeof viewerRole>>;
}) {
  return (
    <>
      <SettingsSection id="webhook-subscriptions">
        {/* The account's webhook subscriptions (FOL-683): an admin over every
            project only, as /v1/webhooks refuses anyone else — every read is
            inside this branch. */}
        {/* A support view does not see them: a receiver URL may carry its own token. */}
        {scope === null && (role === null || can(role, "project:manage")) && (await viewerSeesTokens()) ? (
          <WebhookSubscriptionsCard
            tenant={tenant}
            projectNames={listWorkspaces(tenant).map(w => w.name)}
            subscriptions={await Promise.all((await listSubscriptions(tenant)).map((s) => withEndpoint(tenant, s)))}
            events={WEBHOOK_EVENTS.filter((e) => e.name !== "test").map(({ name, about }) => ({ name, about: WEBHOOK_EVENT_LABEL[name] ?? about }))}
            max={MAX_SUBSCRIPTIONS}
          />
        ) : (
          <SettingsCard title={$t("settings.webhook-subscriptions.title")} description={$t("settings.webhook-subscriptions.needsAdmin")} />
        )}
      </SettingsSection>
    </>
  );
}

/** Credentials, and the flows that start when something POSTs their URL. */
async function SecretsTab({
  tenant,
  scope,
  role,
}: {
  tenant: string;
  scope: Awaited<ReturnType<typeof viewerScope>>;
  role: Awaited<ReturnType<typeof viewerRole>>;
}) {
  // With each secret's health, as GET /v1/secrets answers it: the vault
  // knows a name, only the places that used it know whether it still works.
  const health = await secretHealth(tenant);
  const secrets = listSecrets(tenant).map((s) => ({
    ...s,
    health: health[healthKey(s.name, s.scope === "workspace" ? "workspace" : "account")] ?? null,
  }));
  return (
    <>
      <SettingsSection id="secrets">
        <Connections
          tenant={tenant}
          secrets={secrets}
          clients={(await listOAuthClients(tenant)).map((c) => ({ name: c.name, scopes: c.scopes, ...(c.device_url ? { device_url: c.device_url } : {}) }))}
          connections={await connectionStatus(tenant)}
          heading={false}
          callbackUrl={process.env.FOLDRUN_OAUTH_CALLBACK_URL ?? null}
          limitTo={scope === null && (role === null || can(role, "secrets:write")) ? listWorkspaces(tenant).map((w) => w.name) : undefined}
        />
      </SettingsSection>

      {/* Each flow's webhook address and token have one home, its project's
          Flow endpoints (In/Out S1, FOL-786); this tab no longer repeats them,
          but an old #webhooks link still lands on a way there. */}
      <SettingsSection id="webhooks" title={$t("settings.page.webhookAddressesMoved")}>
        <p className="text-sm text-fg-muted">
          {$rich("settings.page.webhookAddressesMovedLine", { link: (c) => <Link href={`/dashboard/library/connections?tab=in${tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}`} className="text-link underline underline-offset-2">{c}</Link> })}
        </p>
      </SettingsSection>
    </>
  );
}

/** Every cron in every workspace, with its next two fires. */
function SchedulesTab({ tenant, qs, amp, workspaces }: { tenant: string; qs: string; amp: string; workspaces: string[] }) {
  const scheduled = workspaces.flatMap((w) =>
    listFlows(tenant, w)
      .filter((f) => f.trigger === "schedule" && f.schedule)
      .map((f) => {
        const fires = nextFires(f.schedule!, f.timezone ?? "UTC");
        return {
          workspace: w,
          flow: f.name,
          file: f.file,
          schedule: f.schedule!,
          timezone: f.timezone ?? "UTC",
          valid: parseCron(f.schedule!) !== null,
          next: fires.local,
          nextIso: fires.iso,
          zone: f.timezone ?? "UTC",
        };
      }),
  );
  return (
    <SettingsSection id="schedules" title={$t("settings.page.scheduledFlows")} description={$t("settings.page.everyCronInEveryWorkspaceWith")} action={<TickButton />}>
      {scheduled.length === 0 ? (
        <EmptyState
          icon={<CalendarClock />}
          title={$t("settings.page.noScheduledFlows")}
          description={
            <>
              {$rich("settings.page.addTriggerScheduleAndSchedule0", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code> })}
            </>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <ul className="divide-y divide-line">
            {scheduled.map((s) => (
              <li key={`${s.workspace}/${s.flow}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 sm:px-6">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="truncate text-sm font-medium text-fg">
                    <Link href={`/dashboard/${s.workspace}${qs}`} className="hover:underline">
                      {s.workspace}
                    </Link>
                    <span className="text-fg-subtle"> / </span>
                    <Link href={`/dashboard/${s.workspace}/flows?flow=${encodeURIComponent(s.flow)}&file=${encodeURIComponent(s.file)}${amp}`} className="hover:underline">
                      {s.flow}
                    </Link>
                  </p>
                  <p className="mt-0.5 text-sm text-fg-muted">
                    {s.next.length > 0 ? (
                      <>
                        {$t("settings.page.next", { v0: String(s.next.join(" · ")), zone: String(s.zone) })}
                        <ScheduleInYourTime iso={s.nextIso} zone={s.zone} />
                      </>
                    ) : (
                      $t("settings.page.noUpcomingFireTimes")
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {s.valid ? <Tag mono>{s.schedule}</Tag> : <Chip tone="bad">{s.schedule}</Chip>}
                  <Tag>{s.timezone}</Tag>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SettingsSection>
  );
}

/** Two facts about this install that decide whether it is safe to expose, and the audit log. */
function SecurityTab({ tenant, qs }: { tenant: string; qs: string }) {
  const authRequired = process.env.FOLDRUN_DEV_NO_AUTH !== "1";
  // Where the key that decrypts every secret on this server is kept.
  const keySource = masterKeySource();
  return (
    <SettingsSection id="security">
      <SettingsCard title={$t("settings.page.thisInstall")} description={$t("settings.page.twoFactsThatDecideWhetherIt")} flush>
        <div className="divide-y divide-line">
          <StatusRow
            ok={authRequired}
            title={authRequired ? $t("settings.page.everyApiRequestNeedsAKey") : $t("settings.page.authIsDisabledForLocalDevelopment")}
            detail={
              authRequired
                ? $t("settings.page.theXFoldrunTenantHeaderAlone")
                : $t("settings.page.foldrunDevNoAuth1Is")
            }
          />
          <StatusRow
            ok={keySource.source === "env"}
            title={keySource.source === "env" ? $t("settings.page.theMasterKeyComesFromThe") : $t("settings.page.theMasterKeyIsStoredOn")}
            detail={
              keySource.source === "env" ? (
                $t("settings.page.foldrunSecretKeyIsSetSo")
              ) : (
                <>
                  {$rich("settings.page.theKeyThatDecryptsEverySecret", { tenant: tenant, code: (chunks) => <code className="break-all font-mono">{chunks}</code>, code2: (chunks) => <code className="font-mono">{chunks}</code> })}
                </>
              )
            }
          />
        </div>
      </SettingsCard>
      <SettingsCard
        title={$t("settings.page.auditLog")}
        description={$t("settings.page.signInsKeysInvitesSecretsBy")}
        footer={
          <Link href={`/dashboard/settings/audit${qs}`} className={buttonVariants({ variant: "secondary" })}>
            <ScrollText aria-hidden />
            {$t("settings.page.openAuditLog")}
          </Link>
        }
      />
    </SettingsSection>
  );
}

/** The tracked end customers card, read on the server (GET /v1/customers/tracked's own readers). */
async function trackedCustomersProps(tenant: string) {
  const page = await listTrackedCustomers(tenant, { limit: 50 });
  const limits = await enforcedLimits(tenant).catch(() => null);
  const status = await customerTrackingStatus(tenant);
  const count = await trackedCount(tenant);
  return <TrackedCustomersCard tenant={tenant} customers={page.customers} next={page.next} count={count} allowed={limits ? allowedOf(limits, "end_customers") : null} phase={status.phase} />;
}
