// The project's shared session (FOL-550), on its Runs page: one coding agent
// the project's editors take turns with. Every member reads the same history
// (who asked what, what it answered, the revision each turn made); an editor
// gets the box to take the next turn. Rendered on the server from what
// GET …/shared-agent answers.

import { $t } from "@/i18n";
import { Panel } from "@foldrun/ui/react/page";
import { LocalTime } from "@/components/local-time";
import { SharedAgentComposer } from "@/components/shared-agent-composer";
import { SharedAgentUnavailable } from "@/platform/shared-agent";
import { can } from "@/platform/permissions";
import { allowedWorkspaces } from "@/server/users";
import { currentShared, type SharedAgentView } from "@/server/shared-agent";
import { RUN_STATUS_LABEL } from "@/components/value-labels";

const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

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
  const admin = can(viewer.role, "workspace:manage");
  const base = `/v1/workspaces/${encodeURIComponent(workspace)}/shared-agent`;
  return (
    <Panel
      title={$t("workspace.shared-agent-panel.title")}
      description={view.snapshot ? $t("workspace.shared-agent-panel.descriptionAt", { revision: String(view.revision) }) : $t("workspace.shared-agent-panel.description")}
      className="mb-6"
    >
      {view.busy && (
        <p className="mb-3 text-sm">
          {$t("workspace.shared-agent-panel.busy", { who: view.busy.by })} <LocalTime iso={view.busy.since} options={WHEN} />
        </p>
      )}
      {view.turns.length === 0 ? (
        <p className="text-sm text-fg-muted">{$t("workspace.shared-agent-panel.empty")}</p>
      ) : (
        <ol className="space-y-4">
          {view.turns.map((t) => (
            <li key={t.id} className="border-s-2 border-border ps-3">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
                <span className="font-medium text-fg">{t.mine ? $t("workspace.shared-agent-panel.you", { who: t.by }) : t.by}</span>
                <LocalTime iso={t.at} options={WHEN} />
                <span>{t.kind === "publish" ? $t("workspace.shared-agent-panel.published") : (RUN_STATUS_LABEL[t.status === "done" ? "completed" : t.status] ?? RUN_STATUS_LABEL.failed)}</span>
                {t.revision !== null && <span>{$t("workspace.shared-agent-panel.revision", { revision: String(t.revision) })}</span>}
              </div>
              {t.prompt && <p className="mt-1 whitespace-pre-wrap break-words text-sm font-medium">{t.prompt}</p>}
              {t.answer && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{t.answer}</p>}
              {t.note && <p className="mt-1 text-xs text-fg-muted">{t.note}</p>}
            </li>
          ))}
        </ol>
      )}
      <SharedAgentComposer
        workspace={workspace}
        tenant={tenant}
        editor={editor}
        canStop={Boolean(view.busy && (view.busy.mine || admin))}
        busy={Boolean(view.busy)}
        download={view.snapshot ? `${base}/revision` : null}
      />
    </Panel>
  );
}
