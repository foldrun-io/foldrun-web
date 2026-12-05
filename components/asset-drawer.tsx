"use client";

// The page of one tool, hook, skill, memory or knowledge file.
//
// A list row used to expand into the raw file — frontmatter and all — with a
// Save button under it: a developer's editor jammed into a list. Then it was a
// drawer beside the list. Now, as a flow and an agent do, each one has its own
// page in place of the list (owner, 5 Dec 2026: "list page each has its
// internal page"), with a reading view and an editor:
//
//   Overview  what it is, its settings as a form built from the frontmatter
//             schema (or, for prose, a reading view with an Edit toggle)
//   Test      tools and hooks: the real call, as before
//   Source    the whole file (and a folder's other files) for power users
//   Used by   who uses it, where it is overridden
//
//   History   every saved version, and "use this version"
//
// The URL carries it (`?open=<path>&tab=<tab>`), so a page can be linked,
// and Back returns to the list. Opening is a history push the router hears
// without a server round trip, so the page is instant.

import { $rich, $t, localized } from "@/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  Bookmark,
  Brain,
  Check,
  FileCode,
  FileText,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Webhook,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { IconBox, Tag, Callout } from "@foldrun/ui/react/page";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { Menu, MenuContent, MenuTrigger } from "@foldrun/ui/react/menu";
import { cn } from "@foldrun/ui/react/cn";
import { PageTabs } from "@foldrun/ui/react/page-tabs";
import { useCan, needs } from "@/components/role";
import { InlineEditor } from "@/components/inline-editor";
import { ToolTest } from "@/components/tool-test";
import { HookTest } from "@/components/hook-test";
import { Markdown } from "@/components/markdown";
import { HistoryPanel } from "@/components/history-panel";
import { useAssetActions, AssetMenuItems } from "@/app/dashboard/[workspace]/assets/asset-row";
import {
  KIND_LABEL,
  TRANSPORT_LABEL,
  asList,
  asMap,
  asText,
  fieldsFor,
  otherKeys,
  readFront,
  setBody,
  setField,
  splitDoc,
  toYaml,
  type AssetItem,
  type UiField,
  assetOpenId,
  editableInPlace,
} from "@/components/asset-fields";
import { dump } from "js-yaml";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { Combobox } from "@foldrun/ui/react/combobox";

const KIND_ICON: Record<string, LucideIcon> = { tools: Wrench, hooks: Webhook, skills: Sparkles, memory: Brain, knowledge: BookOpen, scripts: FileCode, state: Bookmark };

type TabId = "overview" | "test" | "source" | "usage" | "history";
const TAB_LABEL: Record<TabId, string> = localized(() => ({ overview: $t("components.asset-drawer.overview"), test: $t("components.asset-drawer.test"), source: $t("components.asset-drawer.source"), usage: $t("components.asset-drawer.usedBy"), history: $t("components.asset-drawer.history") }));

/** Whether the project's history records this file: a project file the source API writes (not hooks/, not the shared library). */
const hasHistory = (item: AssetItem, workspace: string) => Boolean(workspace) && !item.account && item.kind !== "hooks";

function tabsOf(item: AssetItem, workspace: string): TabId[] {
  const history: TabId[] = hasHistory(item, workspace) ? ["history"] : [];
  // A script's Source editor keeps its own history.
  if (item.kind === "scripts") return ["source", "usage"];
  // A state file has no frontmatter to make a form of: its page reads it (a table, a tree) and edits the text.
  if (item.kind === "state") return ["overview", ...history];
  if (item.kind === "tools" || item.kind === "hooks") return ["overview", "test", "source", "usage", ...history];
  return ["overview", "source", "usage", ...history];
}

/** Whether Test can run from here, or only explain where to test it. */
function testable(item: AssetItem, workspace: string): boolean {
  if (!workspace) return false;
  if (item.kind === "tools") return !item.overridden;
  const h = item.hook;
  return item.kind === "hooks" && Boolean(h && !h.error && !h.shadowed && h.on && h.sample);
}

/** Opens in a reading view with an Edit toggle, rather than as a settings form. */
const isProse = (item: AssetItem) => item.kind === "skills" || item.kind === "memory" || item.kind === "knowledge" || item.kind === "state";

/** What closing asks first, set by the open drawer. */
type Guard = { mayClose: () => Promise<boolean>; asking: () => boolean; dirty: () => boolean };

/**
 * Wraps a list page (its header and rows) and owns the item page. Any link
 * inside whose URL names `open=` (the rows, the row menus) shows that item's
 * page in place of the list instead of navigating; a modified click still
 * opens a new tab on the item's page.
 */
