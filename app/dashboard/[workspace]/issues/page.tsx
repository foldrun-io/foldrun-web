import { freshenDashboardProject } from "@/server/fresh";
// A project's Issues: the team's list narrowed to this project, under the
// project's own address so the sidebar stays the project's (owner, 13 Dec
// 2026: Issues under the project's Monitor). The layout's gate refuses a
// project the viewer may not see; one that does not exist is a 404, as its
// Runs and Monitor pages are.

import fs from "node:fs";
import { notFound } from "next/navigation";
import { workspaceDir } from "@/lib/store";
import { requestLocale } from "@/server/locale";
import { IssuesView } from "@/app/dashboard/issues/issues-view";
export const dynamic = "force-dynamic";

export default async function WorkspaceIssuesPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string; status?: string }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant: requestedTenant, status } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  return <IssuesView tenant={tenant} status={status} workspace={workspace} project />;
}
