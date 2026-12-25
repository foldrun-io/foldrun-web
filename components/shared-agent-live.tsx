"use client";

// The project's shared session as a live chat (FOL-690, slice 4): the history
// the server rendered, then GET …/shared-agent/stream followed with
// EventSource — each `state` replaces the history (turns, the running one,
// the waiting ones), each `live` line goes under the running turn as it
// happens — and the composer below. The same stream koder follows.

import { $el, $rich, $t } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { LocalTime } from "@/components/local-time";
import { WithEmails } from "@/components/email";
import { SharedAgentComposer } from "@/components/shared-agent-composer";
import { RUN_STATUS_LABEL } from "@/components/value-labels";
import { HUE_TEXT, toolLabel } from "@/components/tool-title";
import { sendWrite } from "@/components/send-write";
import { Toast } from "@foldrun/ui/react/toast";
import type { SharedAgentView } from "@/server/shared-agent";
import type { LiveLine } from "@/server/shared-live";

const WHEN: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

/** The words of a turn's status. */
function statusWord(kind: string, status: string): string {
  if (kind === "publish") return $t("components.shared-agent-live.published");
  if (status === "waiting") return $t("components.shared-agent-live.waiting");
  return RUN_STATUS_LABEL[status === "done" ? "completed" : status] ?? RUN_STATUS_LABEL.failed;
}

function Who({ by, mine }: { by: string; mine: boolean }) {
  return <span className="font-medium text-fg">{mine ? $rich("components.shared-agent-live.you", { who: $el(<WithEmails text={by} />) }) : <WithEmails text={by} />}</span>;
}

function Line({ line }: { line: LiveLine }) {
  if (line.kind === "text") return <p className="whitespace-pre-wrap break-words text-sm">{line.text}</p>;
  const label = toolLabel(line.tool ?? "", "", line.display ?? null);
  if (line.kind === "tool") {
    return (
      <p className="font-mono text-xs">
        <span className={HUE_TEXT[label.hue]}>{label.title}</span>
      </p>
    );
  }
  // An end that succeeded adds nothing a person needs; one that failed says so.
  if (line.ok !== false) return null;
  return <p className="font-mono text-xs text-fg-muted">{$t("components.shared-agent-live.toolFailed", { title: label.title })}</p>;
}

type TurnView = SharedAgentView["turns"][number];

function TurnItem({ t, running, shownLines }: { t: TurnView; running: string | null; shownLines: LiveLine[] }) {
  return (
    <li className="border-s-2 border-border ps-3">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
        <Who by={t.by} mine={t.mine} />
        <LocalTime iso={t.at} options={WHEN} />
        <span>{statusWord(t.kind, t.status)}</span>
        {t.revision !== null && <span>{$t("components.shared-agent-live.revision", { revision: String(t.revision) })}</span>}
      </div>
      {t.prompt && <p className="mt-1 whitespace-pre-wrap break-words text-sm font-medium">{t.prompt}</p>}
      {t.id === running && shownLines.length > 0 && (
        <div className="mt-2 space-y-1" aria-live="polite">
          {shownLines.map((l) => (
            <Line key={`${l.turn}:${l.seq}`} line={l} />
          ))}
        </div>
      )}
      {t.answer && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{t.answer}</p>}
      {t.note && <p className="mt-1 text-xs text-fg-muted">{t.note}</p>}
    </li>
  );
}

