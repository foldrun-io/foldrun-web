// The gate on a workspace's pages: a member scoped to some workspaces is
// shown the others as not there. The API refuses the same way (server/api.ts);
// this is the page half. No session (dev mode) sees everything.

import { freshenDashboardProject } from "@/server/fresh";
import { requestLocale } from "@/server/locale";
export default async function WorkspaceGate({ params, children }: { params: Promise<{ workspace: string }>; children: React.ReactNode }) {
  await requestLocale();
  const { workspace } = await params;
  await freshenDashboardProject(workspace);
  return children;
}
