// A conversation's messages with other sessions (FOL-307), on its Runs page
// while that conversation is open: what other sessions sent it and what it
// sent them, oldest first, each with where it stands. Rendered on the server
// from the functions GET …/sessions/<context>/messages (and ?sent=1) call.

import { $t } from "@/i18n";
import { Panel } from "@foldrun/ui/react/page";
import { LocalTime } from "@/components/local-time";
import { contextIdProblem } from "@/lib/conversation";
import { listSentSessionMessages, listSessionMessages, SessionMessagesUnavailable } from "@/platform/session-messages";
import { threadOf, type ThreadRow } from "@/components/session-thread";
import { ownerOf } from "@/platform/session-owners";
import { pageViewerOwns } from "@/server/session-owner";

const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

export async function SessionMessagesPanel({ tenant, workspace, context }: { tenant: string; workspace: string; context: string }) {
  // The id comes from the address bar: read only one the API itself would take.
  if (contextIdProblem(context)) return null;
  // A registered session's messages are its owner's alone (FOL-461).
  const owner = await ownerOf(tenant, workspace, context);
  const notYours = (o: NonNullable<typeof owner>) => (
    <Panel title={$t("workspace.session-messages-panel.title")} className="mb-6">
      <p className="text-sm text-fg-muted">{$t("workspace.session-messages-panel.notYours", { owner: o.ownerName })}</p>
    </Panel>
  );
  if (owner && !(await pageViewerOwns(owner))) return notYours(owner);
  let messages: ThreadRow[];
  try {
    // Guarded in each statement by the registration the viewer was checked on (nobody's when none): a session
    // registered or made again meanwhile gives them nothing (Codex).
    const reg = owner?.reg ?? null;
    messages = threadOf(await listSessionMessages(tenant, workspace, context, { limit: 50, reg }), await listSentSessionMessages(tenant, workspace, context, { limit: 50, reg }));
  } catch (err) {
    // No platform database (a laptop install): no messages to show.
    if (err instanceof SessionMessagesUnavailable) return null;
    throw err;
  }
  if (!messages.length) return null;
  return (
    <Panel title={$t("workspace.session-messages-panel.title")} description={$t("workspace.session-messages-panel.description")} className="mb-6">
      <ol className="space-y-4">
        {messages.map((m) => {
          const other = m.direction === "out" ? m.context : (m.fromContext ?? null);
          const used = Boolean(m.run || m.usedLocally);
          const state =
            m.direction === "out"
              ? used
                ? $t("workspace.session-messages-panel.readThere")
                : $t("workspace.session-messages-panel.waitingThere")
              : used
                ? $t("workspace.session-messages-panel.taken")
                : $t("workspace.session-messages-panel.waiting");
          return (
            <li key={`${m.direction}-${m.id}`} className="border-s-2 border-border ps-3">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
                <span className="font-medium text-fg">
                  {m.direction === "out"
                    ? $t("workspace.session-messages-panel.sentTo", { other: other ?? "" })
                    : other
                      ? $t("workspace.session-messages-panel.from", { other, who: m.from })
                      : $t("workspace.session-messages-panel.fromPerson", { who: m.from })}
                </span>
                {m.direction === "in" && (
                  <span>
                    {m.fromPlace === "cloud"
                      ? $t("workspace.session-messages-panel.fromCloud")
                      : m.fromPlace === "local"
                        ? $t("workspace.session-messages-panel.fromLocal")
                        : $t("workspace.session-messages-panel.placeUnknown")}
                  </span>
                )}
                <LocalTime iso={m.at} options={WHEN} />
                <span>{state}</span>
                {m.direction === "in" && m.outside && m.fromContext && <span>{$t("workspace.session-messages-panel.outside")}</span>}
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.text}</p>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