export function SharedAgentLive({ workspace, tenant, initial, editor, admin }: { workspace: string; tenant: string; initial: SharedAgentView; editor: boolean; admin: boolean }) {
  const [takeBackError, setTakeBackError] = useState<string | null>(null);
  const [view, setView] = useState<SharedAgentView>(initial);
  const [lines, setLines] = useState<LiveLine[]>([]);
  const base = `/v1/projects/${encodeURIComponent(workspace)}/shared-agent`;

  useEffect(() => {
    // EventSource reconnects by itself (the server's 30-minute cap, a proxy, a lid) and sends Last-Event-ID, so the
    // server resumes after the last line this page had.
    const source = new EventSource(`/v1/projects/${encodeURIComponent(workspace)}/shared-agent/stream`);
    source.addEventListener("state", (e) => {
      try {
        const next = JSON.parse((e as MessageEvent).data) as SharedAgentView;
        setView(next);
        // Lines belong to the running turn: when it is no longer running, its answer is in the history.
        setLines((held) => (next.busy ? held.filter((l) => l.turn === next.busy!.turn) : []));
      } catch {
        /* a partial frame: the next one supersedes it */
      }
    });
    source.addEventListener("live", (e) => {
      try {
        const line = JSON.parse((e as MessageEvent).data) as LiveLine;
        setLines((held) => (held.some((l) => l.turn === line.turn && l.seq === line.seq) ? held : [...held, line]));
      } catch {
        /* a partial frame */
      }
    });
    // No longer allowed to read the project: the server ends the stream; reconnecting would only be refused.
    source.addEventListener("end", () => source.close());
    return () => source.close();
  }, [workspace]);

  // "Since you last looked" (FOL-688): this page is a look, now and while it stays open and shown (at most one a
  // minute), so koder and the overview count only what came after. Looking is not joining: sending a turn is.
  useEffect(() => {
    let last = 0;
    const send = (keepalive: boolean) => {
      last = Date.now();
      void fetch(`${base}/seen`, { method: "POST", keepalive, headers: { "content-type": "application/json", "x-foldrun-organization": tenant }, body: "{}" }).catch(() => {});
    };
    const look = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 60_000) return;
      send(false);
    };
    // Leaving the page (closed, hidden, gone elsewhere) is a last look, so its final minute is not "new" next time (review).
    const away = () => {
      if (Date.now() - last > 5_000) send(true);
    };
    look();
    const tick = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("pagehide", away);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("pagehide", away);
      away();
    };
  }, [base, tenant]);

  const running = view.busy?.turn ?? null;
  const shownLines = useMemo(() => lines.filter((l) => l.turn === running), [lines, running]);
  const waitingIds = new Set(view.waiting.map((w) => w.turn));
  // The history without the waiting turns, which are listed after the running one.
  const turns = view.turns.filter((t) => !waitingIds.has(t.id) && t.status !== "waiting");
  // Joins (FOL-688) among the turns, in time order; only those since the oldest turn shown, so a long-shared project
  // does not open on a list of names.
  const since = turns[0]?.at ?? "";
  const joins = (view.members ?? []).filter((m) => m.at >= since);
  const entries: ({ join: SharedAgentView["members"][number] } | { turn: (typeof turns)[number] })[] = [
    ...turns.map((t) => ({ turn: t })),
    ...joins.map((m) => ({ join: m })),
  ].sort((a, b) => ("turn" in a ? a.turn.at : a.join.at).localeCompare("turn" in b ? b.turn.at : b.join.at));

  const takeBack = async (turn: string) => {
    const failed = await sendWrite(`${base}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ turn }),
    });
    setTakeBackError(failed && $t("components.shared-agent-live.couldNotTakeBack", { reason: failed }));
  };

  return (
    <div>
      {takeBackError && <Toast ms={8000} onDone={() => setTakeBackError(null)}>{takeBackError}</Toast>}
      {view.busy && (
        <p className="mb-3 text-sm">
          {$rich("components.shared-agent-live.busy", { who: $el(<WithEmails text={view.busy.by} />) })} <LocalTime iso={view.busy.since} options={WHEN} />
        </p>
      )}
      {view.snapshot && <p className="mb-3 text-xs text-fg-muted">{$t("components.shared-agent-live.codeAt", { revision: String(view.revision) })}</p>}
      {turns.length === 0 && view.waiting.length === 0 && joins.length === 0 ? (
        <p className="text-sm text-fg-muted">{$t("components.shared-agent-live.empty")}</p>
      ) : (
        <ol className="space-y-4">
          {entries.map((e) =>
            "join" in e ? (
              <li key={`join:${e.join.at}:${e.join.by}`} className="ps-3 text-xs text-fg-muted">
                {$rich("components.shared-agent-live.joined", { who: $el(<Who by={e.join.by} mine={e.join.mine} />) })} <LocalTime iso={e.join.at} options={WHEN} />
              </li>
            ) : (
              <TurnItem key={e.turn.id} t={e.turn} running={running} shownLines={shownLines} />
            ),
          )}
          {view.waiting.map((w) => (
            <li key={w.turn} className="border-s-2 border-dashed border-border ps-3 opacity-80">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
                <Who by={w.by} mine={w.mine} />
                <LocalTime iso={w.at} options={WHEN} />
                <span>{view.busy ? $rich("components.shared-agent-live.waitsFor", { who: $el(<WithEmails text={view.busy.by} />) }) : $t("components.shared-agent-live.waiting")}</span>
                {(w.mine || admin) && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void takeBack(w.turn)}>
                    {$t("components.shared-agent-live.takeBack")}
                  </Button>
                )}
              </div>
              {w.prompt && <p className="mt-1 whitespace-pre-wrap break-words text-sm font-medium">{w.prompt}</p>}
            </li>
          ))}
        </ol>
      )}
      <SharedAgentComposer
        workspace={workspace}
        tenant={tenant}
        editor={editor}
        canStop={Boolean(view.busy && (view.busy.mine || admin))}
        busyBy={view.busy?.by ?? null}
        download={view.snapshot ? `${base}/revision` : null}
      />
    </div>
  );
}
