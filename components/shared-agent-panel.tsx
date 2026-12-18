// The project's shared session (FOL-550), on its Runs page: one coding agent
// the project's editors take turns with. Every member reads the same history
// (who asked what, what it answered, the revision each turn made); an editor
// gets the box to take the next turn. The first view is rendered here from
// what GET …/shared-agent answers; SharedAgentLive then follows the stream
// (FOL-690).

import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { Panel } from "@foldrun/ui/react/page";
import { SharedAgentLive } from "@/components/shared-agent-live";
import { SharedAgentUnavailable } from "@/platform/shared-agent";
import { can } from "@/platform/permissions";
import { allowedWorkspaces } from "@/server/users";
import { currentShared, type SharedAgentView } from "@/server/shared-agent";

export async function SharedAgentPanel({ tenant, workspace, viewer }: { tenant: string; workspace: string; viewer: { id: string; tenant: string; role: Parameters<typeof can>[0] | null } | null }) {
  // Only for a member of this account, reading their own account.
  if (!viewer?.role || viewer.tenant !== tenant) return null;
  let view: SharedAgentView;
  try {
    view = await currentShared(tenant, workspace, viewer.id, 20);
  } catch (err) {
    // No platform database (a laptop install): no shared session.
    if (err instanceof SharedAgentUnavailable) return null;
    throw err;
  }
  const scope = await allowedWorkspaces(tenant, viewer.id).catch((): string[] | null => []);
  const editor = can(viewer.role, "run:start") && (scope === null || scope.includes(workspace));
  const admin = can(viewer.role, "project:manage");
  return (
    <Panel title={$t("workspace.shared-agent-panel.title")} description={withLearnMore($t("workspace.shared-agent-panel.description"), "runs#the-shared-session")} className="mb-6">
      <SharedAgentLive workspace={workspace} tenant={tenant} initial={view} editor={editor} admin={admin} />
    </Panel>
  );
}
