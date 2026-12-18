// The team's In/Out doors read from every project's files (owner, 6 Dec
// 2026), each row naming its project; only the projects the viewer may see.
// Under library/, as State is: a project may be named "connections".

import { headers } from "next/headers";
import { listAgents, listWorkspaces } from "@/lib/store";
import { can } from "@/platform/permissions";
import { scopeAllows } from "@/platform/scope";
import { viewerRole, viewerScope } from "@/server/users";
import { requestBrand, requestLocale } from "@/server/locale";
import { installOrigin } from "@/server/auth-flows";
import { teamConnections, waysIn } from "@/server/connections";
import { connectionsTab } from "@/components/nav-model";
import { ConnectionsView } from "@/components/connections-view";

export const dynamic = "force-dynamic";

export default async function TeamConnectionsPage({ searchParams }: { searchParams: Promise<{ tenant?: string; tab?: string | string[] }> }) {
  await requestLocale();
  const { tenant = "default", tab } = await searchParams;
  const qs = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  const [scope, role] = await Promise.all([viewerScope(), viewerRole()]);
  const projects = listWorkspaces(tenant).filter((w) => scopeAllows(scope, w.name)).map((w) => w.name);
  const reqHeaders = await headers();
  const host = reqHeaders.get("host");
  const hostOrigin = `${host && /^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host ?? "localhost"}`;
  const brand = await requestBrand();
  const origin = installOrigin() ?? hostOrigin;
  return (
    <ConnectionsView
      tab={connectionsTab(typeof tab === "string" ? tab : null)}
      project={null}
      // The team shelf (library tools) belongs to every project: shown to a viewer who sees them all (Codex).
      data={await teamConnections(tenant, scope === null ? null : projects)}
      ways={waysIn(origin, tenant, projects, brand, { headers: reqHeaders })}
      qs={qs}
      tenant={tenant}
      writableProjects={role === null || can(role, "project:write") ? projects : []}
      organizationWrite={scope === null && (role === null || can(role, "instructions:write"))}
      canConnectOAuth={role === null || can(role, "secrets:write")}
      agents={connectionsTab(typeof tab === "string" ? tab : null) === "remotes" ? projects.flatMap((w) => listAgents(tenant, w).map((a) => ({ project: w, agent: a.name }))) : []}
    />
  );
}
