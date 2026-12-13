// A project's Issues: the team's list narrowed to this project, under the
// project's own address so the sidebar stays the project's (owner, 13 Dec
// 2026: Issues under the project's Monitor). The layout's gate refuses a
// project the viewer may not see.

import { requestLocale } from "@/server/locale";
import { IssuesView } from "@/app/dashboard/issues/issues-view";
export const dynamic = "force-dynamic";

export default async function WorkspaceIssuesPage({ params, searchParams }: { params: Promise<{ workspace: string }>; searchParams: Promise<{ tenant?: string; status?: string }> }) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant, status } = await searchParams;
  return <IssuesView tenant={tenant} status={status} workspace={workspace} project />;
}
