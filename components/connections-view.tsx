// The In/Out doors read from a project's files (owner, 6 Dec 2026): Ways in,
// Remote agents, MCP servers, APIs & services — one view for a project's page
// and the team's, which adds a Project column. Read-only: names, hosts and
// paths only (server/connections.ts); a row opens the file it is written in.

import { withLearnMore } from "@/components/learn-more";
import { assetOpenId } from "@/components/asset-fields";
import { $rich, $t, $el } from "@/i18n";
import { Cable, DoorOpen, Globe, Server } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { Page, PageHeader, Panel, EmptyState, Tag, Chip } from "@foldrun/ui/react/page";
import { ResourceList, type Row } from "@foldrun/ui/react/list";
import { CopyField } from "@/components/copy-field";
import { AddConnectionTool } from "@/components/add-connection-tool";
import { AddRemoteButton } from "@/components/add-remote";
import { API_KIND_LABEL, MCP_TRANSPORT_LABEL, labelOf } from "@/components/value-labels";
import { listNoMatch, listText } from "@/components/list-text";
import { oauthConnectionsHref } from "@/shared/oauth-connection-location";
import type { ConnectionTab } from "@/components/nav-model";
import type { TeamConnections, WaysIn } from "@/server/connections";

type Props = {
  tab: ConnectionTab;
  /** null: the team's page, every project the viewer may see. */
  project: string | null;
  data: TeamConnections;
  ways: WaysIn;
  /** `&tenant=…` or "". */
  qs: string;
  tenant: string;
  /** The agents a remote may be added to, each with its project. */
  agents: { project: string; agent: string }[];
  writableProjects: string[];
  organizationWrite: boolean;
  canConnectOAuth: boolean;
};

// A team tool's row opens nothing: the library editor lists every project that
// uses it, which a member limited to some projects may not see.
// Every other row opens the thing that defines it, on its own page (owner,
// 12 Dec 2026: Files is only a way in): an agent's mcpServers: its agent, a
// tool its tool, the project's AGENTS.md its settings.
const fileHref = (project: string | null, file: string, qs: string) => {
  if (project === null || file.startsWith("library/")) return undefined;
  const base = `/dashboard/${encodeURIComponent(project)}`;
  const amp = qs.startsWith("?") ? `&${qs.slice(1)}` : qs;
  const agent = /^agents\/([^/]+)\/agent\.md$/.exec(file);
  if (agent) return `${base}/agents/${encodeURIComponent(agent[1]!)}${qs.replace(/^&/, "?")}`;
  if (file === "AGENTS.md") return `${base}/settings${qs.replace(/^&/, "?")}#agents-md`;
  if (file.startsWith("tools/")) return `${base}/assets?kind=tools${amp}&open=${encodeURIComponent(assetOpenId({ path: file }))}`;
  return `${base}/edit?path=${encodeURIComponent(file)}${qs}`;
};

function Agents({ agents }: { agents: string[] }) {
  if (!agents.length) return <span className="text-fg-tertiary">{$t("components.connections-view.noAgent")}</span>;
  return <span className="flex flex-wrap gap-1">{agents.map((a) => <Chip key={a}>{a}</Chip>)}</span>;
}

