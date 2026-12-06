// The In/Out doors read from a project's files (owner, 6 Dec 2026): Ways in,
// Remote agents, MCP servers, APIs & services — one view for a project's page
// and the team's, which adds a Project column. Read-only: names, hosts and
// paths only (server/connections.ts); a row opens the file it is written in.

import { $rich, $t, $el } from "@/i18n";
import { Cable, DoorOpen, Globe, Server } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { Page, PageHeader, Panel, EmptyState, Tag, Chip } from "@foldrun/ui/react/page";
import { ResourceList, type Row } from "@foldrun/ui/react/list";
import { TableCard, Table, THead, TBody, TR, TH, TD } from "@foldrun/ui/react/table";
import { CopyField } from "@/components/copy-field";
import { API_KIND_LABEL, MCP_TRANSPORT_LABEL, labelOf } from "@/components/value-labels";
import { listNoMatch, listText } from "@/components/list-text";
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
};

// A team tool's row opens nothing: the library editor lists every project that
// uses it, which a member limited to some projects may not see.
const fileHref = (project: string, file: string, qs: string) =>
  file.startsWith("library/") ? undefined : `/dashboard/${encodeURIComponent(project)}/edit?path=${encodeURIComponent(file)}${qs}`;

function Agents({ agents }: { agents: string[] }) {
  if (!agents.length) return <span className="text-fg-tertiary">{$t("components.connections-view.noAgent")}</span>;
  return <span className="flex flex-wrap gap-1">{agents.map((a) => <Chip key={a}>{a}</Chip>)}</span>;
}

export function ConnectionsView({ tab, project, data, ways, qs }: Props) {
  const team = project === null;
  const projectCol = team ? [{ key: "project", header: $t("components.connections-view.project"), hide: "sm" as const }] : [];
  const projectCell = (p: string) => (team ? { project: <Tag>{p}</Tag> } : {});

  if (tab === "in") {
    const projects = ways.projects;
    return (
      <Page>
        <PageHeader title={$t("components.nav-model.waysIn")} description={$rich("components.connections-view.inLine", { link: (c) => <Link href="/dashboard/docs/doors">{c}</Link> })} />
        <Panel title={$t("components.connections-view.programs")}>
          <div className="grid gap-3 text-sm">
            <div>{$rich("components.connections-view.restApi", { copyField: $el(<CopyField value={ways.api} className="mt-1" />) })}</div>
            <div>{$rich("components.connections-view.openapi", { copyField: $el(<CopyField value={ways.openapi} className="mt-1" />) })}</div>
            <div>{$rich("components.connections-view.mcpEndpoint", { copyField: $el(<CopyField value={ways.mcp} className="mt-1" />) })}</div>
          </div>
        </Panel>
        {projects.length === 0 ? (
          <EmptyState icon={<DoorOpen />} title={$t("components.connections-view.noProjects")} />
        ) : (
          <TableCard>
            <Table>
              <THead>
                <TR>
                  {team ? <TH>{$t("components.connections-view.project")}</TH> : null}
                  <TH>{$t("components.connections-view.socket")}</TH>
                  <TH>{$t("components.connections-view.webhookFlows")}</TH>
                  <TH>{$t("components.connections-view.emailFlows")}</TH>
                  <TH>{$t("components.connections-view.a2aFlows")}</TH>
                </TR>
              </THead>
              <TBody>
                {projects.map((p) => (
                  <TR key={p.project}>
                    {team ? <TD><Tag>{p.project}</Tag></TD> : null}
                    <TD><CopyField value={p.socket} /></TD>
                    <TD>
                      {p.webhooks.length ? (
                        <Link href={`/dashboard/${encodeURIComponent(p.project)}/triggers?tab=triggers${qs}`}>{p.webhooks.join(", ")}</Link>
                      ) : <span className="text-fg-tertiary">—</span>}
                    </TD>
                    <TD>
                      {p.email.length ? (
                        <Link href={`/dashboard/${encodeURIComponent(p.project)}/triggers?tab=triggers${qs}`}>{p.email.join(", ")}</Link>
                      ) : <span className="text-fg-tertiary">—</span>}
                    </TD>
                    <TD>
                      {p.a2a.length ? (
                        <span className="grid gap-1">
                          {p.a2a.map((a) => (
                            <span key={a.flow} className="flex items-center gap-2">
                              <Link href={`/dashboard/${encodeURIComponent(p.project)}/triggers?tab=a2a${qs}`}>{a.flow}</Link>
                              {a.published ? null : <Chip>{$t("components.connections-view.notPublished")}</Chip>}
                            </span>
                          ))}
                        </span>
                      ) : <span className="text-fg-tertiary">—</span>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableCard>
        )}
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
        <PageHeader title={$t("components.nav-model.remoteAgents")} description={$t("components.connections-view.remotesLine")} />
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
      search: [m.name, m.target, m.project, ...m.agents].join(" "),
      href: fileHref(m.project, m.file, qs),
      icon: <Server />,
      name: m.name,
      sub: <span className="font-mono">{m.target}</span>,
      cells: {
        ...projectCell(m.project),
        transport: <Tag>{labelOf(MCP_TRANSPORT_LABEL, m.transport)}</Tag>,
        auth: m.authenticated ? <Chip>{$t("components.connections-view.authenticated")}</Chip> : <span className="text-fg-tertiary">—</span>,
        agents: <Agents agents={m.agents} />,
      },
    }));
    return (
      <Page>
        <PageHeader title={$t("components.nav-model.mcpServers")} description={$t("components.connections-view.mcpLine")} />
        <ResourceList
          text={listText()}
          noMatch={listNoMatch()}
          id={team ? "team-mcp-servers" : "mcp-servers"}
          search={$t("components.connections-view.search")}
          nameHeader={$t("components.connections-view.name")}
          columns={[...projectCol, { key: "transport", header: $t("components.connections-view.transport"), hide: "sm" }, { key: "auth", header: $t("components.connections-view.auth"), hide: "md" }, { key: "agents", header: $t("components.connections-view.agents") }]}
          rows={rows}
          empty={<EmptyState icon={<Server />} title={$t("components.connections-view.noMcp")} description={$t("components.connections-view.noMcpHint")} />}
        />
      </Page>
    );
  }

  const rows: Row[] = data.apis.map((a) => ({
    key: `${a.project}/${a.name}/${a.target}/${a.file}`,
    search: [a.name, a.target, a.kind, a.project, ...a.agents].join(" "),
    href: fileHref(a.project, a.file, qs),
    icon: <Cable />,
    name: a.name,
    sub: <span className="font-mono">{a.target}</span>,
    cells: {
      ...projectCell(a.project),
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
      <PageHeader title={$t("components.nav-model.apisServices")} description={$t("components.connections-view.servicesLine")} />
      <ResourceList
        text={listText()}
        noMatch={listNoMatch()}
        id={team ? "team-services" : "services"}
        search={$t("components.connections-view.search")}
        nameHeader={$t("components.connections-view.name")}
        columns={[...projectCol, { key: "kind", header: $t("components.connections-view.kind"), hide: "sm" }, { key: "methods", header: $t("components.connections-view.methods"), hide: "md" }, { key: "agents", header: $t("components.connections-view.agents") }]}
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
