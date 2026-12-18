"use client";

// Versions: every saved version of one file, in a side sheet — the same on
// every page that edits one (owner, 13 Dec 2026: "why do some components not
// have history? those that have it, some open in a side bar, some open under
// it, not consistent"). An agent, a flow, a skill, a tool, a hook, a document,
// an eval, a project's AGENTS.md, and the team library's files alike: one
// item, "Versions", in the page's ••• menu, opens this.
//
// It lists the versions (who, when, why), shows how the picked one differs
// from the file as it is now, and restores it by writing that version's text
// back through the same save every edit uses — so a restore is itself a
// version, attributed and undoable.
//
// The restore carries the sha256 read when the sheet opened (`ifMatch`, on a
// project file and a library file alike): if the file changed since, the
// server refuses (409) and nothing is written.

import { teamShelfPath } from "@/components/team-shelf-path";
import { $t } from "@/i18n";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { History, MoreHorizontal } from "lucide-react";
import { LocalTime } from "@/components/local-time";
import { cn } from "@foldrun/ui/react/cn";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@foldrun/ui/react/menu";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { Tag } from "@foldrun/ui/react/page";
import { Sheet, SheetContent, SheetTitle } from "@foldrun/ui/react/dialog";
import { useCan, needs } from "@/components/role";
import { DiffView } from "@/components/flow-history";
import { foldDiff, lineDiff, restoreMessage } from "@/components/flow-history-model";

/** Where a file lives: a project's files, or a shelf of the team library. */
export type VersionsSource = { workspace: string } | { libraryKind: string };

export interface VersionsTarget {
  tenant: string;
  source: VersionsSource;
  /** The file: a project path (agents/x/agent.md), or a path on the library shelf (x/tool.md). */
  path: string;
}

interface Summary {
  id: string;
  at: string;
  by: string;
  message: string;
  commit: string | null;
}

interface Detail extends Summary {
  /** The id this detail was fetched for, so a slow answer for another row is never shown. */
  requested?: string | null;
  files: { path: string; before: string | null; after: string | null }[];
}

/** What the history keeps in place of a file too large to hold inline
 *  (core history.ts): a note, not the text, so it is never restored. */
export const CLIPPED = /^\[\d+ bytes — too large to keep inline\]$/;

/** Sent on window when a version is restored, so an editor open on that
 *  file takes the restored text: `detail.key` is versionKey(). */
export const VERSION_RESTORED = "foldrun:version-restored";

/** One file, wherever it lives, as one string. */
export function versionKey(tenant: string, source: VersionsSource | null, path: string): string | null {
  if (!source) return null;
  return `${tenant}|${"workspace" in source ? `w:${source.workspace}` : `l:${source.libraryKind}`}|${path}`;
}

/** The routes for one file: read it, list and read its versions, save it. */
export function versionsUrls(t: VersionsTarget) {
  const q = encodeURIComponent(t.path);
  if ("workspace" in t.source) {
    const ws = encodeURIComponent(t.source.workspace);
    return { read: `/v1/projects/${ws}/source?path=${q}`, list: `/v1/projects/${ws}/history?path=${q}&limit=200`, one: (id: string) => `/v1/projects/${ws}/history?id=${encodeURIComponent(id)}&path=${q}`, save: `/v1/projects/${ws}/source` };
  }
  const kind = encodeURIComponent(t.source.libraryKind);
  return { read: `${teamShelfPath(kind)}?path=${q}`, list: `${teamShelfPath(kind)}/history?path=${q}&limit=200`, one: (id: string) => `${teamShelfPath(kind)}/history?id=${encodeURIComponent(id)}&path=${q}`, save: teamShelfPath(kind) };
}

/** The ••• menu's way in, the same on every page. */
export function VersionsMenuItem({ onOpen }: { onOpen: () => void }) {
  return (
    <MenuItem onSelect={onOpen}>
      <History />
      {$t("components.versions.versions")}
    </MenuItem>
  );
}

