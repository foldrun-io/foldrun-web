import { freshenDashboardProject } from "@/server/fresh";
// A project's Out doors read from its files (owner, 6 Dec 2026): MCP servers,
// Remote agents, APIs & services, by ?tab= (components/nav-model.ts). Its
// ways in moved to Flow endpoints (In/Out S1, FOL-786); `?tab=in` or no tab
// lands there.

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { can } from "@/platform/permissions";
import { scopeAllows } from "@/platform/scope";
import { viewerRole, viewerScope } from "@/server/users";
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
  const { tenant: requestedTenant, tab } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  const [scope, role] = await Promise.all([viewerScope(), viewerRole()]);
  if (!scopeAllows(scope, workspace)) notFound();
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
      data={await teamConnections(tenant, scope, workspace)}
      ways={waysIn(origin, tenant, [workspace], await requestBrand())}
      qs={qs}
      tenant={tenant}
      writableProjects={role === null || can(role, "project:write") ? [workspace] : []}
      organizationWrite={scope === null && (role === null || can(role, "instructions:write"))}
      canConnectOAuth={role === null || can(role, "secrets:write")}
      agents={connectionsTab(typeof tab === "string" ? tab : null) === "remotes" ? [workspace].flatMap((w) => listAgents(tenant, w).map((a) => ({ project: w, agent: a.name }))) : []}
    />
  );
}
