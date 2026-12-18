// The team's Issues: every project's, or one project's with ?project=.
// The list itself is IssuesView, which a project's own Issues page shares.

import { requestLocale } from "@/server/locale";
import { IssuesView } from "./issues-view";
export const dynamic = "force-dynamic";

export default async function IssuesPage({ searchParams }: { searchParams: Promise<{ tenant?: string; status?: string; project?: string; workspace?: string }> }) {
  await requestLocale();
  const { tenant, status, project, workspace } = await searchParams;
  return <IssuesView tenant={tenant} status={status} workspace={project ?? workspace} />;
}
