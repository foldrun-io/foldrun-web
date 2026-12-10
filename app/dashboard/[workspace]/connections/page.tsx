// A project's In/Out doors read from its files (owner, 6 Dec 2026): Ways in,
// Remote agents, MCP servers, APIs & services, by ?tab= (components/nav-model.ts).

import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { listWorkspaces } from "@/lib/store";
import { requestBrand, requestLocale } from "@/server/locale";
import { installOrigin } from "@/server/auth-flows";
import { teamConnections, waysIn } from "@/server/connections";
import { connectionsTab } from "@/components/nav-model";
import { ConnectionsView } from "@/components/connections-view";

export const dynamic = "force-dynamic";

export default async function ProjectConnectionsPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string; tab?: string | string[] }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant = "default", tab } = await searchParams;
  if (!listWorkspaces(tenant).some((w) => w.name === workspace)) notFound();
  const qs = tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : "";
  const host = (await headers()).get("host");
  const origin = installOrigin() ?? `${host && /^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host ?? "localhost"}`;
  return (
    <ConnectionsView
      tab={connectionsTab(typeof tab === "string" ? tab : null)}
      project={workspace}
      data={await teamConnections(tenant, [workspace])}
      ways={waysIn(origin, tenant, [workspace], await requestBrand())}
      qs={qs}
    />
  );
}