export function AssetBrowser({
  items,
  workspace,
  tenant,
  backLabel,
  children,
}: {
  items: AssetItem[];
  /** Empty for the account library. */
  workspace: string;
  tenant: string;
  /** The way back to the list, e.g. "All skills". */
  backLabel: string;
  children: ReactNode;
}) {
  const params = useSearchParams();
  const openPath = params.get("open");
  const item = openPath ? (items.find((i) => assetOpenId(i) === openPath) ?? null) : null;
  const tabs = item ? tabsOf(item, workspace) : [];
  const asked = params.get("tab") as TabId | null;
  const tab: TabId = asked && tabs.includes(asked) ? asked : (tabs[0] ?? "overview");
  // Whether this drawer was opened by a click here: then closing is Back, so
  // the history holds no drawer-less copy of the page. Opened from a link or
  // a reload, closing replaces the entry instead.
  const pushed = useRef(false);
  const guard = useRef<Guard | null>(null);

  const urlWith = (next: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) u.delete(k);
      else u.set(k, v);
    }
    const s = u.toString();
    return `${window.location.pathname}${s ? `?${s}` : ""}`;
  };
  const open = (path: string) => {
    window.history.pushState(null, "", urlWith({ open: path, tab: null }));
    pushed.current = true;
  };
  const close = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", urlWith({ open: null, tab: null }));
    }
  };
  const setTab = (t: TabId) => window.history.replaceState(null, "", urlWith({ tab: t === tabs[0] ? null : t }));

  // Browser Back closes the drawer by taking `open` out of the URL. With
  // unsaved edits that would drop them silently, so put the drawer's URL back
  // and ask first; only a "Discard" goes back for real.
  const lastUrl = useRef<string | null>(null);
  const skipPop = useRef(false);
  useEffect(() => {
    lastUrl.current = openPath ? `${window.location.pathname}${window.location.search}` : null;
  }, [openPath, asked]);
  useEffect(() => {
    const onPop = async () => {
      if (skipPop.current) {
        skipPop.current = false;
        return;
      }
      const was = lastUrl.current;
      if (!was) return;
      const wasOpen = new URLSearchParams(was.split("?")[1] ?? "").get("open");
      if (new URLSearchParams(window.location.search).get("open") === wasOpen) return;
      if (!guard.current?.dirty()) return;
      window.history.pushState(null, "", was);
      pushed.current = true;
      if (await guard.current.mayClose()) {
        skipPop.current = true;
        pushed.current = false;
        window.history.back();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const requestClose = async () => {
    if (guard.current && !(await guard.current.mayClose())) return;
    close();
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    const url = new URL(a.href, window.location.href);
    const path = url.searchParams.get("open");
    if (!path || url.pathname !== window.location.pathname) return;
    e.preventDefault();
    // Opening another item replaces this page: unsaved edits are asked about first.
    void (async () => {
      if (guard.current && !(await guard.current.mayClose())) return;
      open(path);
    })();
  };

  // The page sits in the dashboard, not over it: the sidebar and the top bar stay
  // clickable. A link away from unsaved edits asks first, as Back does.
  const router = useRouter();
  const isOpen = Boolean(item);
  useEffect(() => {
    if (!isOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || !guard.current?.dirty()) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      // Another item on this page: the list's own handler asks.
      if (url.pathname === window.location.pathname && url.searchParams.get("open")) return;
      e.preventDefault();
      e.stopPropagation();
      void guard.current.mayClose().then((ok) => ok && router.push(`${url.pathname}${url.search}${url.hash}`));
    };
    document.addEventListener("click", onDocClick, true);
    return () => document.removeEventListener("click", onDocClick, true);
  }, [isOpen, router]);

  return (
    <div onClickCapture={onClickCapture}>
      {item ? (
        <div className="flex min-h-[calc(100dvh-12rem)] flex-col rounded-xl border border-line bg-surface">
          <AssetDetail
            key={item.path}
            item={item}
            workspace={workspace}
            tenant={tenant}
            tab={tab}
            tabs={tabs}
            setTab={setTab}
            guardRef={guard}
            onGone={close}
            back={{ label: backLabel, go: () => void requestClose() }}
          />
        </div>
      ) : (
        children
      )}
    </div>
  );
}

function AssetDetail({
  item,
  workspace,
  tenant,
  tab,
  tabs,
  setTab,
  guardRef,
  onGone,
  back,
}: {
  item: AssetItem;
  workspace: string;
  tenant: string;
  tab: TabId;
  tabs: TabId[];
  setTab: (t: TabId) => void;
  guardRef: React.RefObject<Guard | null>;
  onGone: () => void;
  back: { label: string; go: () => void };
}) {
  const router = useRouter();
  const mayWrite = useCan("workspace:write");
  const actions = useAssetActions(item, { workspace, tenant });
  const asking = useRef(false);
  const ask = async (o: Parameters<typeof actions.confirm>[0]) => {
    asking.current = true;
    try {
      return await actions.confirm(o);
    } finally {
      asking.current = false;
    }
  };

  // One place decides which store a file lives in.
  const readUrl = item.account
    ? `/v1/library/${item.kind}?path=${encodeURIComponent(item.path)}`
    : `/v1/workspaces/${workspace}/source?path=${encodeURIComponent(item.path)}`;
  const writeUrl = item.account ? `/v1/library/${item.kind}` : `/v1/workspaces/${workspace}/source`;

  // The definition file, as the Overview form and the reading view edit it.
  const [content, setContent] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped when Source saved, so Overview reads the file again.
  const [overviewVersion, setOverviewVersion] = useState(0);
  // Bumped when Overview saved or discarded, so a mounted Source editor
  // drops its cached copy and reads the file again.
  const [sourceVersion, setSourceVersion] = useState(0);
  // Bumped whenever `content` is replaced wholesale, so list and map
  // editors re-read their rows.
  const [formVersion, setFormVersion] = useState(0);
  const [sourceDirty, setSourceDirty] = useState(false);
  const [visitedSource, setVisitedSource] = useState(tab === "source");
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<{ kind: "saving" | "saved" } | { kind: "error"; text: string; refused: boolean } | null>(null);

  // Once opened, Source stays mounted (hidden) so its unsaved text survives
  // a look at another tab.
  if (tab === "source" && !visitedSource) setVisitedSource(true);

  useEffect(() => {
    if (item.kind === "scripts") return;
    let live = true;
    fetch(readUrl, { headers: { "x-foldrun-tenant": tenant } })
      .then(async (r) => {
        if (r.ok) return r.json();
        const d = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? $t("components.asset-drawer.couldNotLoadThisFile", { status: String(r.status) }));
      })
      .then((d: { content?: string }) => {
        if (!live) return;
        setContent(d.content ?? "");
        setSaved(d.content ?? "");
        setFormVersion((v) => v + 1);
        setLoadError(null);
      })
      .catch((err: Error) => live && setLoadError(err.message));
    return () => {
      live = false;
    };
  }, [readUrl, tenant, item.kind, overviewVersion]);

  const dirty = content !== null && content !== saved;
  const edit = (next: string) => {
    setContent(next);
    if (state?.kind !== "saving") setState(null);
  };

  const save = async (anyway = false) => {
    if (content === null) return;
    setState({ kind: "saving" });
    const res = await fetch(writeUrl, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-tenant": tenant },
      // Checked unless the person said "save anyway" (FOL-57).
      body: JSON.stringify({ path: item.path, content, ...(anyway ? {} : { check: true }) }),
    });
    if (res.ok) {
      setSaved(content);
      setState({ kind: "saved" });
      setSourceVersion((v) => v + 1);
      router.refresh();
    } else {
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: { level: string }[] };
      setState({
        kind: "error",
        text: data.error ?? $t("components.asset-drawer.saveFailed", { status: String(res.status) }),
        refused: res.status === 422 && (data.issues ?? []).some((i) => i.level === "error"),
      });
    }
  };
  const discard = () => {
    setContent(saved);
    setState(null);
    setFormVersion((v) => v + 1);
  };

  // ⌘S saves the form too, as it does in Source.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && tab === "overview" && dirty && mayWrite) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A tab closed or reloaded with edits in it asks first.
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);

  useEffect(() => {
    guardRef.current = {
      asking: () => asking.current,
      dirty: () => dirty || sourceDirty,
      mayClose: async () =>
        !(dirty || sourceDirty) ||
        (await ask({ title: $t("components.asset-drawer.discardUnsavedChanges"), body: $t("components.asset-drawer.yourEditsToHaveNotBeen", { name: String(item.name) }), confirmLabel: $t("components.asset-drawer.discard") })),
    };
    return () => {
      guardRef.current = null;
    };
  });

  const Icon = KIND_ICON[item.kind] ?? FileText;
  const scope = item.account ? $t("components.asset-drawer.shared") : item.owner ? $t("components.asset-drawer.agent", { owner: String(item.owner) }) : $t("components.asset-drawer.workspace");
  const kindLabel = item.kind === "tools" && item.transport ? `${KIND_LABEL.tools} · ${TRANSPORT_LABEL[item.transport]}` : KIND_LABEL[item.kind];
  const prose = isProse(item);
  const showFooter = tab === "overview" && item.kind !== "scripts" && !loadError && (!prose || editing || dirty);

  return (
    <div className="flex flex-1 flex-col">
      {actions.confirmDialog}
      <header className="border-b border-line px-5 pt-4 sm:px-6">
        <Button variant="ghost" size="sm" className="-ms-2 mb-3" onClick={back.go}>
          <ArrowLeft />{" "}{back.label}
        </Button>
        <div className="flex items-start gap-3">
          <IconBox>
            <Icon />
          </IconBox>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold text-fg">{item.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Tag>{kindLabel}</Tag>
              <Tag>{scope}</Tag>
              {/* A document's OKF type and state; a tool's is in its kind. */}
              {(item.kind === "memory" || item.kind === "knowledge") && item.badges}
            </div>
          </div>
        </div>
        <p className="mt-3 line-clamp-2 text-sm text-fg-muted">{item.description || $t("components.asset-drawer.noDescriptionYet")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {tabs.includes("test") && tab !== "test" && testable(item, workspace) && (
            <Button variant="secondary" size="sm" onClick={() => setTab("test")}>
              <Play />{" "}{$t("components.asset-drawer.test")}
            </Button>
          )}
          {prose && tab === "overview" && (
            <Button variant="secondary" size="sm" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
              {editing ? <BookOpen /> : <Pencil />} {editing ? $t("components.asset-drawer.read") : $t("components.asset-drawer.edit")}
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={$t("components.asset-drawer.moreFor", { name: String(item.name) })}>
                <MoreHorizontal />
              </Button>
            </MenuTrigger>
            <MenuContent align="start">
              <AssetMenuItems actions={actions} onDone={onGone} />
            </MenuContent>
          </Menu>
          {actions.status && (
            <span role="status" className={cn("text-xs font-medium", actions.status.failed ? "text-danger" : "text-fg-muted")}>
              {actions.status.text}
            </span>
          )}
        </div>
        <PageTabs className="-mx-2 mb-0 mt-3 border-b-0 px-0 sm:-mx-2 sm:px-0" tabs={tabs.map((t) => ({ key: t, label: TAB_LABEL[t] }))} value={tab} onChange={setTab} />
      </header>

      <div className="min-h-0 flex-1 px-5 py-5 sm:px-6">
        {tab === "overview" &&
          (loadError ? (
            item.kind === "hooks" ? <HookFacts item={item} why={loadError} /> : <Callout tone="warning" role="status" className="mb-4 text-[13px]">{loadError}</Callout>
          ) : content === null ? (
            <OverviewSkeleton />
          ) : (
            <>
              {sourceDirty && (
                <Callout tone="warning" role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.sourceHasUnsavedChangesSaveOr")}</Callout>
              )}
              {item.notice && <div className="mb-4">{item.notice}</div>}
              {item.kind === "state" ? (
                editing ? (
                  <Textarea
                    aria-label={item.name}
                    value={content}
                    onChange={(e) => edit(e.target.value)}
                    readOnly={!mayWrite}
                    spellCheck={false}
                    rows={Math.min(40, Math.max(12, content.split("\n").length + 2))}
                    className="w-full font-mono text-xs"
                  />
                ) : (
                  <StateView path={item.path} content={content} />
                )
              ) : prose && !editing ? (
                <ReadingView item={item} content={content} />
              ) : (
                <fieldset disabled={sourceDirty || !mayWrite} className="min-w-0 space-y-6 disabled:opacity-70">
                  <SettingsForm key={formVersion} item={item} content={content} onChange={edit} workspace={workspace} tenant={tenant} />
                  {item.kind !== "hooks" && (
                    <BodyField key={`b${formVersion}`} item={item} content={content} onChange={edit} />
                  )}
                </fieldset>
              )}
            </>
          ))}

        {tab === "test" && <TestPane item={item} workspace={workspace} tenant={tenant} stale={dirty || sourceDirty} />}

        {tab === "source" && dirty && (
          <Callout tone="warning" role="status" className="mb-4 text-[13px]" actions={
            <span className="flex gap-2">
              <Button size="xs" variant="secondary" onClick={discard}>{$t("components.asset-drawer.discard")}</Button>
              <Button size="xs" variant="primary" onClick={() => void save()} disabled={!mayWrite}>{$t("components.asset-drawer.save")}</Button>
            </span>
          }>
            {$t("components.asset-drawer.overviewHasUnsavedChangesSaveOr")}
          </Callout>
        )}
        {tab === "source" && loadError && item.kind === "hooks" && <HookFacts item={item} why={loadError} brief />}
        {visitedSource && !(loadError && item.kind === "hooks") && (
          <div hidden={tab !== "source" || dirty}>
            <SourcePane
              key={sourceVersion}
              item={item}
              workspace={workspace}
              tenant={tenant}
              onDirtyChange={setSourceDirty}
              onSaved={() => setOverviewVersion((v) => v + 1)}
            />
          </div>
        )}

        {tab === "usage" && (item.usedBy ?? <p className="text-sm text-fg-muted">{$t("components.asset-drawer.nothingRecordsWhoUsesThis")}</p>)}

        {tab === "history" && (
          <HistoryPanel
            workspace={workspace}
            tenant={tenant}
            path={item.path}
            onUse={async (text) => {
              // A past version comes back into the editor, unsaved: Save makes it current. Unsaved
              // edits (here or in Source) are asked about first, never dropped.
              if ((dirty || sourceDirty) && !(await ask({ title: $t("components.asset-drawer.discardUnsavedChanges"), body: $t("components.asset-drawer.yourEditsToHaveNotBeen", { name: String(item.name) }), confirmLabel: $t("components.asset-drawer.discard") }))) return;
              if (sourceDirty) setSourceVersion((v) => v + 1);
              edit(text);
              setFormVersion((v) => v + 1);
              setEditing(true);
              setTab("overview");
            }}
          />
        )}
      </div>

      {showFooter && (
        <footer className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line bg-sunken px-5 py-3 sm:px-6">
          <div className="min-w-0 flex-1 text-xs">
            {state?.kind === "error" ? (
              <span className="flex flex-wrap items-center gap-2 text-danger">
                <X className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{state.text}</span>
                {state.refused && mayWrite && (
                  <Tooltip label={$t("components.asset-drawer.saveWithTheErrorsTheFile")}>
                    <button
                      type="button"
                      onClick={() => void save(true)}
                      className="font-medium underline underline-offset-2 hover:opacity-80"
                    >
                      {$t("components.asset-drawer.saveAnyway")}
                    </button>
                  </Tooltip>
                )}
              </span>
            ) : state?.kind === "saved" && !dirty ? (
              <span className="flex items-center gap-1.5 text-success">
                <Check className="size-3.5" aria-hidden />{" "}{$t("components.asset-drawer.saved")}
              </span>
            ) : dirty ? (
              <span className="text-fg-muted">{$t("components.asset-drawer.unsavedChanges", { part: item.account ? $t("components.asset-drawer.sharedWithEveryWorkspace") : "" })}</span>
            ) : (
              <span className="text-fg-subtle">{mayWrite ? (item.account ? $t("components.asset-drawer.changesHereReachEveryWorkspace") : $t("components.asset-drawer.sSaves")) : needs("workspace:write")}</span>
            )}
          </div>
          {dirty && (
            <Button variant="ghost" size="sm" onClick={discard}>
              {$t("components.asset-drawer.discard")}
            </Button>
          )}
          <Tooltip label={mayWrite ? "⌘S" : needs("workspace:write")}>
            <span className="inline-flex">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void save()}
                disabled={!dirty || !mayWrite || state?.kind === "saving"}
              >
                {state?.kind === "saving" ? $t("components.asset-drawer.saving") : $t("components.asset-drawer.save")}
              </Button>
            </span>
          </Tooltip>
        </footer>
      )}
    </div>
  );
}

/** CSV/TSV rows: quoted fields may hold the separator, a doubled quote is one. */
function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** At most this many rows drawn; the rest is one line saying how many. */
const STATE_ROWS = 500;
/** A list of records wider than this reads as JSON text, not a table. */
const STATE_COLS = 40;

function StateTable({ head, rows, total = rows.length }: { head: string[]; rows: string[][]; total?: number }) {
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-start text-xs">
          <thead className="bg-sunken text-fg-muted">
            <tr>{head.map((h, i) => <th key={i} scope="col" className="whitespace-nowrap px-3 py-2 text-start font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.slice(0, STATE_ROWS).map((r, i) => (
              <tr key={i}>{head.map((_, j) => <td key={j} className="max-w-[24rem] truncate px-3 py-1.5 font-mono text-fg-secondary">{r[j] ?? ""}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-fg-muted">
        {total > STATE_ROWS ? $t("components.asset-drawer.stateRowsShown", { shown: STATE_ROWS, total }) : $t("components.asset-drawer.stateRows", { total })}
      </p>
    </div>
  );
}

/** A state file read the way its format reads: a table for CSV and for a JSON list of records, the tree for other JSON, text for the rest. */
function StateView({ path, content }: { path: string; content: string }) {
  if (!content.trim()) return <p className="text-sm text-fg-muted">{$t("components.asset-drawer.stateEmpty")}</p>;
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  if (ext === "csv" || ext === "tsv") {
    const [head = [], ...rows] = parseDelimited(content, ext === "tsv" ? "\t" : ",");
    // Too wide for a table: the text, whole, rather than a table missing columns.
    if (head.length <= STATE_COLS) return <StateTable head={head} rows={rows.slice(0, STATE_ROWS)} total={rows.length} />;
  }
  if (ext === "json" || ext === "jsonl") {
    let value: unknown;
    try {
      value = ext === "jsonl" ? content.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : JSON.parse(content);
    } catch {
      value = undefined;
    }
    if (value === undefined) return <Callout tone="warning" role="status" className="text-[13px]">{$t("components.asset-drawer.stateNotJson")}</Callout>;
    if (Array.isArray(value) && value.length > 0 && value.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
      // Columns from the rows drawn only, at most STATE_COLS of them: wide or sparse records read as the tree.
      const shown = value.slice(0, STATE_ROWS) as Record<string, unknown>[];
      const head = [...new Set(shown.flatMap((r) => Object.keys(r)))];
      if (head.length <= STATE_COLS) {
        const rows = shown.map((r) => head.map((h) => cell(r[h])));
        return <StateTable head={head} rows={rows} total={value.length} />;
      }
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value as Record<string, unknown>);
      return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border border-line bg-sunken px-4 py-3 text-sm">
          {entries.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-mono text-xs text-fg-muted">{k}</dt>
              <dd className="min-w-0">
                {v !== null && typeof v === "object" ? <pre className="overflow-x-auto font-mono text-xs text-fg">{JSON.stringify(v, null, 2)}</pre> : <span className="break-words font-mono text-xs text-fg">{cell(v)}</span>}
              </dd>
            </div>
          ))}
        </dl>
      );
    }
    return <pre className="overflow-x-auto rounded-lg border border-line bg-sunken p-4 font-mono text-xs text-fg">{JSON.stringify(value, null, 2)}</pre>;
  }
  if (ext === "md") return <article className="text-[15px] leading-relaxed text-fg-secondary"><Markdown text={content} /></article>;
  return <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-line bg-sunken p-4 font-mono text-xs text-fg">{content}</pre>;
}

