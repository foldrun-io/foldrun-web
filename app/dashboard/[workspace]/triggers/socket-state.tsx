// trigger: websocket (FOL-686): a held connection as the platform last saw
// it — connected, reconnecting and when it tries next, refused and why, the
// last thing that went wrong. Shown on the Triggers page and in a flow's
// trigger card. A server component: it reads nothing, it is handed states.

import { $t } from "@/i18n";
import { LocalTime } from "@/components/local-time";
import { Chip, type Tone } from "@foldrun/ui/react/page";
import { SOCKET_REASON_LABEL, SOCKET_STATE_LABEL, labelOf } from "@/components/value-labels";
import type { SocketState } from "@/platform/socket-triggers";

const TONE: Record<string, Tone> = { connected: "good", connecting: "info", reconnecting: "warn", refused: "bad", closed: "default" };
const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" };

export function SocketStateView({ state: s, showFlow = false }: { state: SocketState & { stale?: true }; showFlow?: boolean }) {
  return (
    <div className="min-w-0 space-y-1.5 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {showFlow && <span className="font-medium text-fg">{s.flow}</span>}
        <Chip tone={s.stale ? "default" : (TONE[s.state] ?? "default")}>{labelOf(SOCKET_STATE_LABEL, s.state)}</Chip>
        {s.reason && <span className="text-fg">{labelOf(SOCKET_REASON_LABEL, s.reason)}</span>}
        <span className="min-w-0 truncate font-mono text-fg-muted">{s.url}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-fg-muted">
        <dt>{$t("workspace.triggers-socket-state.since")}</dt>
        <dd className="tabular-nums"><LocalTime iso={s.since} options={WHEN} /></dd>
        {s.state === "reconnecting" && s.nextTryAt && (
          <>
            <dt>{$t("workspace.triggers-socket-state.nextTry")}</dt>
            <dd className="tabular-nums"><LocalTime iso={s.nextTryAt} options={WHEN} /></dd>
          </>
        )}
        {(s.messages ?? 0) > 0 && (
          <>
            <dt>{$t("workspace.triggers-socket-state.messages")}</dt>
            <dd className="tabular-nums">{$t("workspace.triggers-socket-state.messagesRuns", { messages: s.messages ?? 0, started: s.started ?? 0 })}</dd>
          </>
        )}
        {s.lastEventId && (
          <>
            <dt>{$t("workspace.triggers-socket-state.lastEventId")}</dt>
            <dd className="truncate font-mono">{s.lastEventId}</dd>
          </>
        )}
        {s.lastError && (
          <>
            <dt>{$t("workspace.triggers-socket-state.lastError")}</dt>
            <dd className="min-w-0 break-words">{s.lastError}</dd>
          </>
        )}
      </dl>
      {s.stale && <p className="text-fg-muted">{$t("workspace.triggers-socket-state.stale")}</p>}
    </div>
  );
}
