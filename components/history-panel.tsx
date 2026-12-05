"use client";

// What this file used to say.
//
// Every save records a revision (core/src/history.ts); this shows them for
// one file: who changed it, when, and the diff. "Use this version" loads an
// older text into the editor as an unsaved change — it does not write
// anything itself. Restoring goes through the same Save as every other edit,
// so it is a revision like the rest, attributed to whoever pressed the button,
// and it can itself be undone.

import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { LocalTime } from "@/components/local-time";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { usePaged } from "@foldrun/ui/react/list";
import { Pager } from "@foldrun/ui/react/pager";
import { PAGE_SIZE } from "@foldrun/ui/react/paging";
import { listText, newerOlder } from "@/components/list-text";

interface Summary {
  id: string;
  at: string;
  by: string;
  message: string;
  commit: string | null;
}

interface Detail extends Summary {
  files: {
    path: string;
    before: string | null;
    after: string | null;
    diff: { kind: "same" | "add" | "del"; text: string }[];
  }[];
}

export function HistoryPanel({
  workspace,
  tenant,
  path,
  onUse,
}: {
  workspace: string;
  tenant: string;
  path: string;
  /** Load a past version into the editor, unsaved. */
  onUse: (content: string) => void;
}) {
  const [revisions, setRevisions] = useState<Summary[] | null>(null);
  // Before the early returns: a hook has one order.
  const paged = usePaged(revisions ?? []);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const headers = { "x-foldrun-tenant": tenant };

  useEffect(() => {
    let live = true;
    fetch(`/v1/workspaces/${workspace}/history?path=${encodeURIComponent(path)}`, { headers })
      .then((r) => r.json())
      .then((d) => live && setRevisions(d.revisions ?? []))
      .catch(() => live && setError($t("components.history-panel.couldNotLoadHistory")));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, tenant, path]);

  // A revision's text, fetched when one is opened. Closing it clears it
  // (in the click, below), so a closed list holds nothing stale.
  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/v1/workspaces/${workspace}/history?id=${encodeURIComponent(open)}&path=${encodeURIComponent(path)}`, { headers })
      .then((r) => r.json())
      .then((d) => live && setDetail(d))
      .catch(() => live && setError($t("components.history-panel.couldNotLoadThatRevision")));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workspace, tenant, path]);

  if (error) return <p className="mt-2 text-xs text-danger">{error}</p>;
  if (revisions === null) return <p className="mt-2 text-xs text-fg-muted">{$t("components.history-panel.loadingHistory")}</p>;
  if (revisions.length === 0) {
    return (
      <p className="mt-2 text-xs text-fg-muted">
        {$t("components.history-panel.noHistoryYetTheFirstSave")}
      </p>
    );
  }

  const file = detail?.files[0];

  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-line bg-surface">
      <ul className="max-h-48 divide-y divide-line-faint overflow-y-auto">
        {paged.rows.map((r) => {
          const on = open === r.id;
          return (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => {
                  setOpen(on ? null : r.id);
                  if (on) setDetail(null);
                }}
                className={`flex w-full items-baseline justify-between gap-3 px-3 py-2 text-start text-xs transition-colors hover:bg-sunken ${on ? "bg-sunken" : ""}`}
              >
                <span className="min-w-0 truncate text-fg">
                  {r.message}
                  <span className="ms-2 text-fg-subtle">{r.by}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-fg-subtle">
                  {r.commit ? r.commit.slice(0, 7) : r.id.slice(0, 12)}
                  <span className="ms-2 font-sans">
                    <LocalTime iso={r.at} options={{ dateStyle: "medium", timeStyle: "short" }} />
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="px-2 pb-2">
        <Pager text={listText()} page={paged.page} pages={paged.pages} total={paged.total} pageSize={PAGE_SIZE} onPage={paged.setPage} labels={newerOlder()} />
      </div>

      {open && (
        <div className="border-t border-line-faint">
          {!file ? (
            <p className="px-3 py-2 text-xs text-fg-muted">{$t("components.history-panel.loading")}</p>
          ) : (
            <>
              <pre className="max-h-72 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
                {file.diff.map((op, i) => (
                  <div
                    key={i}
                    className={
                      op.kind === "add"
                        ? "bg-success-soft text-success"
                        : op.kind === "del"
                          ? "bg-danger-soft text-danger line-through decoration-danger/40"
                          : "text-fg-muted"
                    }
                  >
                    <span className="me-2 inline-block w-3 select-none text-fg-subtle">
                      {op.kind === "add" ? "+" : op.kind === "del" ? "−" : " "}
                    </span>
                    {op.text || " "}
                  </div>
                ))}
              </pre>
              <div className="flex flex-wrap items-center gap-2 border-t border-line-faint bg-sunken px-3 py-2">
                {file.after !== null ? (
                  <Button size="xs" onClick={() => onUse(file.after!)}>
                    {$t("components.history-panel.useThisVersion")}
                  </Button>
                ) : (
                  <span className="text-xs text-fg-muted">{$t("components.history-panel.thisRevisionDeletedTheFile")}</span>
                )}
                {file.before !== null && file.after !== null && (
                  <Tooltip label={$t("components.history-panel.whatTheFileSaidBeforeThis")}>
                    <Button size="xs" variant="ghost" onClick={() => onUse(file.before!)}>
                      {$t("components.history-panel.useTheVersionBeforeIt")}
                    </Button>
                  </Tooltip>
                )}
                <span className="ms-auto text-xs text-fg-muted">
                  {$t("components.history-panel.loadsIntoTheEditorNothingChanges")}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