function OverviewSkeleton() {
  return (
    <div className="space-y-4" aria-label={$t("components.asset-drawer.loading")}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-2">
          <div className="h-3.5 w-24 animate-pulse rounded bg-muted" />
          <div className="h-9 animate-pulse rounded-md bg-muted" />
        </div>
      ))}
    </div>
  );
}

/** A hook's settings when its file cannot be opened here — the web's
 *  source API does not read or write hooks/ (core assertEditablePath). */
function HookFacts({ item, why, brief = false }: { item: AssetItem; why: string; brief?: boolean }) {
  const h = item.hook;
  const rows: [string, ReactNode][] = [
    ["Runs on", h?.on ? <span className="font-mono">{h.on}</span> : "—"],
    ...(h?.tool ? [[$t("components.asset-drawer.onlyForTool"), <span key="t" className="font-mono">{h.tool}</span>] as [string, ReactNode]] : []),
    ["Timeout", h?.timeoutSec ? `${h.timeoutSec}s` : "default"],
    ["Files", <span key="f" className="font-mono">{(item.files ?? [item.path]).join(", ")}</span>],
  ];
  return (
    <div className="space-y-4">
      {!brief && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border border-line bg-sunken px-4 py-3 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-fg-muted">{k}</dt>
              <dd className="min-w-0 break-words text-fg">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <Callout role="status" className="mb-4 text-[13px]">
        {$rich("components.asset-drawer.aHookIsYourCodeSo", { span: (chunks) => <span className="font-mono">{chunks}</span>, why: why })}
      </Callout>
    </div>
  );
}

// ---- Overview: the form ----------------------------------------------------

function SettingsForm({
  item,
  content,
  onChange,
  workspace,
  tenant,
}: {
  item: AssetItem;
  content: string;
  onChange: (next: string) => void;
  workspace: string;
  tenant: string;
}) {
  const { data, error } = useMemo(() => readFront(content), [content]);
  const fields = useMemo(() => fieldsFor(item.kind, data), [item.kind, data]);
  const others = otherKeys(item.kind, data, fields);
  const vocab = useVocabulary(workspace, tenant, item.kind === "tools");
  // Which optional fields sit up top is decided once, from the file as it
  // was opened: typing a first character into a "More settings" field (or
  // clearing one up top) must not move the control mid-entry and drop focus.
  const [setAtOpen] = useState(() => new Set(Object.keys(readFront(content).data ?? {})));
  const [safeAtOpen] = useState(() => editableInPlace(content));

  if (error) {
    return (
      <Callout tone="warning" role="status" className="mb-4 text-[13px]">
        {$t("components.asset-drawer.theSettingsAtTheTopOf", { error: error })}
      </Callout>
    );
  }

  // Checked against the file as opened: the form's own writes are block
  // style, so an edit in progress never turns this off by itself.
  if (!safeAtOpen) {
    return (
      <div className="space-y-4">
        <Callout tone="warning" role="status" className="mb-4 text-[13px]">
          {$t("components.asset-drawer.thisFileTChangeWithoutRewriting")}
        </Callout>
        <dl className="divide-y divide-line overflow-hidden rounded-lg border border-line">
          {Object.entries(data).map(([k, v]) => (
            <div key={k} className="grid grid-cols-[10rem_1fr] gap-3 px-4 py-2.5 text-sm">
              <dt className="font-mono text-fg-muted">{k}</dt>
              <dd className="min-w-0 break-words font-mono text-fg">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  // A GraphQL tool's `operations:` is an allowlist that fails closed even
  // when empty: emptied, it stays `[]` (no tools), never removed, which would
  // offer the generic query tool. (An http tool reads `[]` as no list, so
  // its key is removed as before.)
  // A gRPC tool's `services:` and `methods:` likewise (FOL-680).
  const graphqlTool = String(data.transport ?? "").toLowerCase() === "graphql";
  const grpcTool = String(data.transport ?? "").toLowerCase() === "grpc";
  const set = (key: string, value: unknown) => onChange(setField(content, key, value, { keepEmptyList: (graphqlTool && key === "operations") || (grpcTool && (key === "services" || key === "methods")) }));
  const shown = fields.filter((f) => f.primary || setAtOpen.has(f.key));
  const more = fields.filter((f) => !shown.includes(f));

  return (
    <div className="space-y-6">
      <div className="space-y-5">
        {shown.map((f) => (
          <FieldRow key={f.key} field={f} value={data[f.key]} onChange={(v) => set(f.key, v)} vocab={vocab} />
        ))}
      </div>
      {more.length > 0 && (
        <Disclosure className="rounded-lg border border-line" summaryClassName="flex items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-fg" marker={false} summary={<>{$t("components.asset-drawer.moreSettings")}
            <span className="text-xs font-normal text-fg-muted">
              {$rich("components.asset-drawer.optionalShowHide", { length: String(more.length), span: (chunks) => <span className="group-data-[state=open]/disclosure:hidden">{chunks}</span>, span2: (chunks) => <span className="hidden group-data-[state=open]/disclosure:inline">{chunks}</span> })}
            </span></>}>
          <div className="space-y-5 border-t border-line px-4 py-4">
            {more.map((f) => (
              <FieldRow key={f.key} field={f} value={data[f.key]} onChange={(v) => set(f.key, v)} vocab={vocab} />
            ))}
          </div>
        </Disclosure>
      )}
      {others.length > 0 && (
        <p className="text-xs text-fg-muted">
          {$rich("components.asset-drawer.alsoInThisFileEditedIn", { join: others.join(", "), span: (chunks) => <span className="font-mono">{chunks}</span> })}
        </p>
      )}
    </div>
  );
}

type Vocab = { scripts: string[]; secrets: string[] };

/** Real script and secret names to offer — a path typed by hand is the
 *  commonest way to make a tool that silently never loads. */
function useVocabulary(workspace: string, tenant: string, wanted: boolean): Vocab {
  const [vocab, setVocab] = useState<Vocab>({ scripts: [], secrets: [] });
  useEffect(() => {
    if (!workspace || !wanted) return;
    fetch(`/v1/workspaces/${workspace}/vocabulary`, { headers: { "x-foldrun-tenant": tenant } })
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => v && setVocab({ scripts: v.scripts ?? [], secrets: v.secrets ?? [] }))
      .catch(() => {});
  }, [workspace, tenant, wanted]);
  return vocab;
}

const SUGGEST: Record<string, string[]> = {
  interpreters: ["python3", "node", "bash", "ruby"],
  mcp: ["npx", "uvx", "docker"],
};

function FieldRow({ field, value, onChange, vocab }: { field: UiField; value: unknown; onChange: (v: unknown) => void; vocab: Vocab }) {
  const id = `f-${field.key}`;
  const suggestions = field.suggest === "scripts" ? vocab.scripts : field.suggest === "secrets" ? vocab.secrets : field.suggest ? SUGGEST[field.suggest] : undefined;
  const control = (() => {
    switch (field.control) {
      case "select":
        return (
          <Select id={id} value={asText(value)} onChange={(e) => onChange(e.target.value || undefined)} className="w-full">
            <option value="">{$t("components.asset-drawer.notSet")}</option>
            {/* A value outside the known set still shows, so saving never drops it. */}
            {value !== undefined && !field.options?.some((o) => o.value === asText(value)) && <option value={asText(value)}>{asText(value)}</option>}
            {field.options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        );
      case "boolean":
        return (
          <Select id={id} value={value === true ? "true" : value === false ? "false" : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value === "true")} className="w-full">
            <option value="">{$t("components.asset-drawer.notSet")}</option>
            <option value="true">{$t("components.asset-drawer.yes")}</option>
            <option value="false">{$t("components.asset-drawer.no")}</option>
          </Select>
        );
      case "number":
        return <Input id={id} type="number" value={asText(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} className="max-w-40" />;
      case "textarea":
        return <Textarea id={id} rows={2} value={asText(value)} onChange={(e) => onChange(e.target.value)} className="min-h-0" />;
      case "list":
        return <ListEditor id={id} values={asList(value)} onChange={(v) => onChange(v)} placeholder={field.placeholder} suggestions={suggestions ?? []} />;
      case "map":
        return <MapEditor id={id} entries={asMap(value)} onChange={(v) => onChange(v)} />;
      case "complex":
        return (
          <pre className="max-h-48 overflow-auto rounded-md border border-line bg-sunken p-3 font-mono text-xs leading-relaxed text-fg-secondary">
            {value === undefined ? $t("components.asset-drawer.notSet") : dump(value, { lineWidth: -1 }).trimEnd()}
          </pre>
        );
      default:
        return (
          <Combobox
            options={suggestions ?? []}
            id={id}
            value={asText(value)}
            placeholder={field.placeholder}
            spellCheck={false}
            onChange={(e) => {
              const v = e.target.value;
              onChange(field.numeric && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v);
            }}
            className={cn(["base", "url", "run", "command", "openapi"].includes(field.key) && "font-mono text-[13px]")}
          />
        );
    }
  })();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-fg">
        {field.label}
        <span className="font-mono text-xs font-normal text-fg-subtle">{field.key}</span>
      </label>
      {control}
      <p className="text-xs text-fg-muted">
        {field.help.charAt(0).toUpperCase() + field.help.slice(1)}
        {field.control === "complex" && $t("components.asset-drawer.editedInSource")}
      </p>
    </div>
  );
}

/** Rows of one value each. Local rows, so an empty row being typed into is
 *  never written to the file as an empty item. */
function ListEditor({ id, values, onChange, placeholder, suggestions }: { id: string; values: string[]; onChange: (v: string[]) => void; placeholder?: string; suggestions: string[] }) {
  const [rows, setRows] = useState<string[]>(values.length ? values : []);
  const emit = (next: string[]) => {
    setRows(next);
    onChange(next.map((s) => s.trim()).filter(Boolean));
  };
  return (
    <div className="space-y-2">
      {rows.map((v, i) => (
        <div key={i} className="flex items-center gap-2">
          <Combobox
            options={suggestions}
            id={i === 0 ? id : undefined}
            value={v}
            placeholder={placeholder}
            spellCheck={false}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? e.target.value : r)))}
            className="font-mono text-[13px]"
          />
          <Button variant="ghost" size="icon-sm" aria-label={$t("components.asset-drawer.remove")} onClick={() => emit(rows.filter((_, j) => j !== i))}>
            <X />
          </Button>
        </div>
      ))}
      <Button variant="secondary" size="xs" onClick={() => setRows([...rows, ""])} id={rows.length ? undefined : id}>
        <Plus />{" "}{$t("components.asset-drawer.add")}
      </Button>
    </div>
  );
}

/** Name → value rows, for flat maps (headers, env, a script's arguments). */
function MapEditor({ id, entries, onChange }: { id: string; entries: [string, string][]; onChange: (v: Record<string, string>) => void }) {
  const [rows, setRows] = useState<[string, string][]>(entries);
  const emit = (next: [string, string][]) => {
    setRows(next);
    onChange(Object.fromEntries(next.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])));
  };
  return (
    <div className="space-y-2">
      {rows.map(([k, v], i) => (
        <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
          <Input
            id={i === 0 ? id : undefined}
            value={k}
            placeholder="name"
            aria-label={$t("components.asset-drawer.name")}
            spellCheck={false}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
            className="font-mono text-[13px]"
          />
          <Input
            value={v}
            placeholder="value"
            aria-label={$t("components.asset-drawer.valueOf2", { v0: String(k || $t("components.asset-drawer.thisRow")) })}
            spellCheck={false}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
          />
          <Button variant="ghost" size="icon-sm" aria-label={$t("components.asset-drawer.remove")} onClick={() => emit(rows.filter((_, j) => j !== i))}>
            <X />
          </Button>
        </div>
      ))}
      <Button variant="secondary" size="xs" onClick={() => setRows([...rows, ["", ""]])} id={rows.length ? undefined : id}>
        <Plus />{" "}{$t("components.asset-drawer.add")}
      </Button>
    </div>
  );
}

