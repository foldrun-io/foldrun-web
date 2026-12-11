// A project's Out doors read from its files (owner, 6 Dec 2026): MCP servers,
// Remote agents, APIs & services, by ?tab= (components/nav-model.ts). Its
// ways in moved to Flow endpoints (In/Out S1, FOL-786); `?tab=in` or no tab
// lands there.

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { listAgents, listWorkspaces } from "@/lib/store";
import { requestBrand, requestLocale } from "@/server/locale";
import { installOrigin } from "@/server/auth-flows";
import { teamConnections, waysIn } from "@/server/connections";
import { connectionsTab, endpointsHref } from "@/components/nav-model";
import { ConnectionsView } from "@/components/connections-view";

export const dynamic = "force-dynamic";

export default async function ProjectConnectionsPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string; tab?: string | string[] }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant = "default", tab } = await searchParams;
  if (!listWorkspaces(tenant).some((w) => w.name === workspace)) notFound();
  const part = connectionsTab(typeof tab === "string" ? tab : null);
  if (part === "in") redirect(endpointsHref(workspace, "list", tenant));
  const qs = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  const host = (await headers()).get("host");
  const origin = installOrigin() ?? `${host && /^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host ?? "localhost"}`;
  return (
    <ConnectionsView
      tab={part}
      project={workspace}
      data={await teamConnections(tenant, [workspace])}
      ways={waysIn(origin, tenant, [workspace], await requestBrand())}
      qs={qs}
      tenant={tenant}
      accountWide={false}
      agents={connectionsTab(typeof tab === "string" ? tab : null) === "remotes" ? [workspace].flatMap((w) => listAgents(tenant, w).map((a) => ({ project: w, agent: a.name }))) : []}
    />
  );
}