export function ConnectionsView({ tab, project, data, ways, qs, tenant, agents, writableProjects, organizationWrite, canConnectOAuth }: Props) {
  const addTool = (mcp: boolean) => (organizationWrite || writableProjects.length > 0)
    ? <AddConnectionTool key={tab} mcp={mcp} tenant={tenant} project={project} projects={writableProjects} organization={organizationWrite} canConnectOAuth={canConnectOAuth} />
    : null;
  const oauthLink = <p className="text-sm"><Link href={oauthConnectionsHref(tenant, project ?? undefined)}>
    {$t("components.connections-view.signInWithOAuth")}
  </Link></p>;
  const team = project === null;
  const projectCol = team ? [{ key: "project", header: $t("components.connections-view.project"), hide: "sm" as const }] : [];
  const projectCell = (p: string) => (team ? { project: <Tag>{p}</Tag> } : {});
  const scopeCol = { key: "scope", header: $t("components.add-connection-tool.scope") };
  const scopeLabel = (p: string | null) => p ?? $t("components.connections-view.organizationScope");

  // The team's API endpoints (In/Out S1, FOL-786): the shared addresses any
  // key or connected app calls. A flow's own address (webhook, email, A2A)
  // has one home, its project's Flow endpoints, so this page only points there.
  if (tab === "in") {
    const projects = ways.projects;
    return (
      <Page className="space-y-8">
        <PageHeader title={$t("components.nav-model.apiEndpoints")} description={$rich("components.connections-view.inLine", { link: (c) => <Link href="/dashboard/docs/doors">{c}</Link> })} />
        <Panel title={$t("components.connections-view.programs")}>
          <div className="grid gap-3 text-sm">
            <div>{$rich("components.connections-view.restApi", { copyField: $el(<CopyField label={$t("components.copy-field.restApi")} value={ways.api} className="mt-1" />) })}</div>
            <div>{$rich("components.connections-view.openapi", { copyField: $el(<CopyField label={$t("components.copy-field.openapi")} value={ways.openapi} className="mt-1" />) })}</div>
            <div>{$rich("components.connections-view.mcpEndpoint", { copyField: $el(<CopyField label={$t("components.copy-field.mcpEndpoint")} value={ways.mcp} className="mt-1" />) })}</div>
            <div>{$rich("components.connections-view.socketEndpoint", { copyField: $el(<CopyField label={$t("components.copy-field.runSocket")} value={ways.socket} className="mt-1" />) })}</div>
            {ways.messages ? <div>{$rich("components.connections-view.modelEndpoint", { copyField: $el(<CopyField label={$t("components.copy-field.modelEndpoint")} value={ways.messages} className="mt-1" />) })}</div> : null}
          </div>
        </Panel>
        <Panel title={$t("components.connections-view.flowAddresses")} description={$t("components.connections-view.flowAddressesLine")}>
          {projects.length === 0 ? (
            <EmptyState bare compact icon={<DoorOpen />} title={$t("components.connections-view.noProjects")} />
          ) : (
            <ul className="divide-y divide-line">
              {projects.map((p) => (
                <li key={p.project} className="grid gap-2 py-2.5 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:items-center">
                  <Link href={`/dashboard/${encodeURIComponent(p.project)}/endpoints${qs ? `?${qs.slice(1)}` : ""}`} className="inline-flex min-w-0 items-center gap-2 text-sm font-medium hover:underline">
                    <span className="truncate">{p.project}</span>
                    <Chip>{$t("components.connections-view.flowEndpointCount", { n: p.endpoints.length })}</Chip>
                  </Link>
                  {/* This project's run socket, the shared address filled in. */}
                  <CopyField label={$t("components.copy-field.projectRunSocket", { project: p.project })} value={p.socket} className="w-full min-w-0" />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Page>
    );
  }

  if (tab === "remotes") {
    const rows: Row[] = data.remotes.map((r) => ({
      key: `${r.project}/${r.name}/${r.card}/${r.file}`,
      search: [r.name, r.card, r.project, ...r.agents].join(" "),
      href: fileHref(r.project, r.file, qs),
      icon: <Globe />,
      name: r.name,
      sub: <span className="font-mono">{r.card}</span>,
      cells: {
        ...projectCell(r.project),
        secret: r.secret ? <span className="font-mono">{r.secret}</span> : <span className="text-fg-tertiary">—</span>,
        agents: <Agents agents={r.agents} />,
      },
    }));
    return (
      <Page>
        <PageHeader title={$t("components.nav-model.remoteAgents")} description={withLearnMore($t("components.connections-view.remotesLine"), "a2a")} actions={<AddRemoteButton tenant={tenant} agents={agents} />} />
        <ResourceList
          text={listText()}
          noMatch={listNoMatch()}
          id={team ? "team-remotes" : "remotes"}
          search={$t("components.connections-view.search")}
          nameHeader={$t("components.connections-view.name")}
          columns={[...projectCol, { key: "secret", header: $t("components.connections-view.secret"), hide: "md" }, { key: "agents", header: $t("components.connections-view.agents") }]}
          rows={rows}
          empty={<EmptyState icon={<Globe />} title={$t("components.connections-view.noRemotes")} description={$t("components.connections-view.noRemotesHint")} />}
        />
      </Page>
    );
  }

  if (tab === "mcp") {
    const rows: Row[] = data.mcpServers.map((m) => ({
      key: `${m.project}/${m.name}/${m.target}/${m.file}`,
      search: [m.name, m.target, scopeLabel(m.project), ...m.agents].join(" "),
      href: fileHref(m.project, m.file, qs),
      icon: <Server />,
      name: m.name,
      sub: <span className="font-mono">{m.target}</span>,
      cells: {
        scope: <Tag>{scopeLabel(m.project)}</Tag>,
        transport: <Tag>{labelOf(MCP_TRANSPORT_LABEL, m.transport)}</Tag>,
        auth: m.authenticated ? <Chip>{$t("components.connections-view.authenticated")}</Chip> : <span className="text-fg-tertiary">—</span>,
        agents: <Agents agents={m.agents} />,
      },
    }));
    return (
      <Page>
        <PageHeader title={$t("components.nav-model.mcpServers")} description={withLearnMore($t("components.connections-view.mcpLine"), "mcp")} actions={addTool(true)} />
        {oauthLink}
        <ResourceList
          text={listText()}
          noMatch={listNoMatch()}
          id={team ? "team-mcp-servers" : "mcp-servers"}
          search={$t("components.connections-view.search")}
          nameHeader={$t("components.connections-view.name")}
          columns={[scopeCol, { key: "transport", header: $t("components.connections-view.transport"), hide: "sm" }, { key: "auth", header: $t("components.connections-view.auth"), hide: "md" }, { key: "agents", header: $t("components.connections-view.agents") }]}
          rows={rows}
          empty={<EmptyState icon={<Server />} title={$t("components.connections-view.noMcp")} description={$t("components.connections-view.noMcpHint")} />}
        />
      </Page>
    );
  }

  const rows: Row[] = data.apis.map((a) => ({
    key: `${a.project}/${a.name}/${a.target}/${a.file}`,
    search: [a.name, a.target, a.kind, scopeLabel(a.project), ...a.agents].join(" "),
    href: fileHref(a.project, a.file, qs),
    icon: <Cable />,
    name: a.name,
    sub: <span className="font-mono">{a.target}</span>,
    cells: {
      scope: <Tag>{scopeLabel(a.project)}</Tag>,
      kind: <Tag>{labelOf(API_KIND_LABEL, a.kind)}</Tag>,
      methods: <span className="font-mono text-fg-secondary">{a.methods.join(" ")}</span>,
      agents: <Agents agents={a.agents} />,
    },
  }));
  const sites: Row[] = data.sites.map((s) => ({
    key: `${s.project}/${s.host}`,
    search: [s.host, s.project, ...s.from].join(" "),
    icon: <Globe />,
    name: s.host,
    cells: { ...projectCell(s.project), from: <Agents agents={s.from} /> },
  }));
  return (
    <Page>
      <PageHeader title={$t("components.nav-model.apisServices")} description={$t("components.connections-view.servicesLine")} actions={addTool(false)} />
      {oauthLink}
      <ResourceList
        text={listText()}
        noMatch={listNoMatch()}
        id={team ? "team-services" : "services"}
        search={$t("components.connections-view.search")}
        nameHeader={$t("components.connections-view.name")}
        columns={[scopeCol, { key: "kind", header: $t("components.connections-view.kind"), hide: "sm" }, { key: "methods", header: $t("components.connections-view.methods"), hide: "md" }, { key: "agents", header: $t("components.connections-view.agents") }]}
        rows={rows}
        empty={<EmptyState icon={<Cable />} title={$t("components.connections-view.noApis")} description={$t("components.connections-view.noApisHint")} />}
      />
      <h2 className="mt-8 mb-1 text-sm font-medium">{$t("components.connections-view.sites")}</h2>
      <p className="mb-3 text-sm text-fg-secondary">{$t("components.connections-view.sitesLine")}</p>
      <ResourceList
        text={listText()}
        noMatch={listNoMatch()}
        id={team ? "team-sites" : "sites"}
        search={$t("components.connections-view.search")}
        nameHeader={$t("components.connections-view.site")}
        columns={[...projectCol, { key: "from", header: $t("components.connections-view.addedBy") }]}
        rows={sites}
        empty={<EmptyState icon={<Globe />} title={$t("components.connections-view.noSites")} />}
      />
    </Page>
  );
}