/** The prose under the settings: a tool's guide, a skill's or a document's text. */
function BodyField({ item, content, onChange }: { item: AssetItem; content: string; onChange: (next: string) => void }) {
  const { body } = splitDoc(content);
  // The blank line after the frontmatter is the file's, not the text's.
  const lead = body.startsWith("\n") ? "\n" : "";
  const label = item.kind === "tools" ? $t("components.asset-drawer.guide") : item.kind === "skills" ? $t("components.asset-drawer.instructions") : $t("components.asset-drawer.text");
  const help =
    item.kind === "tools"
      ? $t("components.asset-drawer.whatTheAgentReadsAboutThis")
      : item.kind === "skills"
        ? $t("components.asset-drawer.theProcedureAnAgentFollowsWhen")
        : $t("components.asset-drawer.whatAgentsReadInMarkdown");
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="f-body" className="text-sm font-medium text-fg">
        {label}
      </label>
      <Textarea
        id="f-body"
        value={body.slice(lead.length)}
        onChange={(e) => onChange(setBody(content, lead + e.target.value))}
        rows={item.kind === "tools" ? 8 : 18}
        spellCheck
        className="font-mono text-[13px] leading-relaxed"
      />
      <p className="text-xs text-fg-muted">{help}</p>
    </div>
  );
}