export function VersionsSheet({ tenant, source, path, onClose }: VersionsTarget & { onClose: () => void }) {
  const router = useRouter();
  // Keyed by value: a parent that rebuilds `source` on a render must not refetch.
  const where = "workspace" in source ? `w:${source.workspace}` : `l:${source.libraryKind}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const urls = useMemo(() => versionsUrls({ tenant, source, path }), [tenant, where, path]);
  const headers = useMemo(() => ({ "x-foldrun-organization": tenant }), [tenant]);
  const library = "libraryKind" in source;
  const mayWrite = useCan(library ? "instructions:write" : "project:write");
  const [ask, dialog] = useConfirm();

  // What the file says now, and the sha the restore holds the server to.
  const [current, setCurrent] = useState<{ content: string; sha256?: string } | null>(null);
  const [missing, setMissing] = useState(false);
  const [revisions, setRevisions] = useState<Summary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);

  // One load per open and per restore: the file and its versions together,
  // so the text compared and the list describe the same moment.
  useEffect(() => {
    let live = true;
    Promise.all([
      fetch(urls.read, { headers }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) })),
      // Written out (not urls.list) so the API-surface check sees the library route is reached.
      fetch("libraryKind" in source ? `${teamShelfPath(encodeURIComponent(source.libraryKind))}/history?path=${encodeURIComponent(path)}&limit=200` : urls.list, { headers }).then((r) => r.json()),
    ])
      .then(([src, hist]) => {
        if (!live) return;
        // A file that is gone now still has versions to bring back.
        if (typeof src.body.content === "string") setCurrent({ content: src.body.content, sha256: src.body.sha256 });
        else if (src.status === 404 || src.status === 400) setMissing(true);
        else throw new Error(src.body.error ?? $t("components.versions.couldNotReadTheFile"));
        if (!Array.isArray(hist.revisions)) throw new Error(hist.error?.message ?? hist.error ?? $t("components.versions.couldNotLoadVersions"));
        const list = hist.revisions as Summary[];
        setRevisions(list);
        setSelected((s) => s ?? list[0]?.id ?? null);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : $t("components.versions.couldNotLoadVersions")));
    return () => {
      live = false;
    };
    // `urls` already follows `source` and `path`, by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urls, headers, generation]);

  useEffect(() => {
    if (!selected) return;
    let live = true;
    fetch(urls.one(selected), { headers })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        // A refusal (a version gone, a shelf it is not on) is said, never shown as "Loading…".
        if (!r.ok || !d || !Array.isArray(d.files)) throw new Error();
        return d as Detail;
      })
      .then((d) => live && setDetail({ ...d, requested: selected }))
      .catch(() => live && setError($t("components.versions.couldNotLoadThatVersion")));
    return () => {
      live = false;
    };
  }, [selected, urls, headers]);

  // A detail for another version is still on its way out: show none.
  const revFile = (detail?.requested === selected ? detail?.files?.[0] : null) ?? null;
  const after = revFile?.after ?? null;
  // Too large to keep inline: the history has a note, not the text — shown, never restored.
  const clipped = after !== null && CLIPPED.test(after);
  const now = current?.content ?? "";
  const isCurrent = after !== null && current !== null && after === current.content;
  // − this version · + the file now.
  const rows = useMemo(() => (revFile ? foldDiff(lineDiff(revFile.after ?? "", now)) : []), [revFile, now]);

  const restore = useCallback(async () => {
    if (!detail || after === null || clipped) return;
    const label = detail.commit ? detail.commit.slice(0, 7) : detail.id;
    const ok = await ask({
      title: $t("components.versions.restoreTo", { file: path, label: String(label) }),
      body: $t("components.versions.fileIsRewrittenWithThatVersion", { file: path, detail: restoreMessage(detail) }),
      confirmLabel: $t("components.versions.restoreThisVersion"),
      destructive: false,
    });
    if (!ok) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const changed = () => setError($t("components.versions.fileChangedAfterThisOpened", { file: path }));
      const res = await fetch(urls.save, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        // A restore is an exact version someone picked: saved unchecked, and
        // it says so when today's checks would refuse it (FOL-57).
        body: JSON.stringify({ path, content: after, message: restoreMessage(detail), ifMatch: current ? current.sha256 : null }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string | { message?: string }; issues?: { level: string; message: string }[] };
      if (res.status === 409) return changed();
      if (!res.ok) {
        setError((typeof body.error === "string" ? body.error : body.error?.message) ?? $t("components.versions.restoreRefused", { status: String(res.status) }));
        return;
      }
      const broken = (body.issues ?? []).filter((i) => i.level === "error");
      setNotice(
        $t("components.versions.restoredNowReadsAs", { label: String(label) }) +
          (broken.length ? $t("components.versions.itDoesNotPassTodayS", { message: String(broken[0].message), v1: broken.length > 1 ? $t("components.versions.andMore", { v0: String(broken.length - 1) }) : "" }) : ""),
      );
      setSelected(null);
      setMissing(false);
      setGeneration((g) => g + 1);
      window.dispatchEvent(new CustomEvent(VERSION_RESTORED, { detail: { key: versionKey(tenant, source, path) } }));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : $t("components.versions.restoreFailed"));
    } finally {
      setBusy(false);
    }
  }, [detail, after, clipped, current, ask, path, urls, headers, router, tenant, source]);

  return (
    <>
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="end" hideClose aria-label={$t("components.versions.versionsOf", { file: path })} aria-describedby={undefined} className="w-full max-w-3xl">
          <SheetTitle className="sr-only">{$t("components.versions.versionsOf", { file: path })}</SheetTitle>
          <header className="flex items-center gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-fg">{$t("components.versions.versions")}</h2>
              <p className="truncate font-mono text-[11px] text-fg-muted">{library ? `${source.libraryKind}/${path}` : path}</p>
            </div>
            <button type="button" onClick={onClose} className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "ms-auto")} aria-label={$t("components.versions.closeVersions")}>
              {$t("components.versions.close")}
            </button>
          </header>

          {error && (
            <p role="alert" className="border-b border-danger-line bg-danger-soft px-4 py-2 text-xs text-danger">
              {error}
            </p>
          )}
          {notice && <p role="status" className="border-b border-success-line bg-success-soft px-4 py-2 text-xs text-success">{notice}</p>}

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <ul aria-label={$t("components.versions.versions")} className="max-h-48 shrink-0 divide-y divide-line-faint overflow-y-auto border-b border-line-faint md:max-h-none md:w-64 md:border-b-0 md:border-e">
              {revisions === null && !error && <li className="px-3 py-2 text-xs text-fg-subtle">{$t("components.versions.loading")}</li>}
              {revisions?.length === 0 && <li className="px-3 py-2 text-xs text-fg-subtle">{$t("components.versions.noVersionsYet")}</li>}
              {revisions?.map((r, i) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(r.id);
                      setNotice(null);
                    }}
                    aria-current={selected === r.id}
                    className={`block w-full px-3 py-2 text-start text-xs hover:bg-sunken ${selected === r.id ? "bg-muted" : ""}`}
                  >
                    <span className="block truncate font-medium text-fg">{r.message || $t("components.versions.noMessage")}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-fg-muted">
                      <span className="truncate">{r.by}</span>
                      <span>·</span>
                      <LocalTime iso={r.at} options={{ dateStyle: "medium", timeStyle: "short" }} />
                      {i === 0 && <Tag className="ms-auto h-5 px-1.5 text-[11px]">{$t("components.versions.latest")}</Tag>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <section className="flex min-h-0 min-w-0 flex-1 flex-col">
              {selected && (
                <div className="flex flex-wrap items-center gap-2 border-b border-line-faint px-3 py-2">
                  <span className="text-[11px] text-fg-muted">{missing ? $t("components.versions.theFileIsGoneNow") : $t("components.versions.thisVersionTheFileNow")}</span>
                  <span className="ms-auto" />
                  {after === null && revFile ? (
                    <span className="text-[11px] text-fg-muted">{$t("components.versions.thisVersionDeletedTheFile")}</span>
                  ) : isCurrent ? (
                    <span className="text-[11px] text-fg-muted">{$t("components.versions.thisIsWhatTheFileSays")}</span>
                  ) : clipped ? (
                    <span className="text-[11px] text-fg-muted">{$t("components.versions.tooLargeToRestore")}</span>
                  ) : (
                    <Tooltip label={mayWrite ? undefined : needs(library ? "instructions:write" : "project:write")}>
                      <span className="inline-flex">
                        <button
                          type="button"
                          onClick={() => void restore()}
                          disabled={!mayWrite || busy || !revFile || (!current && !missing)}
                          className={buttonVariants({ variant: "secondary", size: "xs" })}
                        >
                          {busy ? $t("components.versions.restoring") : $t("components.versions.restoreThisVersion")}
                        </button>
                      </span>
                    </Tooltip>
                  )}
                </div>
              )}
              <div className="min-h-0 flex-1 overflow-auto">
                {selected && !revFile && !error && <p className="px-3 py-3 text-xs text-fg-subtle">{$t("components.versions.loading")}</p>}
                {revFile && <DiffView rows={rows} empty={$t("components.versions.identicalToTheFileAsIt")} />}
              </div>
            </section>
          </div>
        </SheetContent>
      </Sheet>
      {dialog}
    </>
  );
}

/** The sheet for one file, opened from a menu: `open()` it, render `sheet`. */
export function useVersions(target: VersionsTarget | null): { open: () => void; sheet: ReactNode } {
  const [shown, setShown] = useState(false);
  return {
    open: () => setShown(true),
    sheet: shown && target ? <VersionsSheet {...target} onClose={() => setShown(false)} /> : null,
  };
}

/** The ••• beside a page's own actions, for a page whose header has no menu
 *  of its own yet: Versions, and whatever else the page puts in it. */
export function MoreMenu({ target, label, children }: { target: VersionsTarget; label: string; children?: ReactNode }) {
  const versions = useVersions(target);
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="secondary" size="icon-sm" aria-label={label}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          <VersionsMenuItem onOpen={versions.open} />
          {children}
        </MenuContent>
      </Menu>
      {versions.sheet}
    </>
  );
}
