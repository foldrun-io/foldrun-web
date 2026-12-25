import { creditsRate } from "@/lib/run-budget";
import { SourceLinks } from "@/components/source-links";
import { viewerScope } from "@/server/users";
import { projectSourceLinks } from "@/server/source-links";
import { PathRename } from "@/components/path-rename";
import { freshenDashboardProject } from "@/server/fresh";
// One agent, and everything it has actually done.
//
// The runs list is keyed by flow, which answers "did Monday's flow finish".
// It cannot answer "is this agent any good" — an agent that appears in four
// flows has its work spread across four filters, and one that runs on its own
// is only findable by knowing the `adhoc:` prefix. This is the other axis:
// what it is allowed to do at the top, what it has produced underneath.

import { STEP_STATUS_LABEL, labelOf } from "@/components/value-labels";
import { $t } from "@/i18n";
import { AgentToolChips } from "@/components/agent-tools";
import { agentToolEntries } from "@/server/agent-tools";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { Pager } from "@foldrun/ui/react/pager";
import { paginate, pageFrom, PAGE_SIZE } from "@foldrun/ui/react/paging";
import { notFound } from "next/navigation";
import { workspaceDir, listAgents, listAgentSteps, listRuns, agentAssets } from "@/lib/store";
import { agentCharge, runChargesFor } from "@/server/run-charges";
import { Email } from "@/components/email";
import { EstimatedCost } from "@/components/estimated-cost";
import { ExportLink } from "@/components/package-buttons";
import { LocalTime } from "@/components/local-time";
import path from "node:path";
import { configMatter } from "@/lib/matter";
import { readNetwork, TRUSTED_SITES } from "@/lib/network";
import { AgentNetwork } from "./agent-network";
import { browseVerdict, vendorDoorFor } from "@/lib/browse-egress";
import { confinesBrowsing, wallsRestrictedSteps } from "@/platform/browse-confine";
import { searchDoorWanted } from "@/lib/search-egress";
import { DOOR_CATEGORIES } from "@/platform/search-door";
import { dnsWallEnabled } from "@/platform/run-dns";
import { Bot } from "lucide-react";
import { Page, PageHeader, IconBox, Tag, Chip, Panel, SummaryCard, FactRow, SettingsCard, EmptyState } from "@foldrun/ui/react/page";
import { GuardedEditor } from "@/components/guarded-editor";
import { computeLabel } from "@/components/editor-context-model";
import { MoreMenu } from "@/components/versions";
import { Status } from "@/components/status";
import { buttonVariants } from "@foldrun/ui/react/button";
import type { Outcome } from "@/components/outcome-model";
import { RunButton } from "../../../run-button";
import { DeleteButton } from "../../../manage";

import { requestLocale } from "@/server/locale";
import { costAt } from "@/components/money";
import { listText, newerOlder } from "@/components/list-text";
export const dynamic = "force-dynamic";

const money = (n: number) => costAt(n, creditsRate());

// Times go through LocalTime, never toLocaleString here: this is a server
// component, so formatting on the box would show every viewer the box's clock
// rather than the zone they chose on their profile.
const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

// A step's status, drawn with the outcome dot that means the same.
const STEP_OUTCOME: Record<string, Outcome> = {
  completed: "done",
  failed: "failed",
  "awaiting-approval": "waiting",
  running: "running",
  skipped: "quiet",
  pending: "queued",
  stopped: "stopped",
};