// ---- Overview: reading prose ----------------------------------------------

function ReadingView({ item, content }: { item: AssetItem; content: string }) {
  const { data } = readFront(content);
  const { body } = splitDoc(content);
  const facts: [string, ReactNode][] = [];
  const str = (v: unknown) => (v === undefined || v === null || v === "" ? null : typeof v === "object" ? toYaml(v) : String(v));
  if (item.kind === "skills") {
    if (str(data.when)) facts.push(["Loads on", asList(data.when).join(", ")]);
    if (str(data["allowed-tools"])) facts.push(["Allowed tools", asList(data["allowed-tools"]).join(", ")]);
  } else {
    if (str(data.type) && !item.badges) facts.push(["Type", str(data.type)]);
    facts.push(["Status", str(data.status) ?? "stable"]);
    if (asList(data.tags).length) facts.push(["Tags", <span key="t" className="flex flex-wrap gap-1">{asList(data.tags).map((t) => <Tag key={t}>{t}</Tag>)}</span>]);
    if (str(data.stale_after)) facts.push(["Stale after", str(data.stale_after)]);
  }
  return (
    <div className="space-y-5">
      {facts.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border border-line bg-sunken px-4 py-3 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-fg-muted">{k}</dt>
              <dd className="min-w-0 text-fg">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {body.trim() ? (
        <article className="text-[15px] leading-relaxed text-fg-secondary">
          <Markdown text={body} />
        </article>
      ) : (
        <p className="text-sm text-fg-muted">{$t("components.asset-drawer.nothingWrittenYetChooseEditTo")}</p>
      )}
    </div>
  );
}

// ---- Test ------------------------------------------------------------------

function TestPane({ item, workspace, tenant, stale }: { item: AssetItem; workspace: string; tenant: string; stale: boolean }) {
  if (item.kind === "tools") {
    if (!workspace) {
      // A test runs from an agent's folder in a workspace — secrets, state
      // and paths all resolve there. The library has none of that.
      return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.testItFromAWorkspaceThat")}</Callout>;
    }
    if (item.overridden) {
      return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.thisTermHasItsOwnWhich", { name: item.name })}</Callout>;
    }
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">{$t("components.asset-drawer.callsTheToolForRealA")}</p>
        <ToolTest workspace={workspace} tenant={tenant} tool={item.name} transport={item.transport ?? null} scriptArgs={item.scriptArgs ?? []} graphqlOps={item.graphqlOps} stale={stale} />
      </div>
    );
  }
  const h = item.hook;
  if (!workspace) return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.testItFromAWorkspaceThat2")}</Callout>;
  if (!h) return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.nothingToTestYet")}</Callout>;
  if (h.error) return <Callout tone="warning" role="status" className="mb-4 text-[13px]">{h.error}</Callout>;
  if (h.shadowed) return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.aWorkspaceHookWithTheSame")}</Callout>;
  if (!h.on || !h.sample) return <Callout role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.sayWhichEventItRunsOn")}</Callout>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-fg-muted">
        {$rich("components.asset-drawer.handsTheHookASampleEvent", { on: h.on, span: (chunks) => <span className="font-mono">{chunks}</span> })}
        {stale && <span className="text-warning">{" "}{$t("components.asset-drawer.saveFirstTheTestRunsWhat")}</span>}
      </p>
      <HookTest workspace={workspace} tenant={tenant} hook={item.name} sample={h.sample} initiallyOpen />
    </div>
  );
}

