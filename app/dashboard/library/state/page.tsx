// The team's State: every project's state/ files in one list (owner, 6 Dec
// 2026: State a door on the team sidebar "like knowledge and memory"). State
// is not a shared kind — runs write it inside their own project, and a run
// reads only its own — so this page is a view of the projects, like the
// team's Storage: a row opens the file on its project's State page, where it
// is read, fixed and made. Under library/, not its own top segment: a project
// may be named "state" (Codex).

import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { Database } from "lucide-react";
import { Page, PageHeader, EmptyState, Tag } from "@foldrun/ui/react/page";
import { ResourceList, type Row } from "@foldrun/ui/react/list";
import { listWorkspaces, workspaceDir } from "@/lib/store";
import { scopeAllows } from "@/platform/scope";
import { viewerScope } from "@/server/users";
import { listStateFiles, humanSize } from "@/server/state-files";
import { assetOpenId } from "@/components/asset-fields";
import { LocalTime } from "@/components/local-time";
import { listNoMatch, listText } from "@/components/list-text";
import { requestLocale } from "@/server/locale";

export const dynamic = "force-dynamic";


export default async function TeamStatePage({ searchParams }: { searchParams: Promise<{ tenant?: string }> }) {
  await requestLocale();
  const { tenant = "default" } = await searchParams;
  const qs = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  const scope = await viewerScope();
  const projects = listWorkspaces(tenant).filter((w) => scopeAllows(scope, w.name)).map((w) => w.name);

  const rows: Row[] = projects.flatMap((ws) =>
    listStateFiles(workspaceDir(tenant, ws)).map((f) => ({
      key: `${ws}/${f.path}`,
      search: [f.name, f.path, ws].join(" "),
      href: `/dashboard/${encodeURIComponent(ws)}/assets?kind=state${qs}&open=${encodeURIComponent(assetOpenId({ path: f.path }))}`,
      icon: <Database />,
      name: f.name,
      sub: (
        <>
          <span className="font-mono">{`workspace/${f.path}`}</span>
          {/* Project, size and date stay readable on a phone, where their columns are hidden. */}
          <span className="sm:hidden"> · {ws}</span>
          <span className="md:hidden"> · {humanSize(f.size)}</span>
          <span className="sm:hidden"> · <LocalTime iso={f.changed} /></span>
        </>
      ),
      cells: {
        project: <Tag>{ws}</Tag>,
        size: <span className="tabular-nums text-fg-secondary">{humanSize(f.size)}</span>,
        changed: <LocalTime iso={f.changed} className="text-fg-secondary" />,
      },
    })),
  );

  return (
    <Page>
      <PageHeader title={$t("state.page.state")} description={withLearnMore($t("state.page.line"), "knowledge-and-memory#state-is-the-bookmark")} />
      <ResourceList
        text={listText()}
        noMatch={listNoMatch()}
        id="team-state"
        search={$t("state.page.search")}
        nameHeader={$t("state.page.file")}
        columns={[
          { key: "project", header: $t("state.page.project"), hide: "sm" },
          { key: "size", header: $t("state.page.size"), hide: "md" },
          { key: "changed", header: $t("state.page.changed"), hide: "sm" },
        ]}
        rows={rows}
        empty={<EmptyState icon={<Database />} title={$t("state.page.none")} description={$t("state.page.noneHint")} />}
      />
    </Page>
  );
}