export default async function AgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string; agent: string }>;
  searchParams: Promise<{ tenant?: string; page?: string; tab?: string }>;
}) {
  await requestLocale();
  const { workspace, agent } = await params;
  const { tenant: requestedTenant, page: pageParam } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();

  const info = listAgents(tenant, workspace).find((a) => a.name === agent);
  if (!info) notFound();

  // Each step at what it was charged (an estimate until its run settles), so
  // these rows and their sum are the agent's part on the project's overview.
  const runs = listRuns(tenant, workspace);
  const chargesFor = await runChargesFor(tenant, runs);
  const moneyOfRun = new Map(runs.map((r) => {
    const money = chargesFor(r)?.stepsOf(r);
    return [r.id, r.steps.flatMap((s, i) => (s.agent !== agent || s.status === ("expanded" as typeof s.status) ? [] : [money?.[i]]))] as const;
  }));
  const steps = listAgentSteps(tenant, workspace, agent).map((s) => {
    const m = moneyOfRun.get(s.runId)?.shift();
    return m ? { ...s, costUsd: m.chargedUsd ?? m.estimatedUsd } : s;
  });
  const activity = paginate(steps, pageFrom(pageParam));
  const assets = agentAssets(tenant, workspace, agent);
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const sourcePath = `agents/${agent}/agent.md`;
  const graph = projectSourceLinks(tenant, workspace, sourcePath, (await viewerScope()) === null);
  const callers = [...new Set(graph?.backlinks.map(edge => edge.path) ?? [])];

  // Spend and reliability over what is on record — the two questions a person
  // opens this page with, answered before the list rather than by reading it.
  // The agent's network: what its file says, and what a run resolves it to.
  const agentFile = path.join(workspaceDir(tenant, workspace), "agents", agent, "agent.md");
  // A file saved with frontmatter that does not parse ("Save anyway") still
  // opens its page, so the Edit tab can repair it (Codex).
  let ownNetworkRaw: unknown;
  let ownComputeRaw: unknown;
  // The file and its version, handed to the editor: a change made on the
  // right (the network card) is taken by a clean editor on the left, and the
  // editor's own save leaves it as it is. The bytes used to be its key, so
  // every save threw the box away with the caret, what was typed since and
  // its "Saved" (25 Dec 2026).
  let agentText: string | undefined;
  let agentSha: string | undefined;
  try {
    agentText = fs.readFileSync(agentFile, "utf8");
    agentSha = createHash("sha256").update(agentText).digest("hex");
    const front = configMatter(agentText).data;
    ownNetworkRaw = front.network;
    ownComputeRaw = front.compute;
  } catch {
    ownNetworkRaw = undefined;
  }
  const ownNetwork = readNetwork(ownNetworkRaw).setting;
  const ownCompute = computeLabel(ownComputeRaw);
  // Whether a browsing step of this agent is held to that list here (FOL-110
  // phase 3): the folder's half from listAgents, the install's switches from
  // this server's environment — the same rule the runner applies per step.
  const n = info.network;
  const browse = n.browses
    ? browseVerdict({
        level: n.level,
        enforce: n.enforceWanted || process.env.FOLDRUN_NETWORK_ENFORCE === "1",
        vendor: n.browseVendor,
        confines: confinesBrowsing(process.env.FOLDRUN_RUN_ISOLATION ?? ""),
        // FOL-145: a vendor this install holds through its vendor door.
        door: !!vendorDoorFor(n.browseVendor),
      }).kind
    : null;
  // How its web search goes when a step is walled to its list (FOL-128):
  // through the egress proxy's search door, or not offered — the runner's
  // own rule (core search-egress.ts), with this server's switches. Null when
  // no step of it is walled here, or it does not search our engine.
  const enforce = n.enforceWanted || process.env.FOLDRUN_NETWORK_ENFORCE === "1";
  const searchDoor =
    // A browsing step is walled only when browsing is confined (the runner
    // gives it the forward door only then).
    n.level !== "open" && enforce && wallsRestrictedSteps(process.env.FOLDRUN_RUN_ISOLATION ?? "") && (!n.browses || browse === "hosted")
      ? searchDoorWanted({ level: n.level, defaults: n.defaults, enforce, web: n.search.web, actions: n.search.actions, provided: n.search.provided })
      : null;
  const search = !searchDoor || (!searchDoor.door && !searchDoor.line) ? null : searchDoor.door ? "door" : "unnamed";
  const searchEngines = Object.values(DOOR_CATEGORIES).flat();
  const spend = runs.reduce((sum, r) => sum + agentCharge(r, agent, chargesFor(r)), 0);
  const failed = steps.filter((s) => s.stepStatus === "failed").length;

  const amp = tenant !== "default" ? `&tenant=${tenant}` : "";
  const base = `/dashboard/${workspace}/agents/${encodeURIComponent(agent)}`;
  const lastStep = steps[0];

  return (
    <Page>
      <PageHeader
        back={{ href: `/dashboard/${workspace}/agents${qs}`, label: $t("workspace.agents-agent-page.agents") }}
        icon={
          <IconBox className="size-10">
            <Bot />
          </IconBox>
        }
        title={agent}
        badge={
          <>
            <Tag mono>{info.model}</Tag>
            {lastStep ? <Status outcome={STEP_OUTCOME[lastStep.stepStatus] ?? "quiet"} label={labelOf(STEP_STATUS_LABEL, lastStep.stepStatus)} /> : <span className="text-sm text-fg-muted">{$t("workspace.agents-agent-page.neverRan")}</span>}
          </>
        }
        description={info.description || $t("workspace.agents-agent-page.noDescription")}
        actions={
          <>
            <PathRename workspace={workspace} tenant={tenant} path={`agents/${agent}`} returnTo={`/dashboard/${workspace}/agents?tenant=${tenant}`} />
            <RunButton endpoint={`/v1/projects/${workspace}/agents/${agent}/run`} tenant={tenant} label={$t("workspace.agents-agent-page.run")} dialog />
            <MoreMenu target={{ tenant, source: { workspace }, path: `agents/${agent}/agent.md` }} label={$t("components.versions.moreFor", { name: agent })} />
          </>
        }
      />
      {/* One page, no tabs (owner, 13 Dec 2026: "one pattern for all"):
          its file open on the left, the rest on the right. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title={<span className="font-mono text-sm">{`${agent}/agent.md`}</span>} className="lg:sticky lg:top-4 lg:self-start">
          <GuardedEditor workspace={workspace} tenant={tenant} path={`agents/${agent}/agent.md`} initialContent={agentText} fileSha={agentSha} />
        </Panel>
        <div className="min-w-0 space-y-8">

        <div className="space-y-8">
          <SummaryCard
            items={[
              { label: $t("workspace.agents-agent-page.model"), value: <span className="font-mono">{info.model}</span> },
              { label: $t("components.editor-context-model.sandboxCompute"), value: ownCompute ?? $t("workspace.agents-agent-page.defaultCompute") },
              { label: $t("workspace.agents-agent-page.owner"), value: info.owner ? <><Email value={info.owner} />{info.ownerFrom !== "agent" && <span className="text-fg-muted">{" "}{$t("workspace.agents-agent-page.fromThe", { ownerFrom: info.ownerFrom ?? "" })}</span>}</> : "none" },
              { label: $t("workspace.agents-agent-page.stepsOnRecord"), value: steps.length },
              { label: $t("workspace.agents-agent-page.failed"), value: failed },
              { label: $t("workspace.agents-agent-page.spend"), value: <>{money(spend)}<EstimatedCost when={spend > 0 && steps.some((s) => s.costEstimated)} /></> },
            ]}
          />
          <SourceLinks workspace={workspace} tenant={tenant} path={sourcePath} initial={graph} />
          <Panel title={$t("workspace.agents-agent-page.whatItMayDo")} description={$t("workspace.agents-agent-page.itsFrontmatterIsTheWholeContract")}>
            <div className="flex flex-wrap gap-1.5">
              {info.effort ? <Chip>{$t("workspace.agents-agent-page.effort", { effort: info.effort })}</Chip> : null}
              <AgentToolChips entries={agentToolEntries(tenant, workspace, agent, info.tools)} apis={info.apis.map((a) => a.name)} consults={info.consults} subagents={info.subagents ?? []} />
              {info.secrets.map((s) => <Chip key={s} tone="warn">{s}</Chip>)}
            </div>
            <FactRow
              className="mt-5 border-t border-line pt-4"
              items={[
                { label: $t("workspace.agents-agent-page.ownSkills"), value: assets.skills.length },
                { label: $t("workspace.agents-agent-page.ownMemory"), value: assets.memory.length },
                { label: $t("workspace.agents-agent-page.skills"), value: info.skills === null ? $t("workspace.agents-agent-page.everySkillInScope") : info.skills.join(", ") || "none" },
              ]}
            />
          </Panel>
          <AgentNetwork
            tenant={tenant}
            workspace={workspace}
            agent={agent}
            own={ownNetwork}
            resolved={info.network}
            browse={browse}
            dnsWalled={dnsWallEnabled()}
            search={search}
            searchEngines={searchEngines}
            trustedCount={TRUSTED_SITES.length}
            editable
          />
        </div>
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-fg">{$t("workspace.agents-agent-page.activity")}</h2>
            
        {(steps.length === 0 ? (
          <EmptyState
            icon={<Bot />}
            title={$t("workspace.agents-agent-page.thisAgentHasNotRunYet")}
            description={$t("workspace.agents-agent-page.runItHereOrFromA")}
          />
        ) : (
          <>
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <ul className="divide-y divide-line">
                {activity.rows.map((s, i) => (
                  <li key={`${s.runId}:${i}`} className="relative flex min-w-0 items-center gap-4 px-4 py-3 hover:bg-sunken">
                    <Status outcome={STEP_OUTCOME[s.stepStatus] ?? "quiet"} label={labelOf(STEP_STATUS_LABEL, s.stepStatus)} className="w-28 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <Link href={`/dashboard/${workspace}/runs/${s.runId}${qs}`} className="block truncate text-sm font-medium text-fg after:absolute after:inset-0">
                        {/* The step's OWN first line, not the run's summary. */}
                        {s.headline ?? <span className="text-fg-subtle">{$t("workspace.agents-agent-page.noReplyRecorded")}</span>}
                      </Link>
                      <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-fg-muted">
                        <span>{s.flow.startsWith("adhoc:") ? $t("workspace.agents-agent-page.runDirectly") : s.flow}</span>
                        {s.item ? <span className="truncate">{$t("workspace.agents-agent-page.on", { item: s.item })}</span> : null}
                        {s.denied ? <span className="text-warning">{$t("workspace.agents-agent-page.pathRefused", { denied: s.denied })}</span> : null}
                      </p>
                    </div>
                    <span className="hidden shrink-0 text-sm tabular-nums text-fg-muted sm:block">{s.costUsd ? <>{money(s.costUsd)}<EstimatedCost when={s.costEstimated} /></> : "—"}</span>
                    <LocalTime iso={s.startedAt} options={WHEN} className="w-28 shrink-0 text-end text-sm tabular-nums text-fg-muted" />
                  </li>
                ))}
              </ul>
            </div>
            <Pager text={listText()} base={base} page={activity.page} pages={activity.pages} total={activity.total} pageSize={PAGE_SIZE} tenantParam={amp} labels={newerOlder()} />
          </>
        ))}
          </section>

        <div>
          <SettingsCard
            title={$t("workspace.agents-agent-page.export")}
            description={$t("workspace.agents-agent-page.theAgentSFolderAsA")}
            footer={<ExportLink workspace={workspace} kind="agent" name={agent} className={buttonVariants({ variant: "secondary" })} />}
          />
          <SettingsCard
            danger
            title={$t("workspace.agents-agent-page.deleteAgent")}
            description={callers.length ? $t("workspace.agents-agent-page.deletingItBreaksThatStepThrough", { v0: String(callers.length === 1 ? $t("workspace.agents-agent-page.theFlow") : $t("workspace.agents-agent-page.theFlows")), v1: String(callers.join(", ")) }) : $t("workspace.agents-agent-page.itsFolderIsRemovedFromThe")}
            footer={
              <DeleteButton
                variant="button"
                endpoint={`/v1/projects/${workspace}/source`}
                tenant={tenant}
                body={{ path: `agents/${agent}` }}
                confirmText={$t("workspace.agents-agent-page.deleteAgent2", { agent: String(agent), v1: String(callers.length ? $t("workspace.agents-agent-page.willStopWorking", { v0: String(callers.join(", ")) }) : "") })}
                redirectTo={`/dashboard/${workspace}/agents${qs}`}
              />
            }
          />
        </div>
        </div>
      </div>
    </Page>
  );
}