// ---- Source ----------------------------------------------------------------

function SourcePane({
  item,
  workspace,
  tenant,
  onDirtyChange,
  onSaved,
}: {
  item: AssetItem;
  workspace: string;
  tenant: string;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
}) {
  const router = useRouter();
  const { files, path, account, kind } = item;
  // Which file of a folder tool is being edited — the definition first,
  // because that is what the tool *is*.
  const [editing, setEditing] = useState<string | null>(null);
  // "+ Add file" inside a folder: a helper module, a requirements file.
  const [adding, setAdding] = useState(false);
  const [newFile, setNewFile] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const writeUrl = account ? `/v1/library/${kind}` : `/v1/workspaces/${workspace}/source`;

  // The folder it lives in, for adding to it: `tools/x/tool.md` → `tools/x`.
  const folder = files?.length ? path.slice(0, path.lastIndexOf("/")) : null;
  const addFile = async () => {
    const base = newFile.trim();
    if (!folder || !base) return;
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.[a-z0-9]+$/.test(base)) {
      setAddError($t("components.asset-drawer.aFileNameWithAnExtension"));
      return;
    }
    const rel = `${folder}/${base}`;
    if (files?.includes(rel)) {
      setAddError($t("components.asset-drawer.thatFileAlreadyExists"));
      return;
    }
    setAddError(null);
    const res = await fetch(writeUrl, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-tenant": tenant },
      body: JSON.stringify({ path: rel, content: "" }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setAddError(data.error ?? $t("components.asset-drawer.failed", { status: String(res.status) }));
      return;
    }
    setAdding(false);
    setNewFile("");
    setEditing(rel);
    router.refresh();
  };

  return (
    <div className="space-y-3">
      {files && files.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {files.map((f) => {
            // Relative to the folder: the frontmatter name is not the folder
            // name (page_check sits in page-check/).
            const label = folder && f.startsWith(`${folder}/`) ? f.slice(folder.length + 1) : f;
            const on = (editing ?? files[0]) === f;
            return (
              <button
                key={f}
                type="button"
                onClick={() => setEditing(f)}
                aria-pressed={on}
                className={cn(
                  "inline-flex h-7 items-center rounded-md border px-2.5 font-mono text-xs transition-colors",
                  on ? "border-line-strong bg-surface text-fg" : "border-transparent text-fg-muted hover:bg-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            );
          })}
          {folder && !adding && (
            <Tooltip label={$t("components.asset-drawer.addAnotherFileToThisFolder")}>
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-fg-muted hover:bg-muted hover:text-fg"
              >
                <Plus className="size-3.5" aria-hidden />{" "}{$t("components.asset-drawer.addFile")}
              </button>
            </Tooltip>
          )}
          {adding && (
            <form
              className="flex flex-wrap items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void addFile();
              }}
            >
              <Input
                autoFocus
                value={newFile}
                onChange={(e) => setNewFile(e.target.value)}
                placeholder="helpers.py"
                spellCheck={false}
                aria-label={$t("components.asset-drawer.newFileName")}
                className="h-7 w-36 px-2 py-0 font-mono text-xs"
              />
              <Button type="submit" variant="primary" size="xs" className="h-7 px-2.5">
                {$t("components.asset-drawer.add")}
              </Button>
              <button
                type="button"
                onClick={() => {
                  setAdding(false);
                  setAddError(null);
                }}
                className="h-7 px-1.5 text-xs text-fg-muted hover:text-fg"
              >
                {$t("components.asset-drawer.cancel")}
              </button>
              {addError && <span className="text-xs text-danger">{addError}</span>}
            </form>
          )}
        </div>
      )}
      {/* One editor mounted across a folder's files: it caches each and
          switches without a refetch. */}
      <InlineEditor
        workspace={workspace || undefined}
        tenant={tenant}
        path={files?.length ? (editing ?? files[0]) : path}
        libraryKind={account ? kind : undefined}
        onDirtyChange={onDirtyChange}
        onSaved={onSaved}
        hideSibling={Boolean(files && files.length > 1)}
        rows={22}
        bare
      />
    </div>
  );
}
