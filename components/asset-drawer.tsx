"use client";

// The page of one tool, hook, skill, memory or knowledge file.
//
// A list row used to expand into the raw file — frontmatter and all — with a
// Save button under it. Then it was a drawer, then a page with tabs
// (Overview / Test / Source / Used by). The owner opened a Python tool and
// could not find where its code goes: the folder's files and "+ Add file"
// were hidden behind Source. No tabs anywhere (owner, 13 Dec 2026), so the
// page is one page, top to bottom:
//
//   header    the name, what it is ("Your code · Python", worked out from
//             the file, never asked), where it lives, what it overrides
//   folder    a folder tool, hook or skill: its files on the left (the
//             definition first, "+ Add file"), a click opens one in the
//             editor right there; on the right, stacked: Settings, Test it,
//             Used by. Narrow screens stack the two columns.
//   one file  knowledge, memory, state, a flat tool: the reading view or the
//             settings form, an "Edit source" button for the raw text, then
//             the same stacked sections.
//
// The URL carries it (`?open=<path>`), so a page can be linked, and Back
// returns to the list. Old links keep working: `tab=source` opens the
// definition in the editor, `tab=test` and `tab=usage` scroll to those
// sections. Every saved version is the editor's History.

import { SourceLinks } from "@/components/source-links";
import { PathRename } from "@/components/path-rename";
import { teamShelfPath } from "@/components/team-shelf-path";
import { $rich, $t } from "@/i18n";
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
import { IconBox, Tag, Callout, Panel } from "@foldrun/ui/react/page";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { Menu, MenuContent, MenuTrigger } from "@foldrun/ui/react/menu";
import { cn } from "@foldrun/ui/react/cn";
import { useShortcut } from "@/components/mod-key";
import { useCan, needs } from "@/components/role";
import { InlineEditor } from "@/components/inline-editor";
import { VERSION_RESTORED, VersionsMenuItem, useVersions, versionKey } from "@/components/versions";
import { ToolTest } from "@/components/tool-test";
import { HookTest } from "@/components/hook-test";
import { Markdown } from "@/components/markdown";
import { API_KIND_LABEL, labelOf } from "@/components/value-labels";
import { useAssetActions, AssetMenuItems } from "@/app/dashboard/[workspace]/assets/asset-row";
import {
  KIND_LABEL,
  asList,
  asMap,
  asText,
  fieldsFor,
  otherKeys,
  languageLabel,
  readFront,
  setField,
  splitDoc,
  toYaml,
  toolSort,
  toolTransport,
  type AssetItem,
  type UiField,
  assetOpenId,
  editableInPlace,
  kindBlurb,
} from "@/components/asset-fields";
import { dump } from "js-yaml";
import { fieldCompletions, type Vocabulary } from "@/lib/completions";
import { useVocabulary } from "@/components/smart-textarea";
import { CompletingInput } from "@foldrun/ui/react/completing-input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { Combobox } from "@foldrun/ui/react/combobox";

const KIND_ICON: Record<string, LucideIcon> = { tools: Wrench, hooks: Webhook, skills: Sparkles, memory: Brain, knowledge: BookOpen, state: Bookmark };

/** Where an old `?tab=` link lands: a file opened, or a section scrolled to. */
type Focus = "source" | "test" | "usage" | null;
const focusOf = (tab: string | null): Focus => (tab === "source" || tab === "test" || tab === "usage" ? tab : null);

/** The section ids `tab=test` and `tab=usage` scroll to. */
const SECTION_ID = { test: "asset-test", usage: "asset-used-by" } as const;

/** Tools and hooks can be called once from their page. */
const hasTest = (item: AssetItem) => item.kind === "tools" || item.kind === "hooks";

/** Whether Test can run from here, or only explain where to test it. */
function testable(item: AssetItem, workspace: string): boolean {
  if (!workspace) return false;
  if (item.kind === "tools") return !item.overridden;
  const h = item.hook;
  return item.kind === "hooks" && Boolean(h && !h.error && !h.shadowed && h.on && h.sample);
}

/** Opens in a reading view with an Edit button, rather than as a settings form. */
const isProse = (item: AssetItem) => item.kind === "skills" || item.kind === "memory" || item.kind === "knowledge" || item.kind === "state";

/** A folder entry's files, the definition first; null for a single file. */
export function folderOf(item: Pick<AssetItem, "path" | "files">): { folder: string; files: string[] } | null {
  if (!item.files?.length || !item.path.includes("/")) return null;
  const folder = item.path.slice(0, item.path.lastIndexOf("/"));
  const files = [item.path, ...item.files.filter((f) => f !== item.path)];
  return { folder, files };
}

/** The file a folder page opens first: the code a tool or hook runs (what
 *  the owner came to paste), a skill's SKILL.md, else none — a tool with
 *  only its definition shows that in Settings. */
function firstFile(item: AssetItem, files: string[], run?: string): string | null {
  if (item.kind === "skills") return item.path;
  const folder = item.path.slice(0, item.path.lastIndexOf("/"));
  if (run && files.includes(`${folder}/${run.replace(/^\.\//, "")}`)) return `${folder}/${run.replace(/^\.\//, "")}`;
  return files.find((f) => f !== item.path && /\/run\.[a-z0-9]+$/i.test(f)) ?? null;
}

/** What closing asks first, set by the open page. */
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
  const asked = params.get("tab");
  // Whether this page was opened by a click here: then closing is Back, so
  // the history holds no page-less copy of the list. Opened from a link or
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

  // Browser Back closes the page by taking `open` out of the URL. With
  // unsaved edits that would drop them silently, so put the page's URL back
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
            focus={focusOf(asked)}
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

/** What the header says the entry is: a tool's sort, worked out; a kind's name otherwise. */
function kindLabelOf(item: AssetItem, data: Record<string, unknown> | null): string {
  if (item.kind !== "tools") return KIND_LABEL[item.kind];
  const sort = toolSort(data ?? {}, item.transport, item.files);
  if (!sort) return KIND_LABEL.tools;
  if (sort.sort === "mcp") return $t("components.asset-drawer.sortMcp");
  if (sort.sort === "api") return $t("components.asset-drawer.sortApi", { protocol: labelOf(API_KIND_LABEL, sort.protocol) });
  return sort.language ? $t("components.asset-drawer.sortCode", { language: languageLabel(sort.language) }) : $t("components.asset-drawer.sortCodeAny");
}

function AssetDetail({
  item,
  workspace,
  tenant,
  focus,
  guardRef,
  onGone,
  back,
}: {
  item: AssetItem;
  workspace: string;
  tenant: string;
  focus: Focus;
  guardRef: React.RefObject<Guard | null>;
  onGone: () => void;
  back: { label: string; go: () => void };
}) {
  const router = useRouter();
  // A shared (account) item is the team's instructions: instructions:write.
  const writeAction = item.account ? "instructions:write" : "project:write";
  const mayWrite = useCan(writeAction);
  const saveKey = useShortcut("S");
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
    ? `${teamShelfPath(item.kind)}?path=${encodeURIComponent(item.path)}`
    : `/v1/projects/${workspace}/source?path=${encodeURIComponent(item.path)}`;
  const writeUrl = item.account ? teamShelfPath(item.kind) : `/v1/projects/${workspace}/source`;

  // The definition file, as the Settings form and the reading view edit it.
  const [content, setContent] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped when the editor saved the definition, so the form reads it again.
  const [overviewVersion, setOverviewVersion] = useState(0);
  // Bumped when the form saved or discarded, so a mounted editor drops its
  // cached copy and reads the file again.
  const [sourceVersion, setSourceVersion] = useState(0);
  const [reloading, setReloading] = useState(false);
  // Bumped whenever `content` is replaced wholesale, so list and map
  // editors re-read their rows.
  const [formVersion, setFormVersion] = useState(0);
  const [sourceDirty, setSourceDirty] = useState(false);
  const [state, setState] = useState<{ kind: "saving" | "saved" } | { kind: "error"; text: string; refused: boolean } | null>(null);

  const folder = folderOf(item);
  const prose = isProse(item);
  const manifestName = item.path.slice(item.path.lastIndexOf("/") + 1);
  // A folder: which file the editor shows (null: none yet). `tab=source`
  // opens the definition, as the Source tab did.
  const [selected, setSelected] = useState<string | null | undefined>(folder ? (focus === "source" ? item.path : undefined) : null);

  useEffect(() => {
    let live = true;
    fetch(readUrl, { headers: { "x-foldrun-organization": tenant } })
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
        setReloading(false);
      })
      .catch((err: Error) => {
        if (!live) return;
        setLoadError(err.message);
        setReloading(false);
      });
    return () => {
      live = false;
    };
  }, [readUrl, tenant, item.kind, overviewVersion]);

  const data = useMemo(() => (content === null ? null : readFront(content).data), [content]);
  const runFile = typeof data?.run === "string" ? data.run : undefined;

  // The first file to show is known once the definition is read (its `run:`).
  if (folder && selected === undefined && (content !== null || loadError)) setSelected(firstFile(item, folder.files, runFile));
  const current = folder ? (selected ?? null) : item.path;

  // An old `?tab=test` or `?tab=usage` link: scroll to that section, once
  // the form above it has loaded (scrolled earlier, it is pushed back down).
  const scrolled = useRef(false);
  const settled = content !== null || loadError !== null;
  useEffect(() => {
    if ((focus !== "test" && focus !== "usage") || !settled || scrolled.current) return;
    const t = setTimeout(() => {
      scrolled.current = true;
      document.getElementById(SECTION_ID[focus])?.scrollIntoView({ block: "start" });
    }, 150);
    return () => clearTimeout(t);
  }, [focus, settled]);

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
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      // Checked unless the person said "save anyway" (FOL-57).
      body: JSON.stringify({ path: item.path, content, ...(anyway ? {} : { check: true }) }),
    });
    if (res.ok) {
      setSaved(content);
      setState({ kind: "saved" });
      // Only the definition's editor reloads: a program open beside it keeps
      // its unsaved text (Codex, 13 Dec 2026).
      if (current === item.path) setSourceVersion((v) => v + 1);
      router.refresh();
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string; issues?: { level: string }[] };
      setState({
        kind: "error",
        text: d.error ?? $t("components.asset-drawer.saveFailed", { status: String(res.status) }),
        refused: res.status === 422 && (d.issues ?? []).some((i) => i.level === "error"),
      });
    }
  };
  const discard = () => {
    setContent(saved);
    setState(null);
    setFormVersion((v) => v + 1);
  };

  // ⌘S saves the form too, as it does in the editor — unless the editor has focus and its own edits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && dirty && !sourceDirty && mayWrite) {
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

  const discardQuestion = () => ({ title: $t("components.asset-drawer.discardUnsavedChanges"), body: $t("components.asset-drawer.yourEditsToHaveNotBeen", { name: String(item.name) }), confirmLabel: $t("components.asset-drawer.discard") });
  useEffect(() => {
    guardRef.current = {
      asking: () => asking.current,
      dirty: () => dirty || sourceDirty,
      mayClose: async () => !(dirty || sourceDirty) || (await ask(discardQuestion())),
    };
    return () => {
      guardRef.current = null;
    };
  });

  // Another file of the folder: the editor holds one, so its unsaved text is asked about first.
  const pick = async (f: string) => {
    if (f === current) return;
    if (sourceDirty && !(await ask(discardQuestion()))) return;
    setSourceDirty(false);
    setSelected(f);
  };

  const Icon = KIND_ICON[item.kind] ?? FileText;
  const scope = item.account
    ? $t("components.asset-drawer.teamLibrary")
    : item.owner
      ? $t("components.asset-drawer.agent", { owner: String(item.owner) })
      : $t("components.asset-drawer.thisProject");
  const kindLabel = kindLabelOf(item, data);
  // The form (tools, hooks) saves with the footer; prose saves in its editor.
  const hasForm = item.kind !== "state";
  // Only while the form has something to say: a save bar under a page that
  // also holds the editor's own Save read as a second, unexplained one.
  const showFooter = hasForm && !loadError && content !== null && (dirty || state !== null);
  const hookUnreadable = Boolean(loadError && item.kind === "hooks");
  // The definition open in the editor while the form has unsaved edits: one
  // of the two must be saved first, as the Source tab asked.
  const manifestOpen = current === item.path;

  // Versions of the file open here (in a folder, the one picked; else the entry's own).
  const versionSource = item.account ? { libraryKind: item.kind } : { workspace };
  const versions = useVersions({ tenant, source: versionSource, path: current ?? item.path });
  // The definition restored from Versions: Settings reads the restored text,
  // unless it holds unsaved edits of its own.
  const definitionKey = versionKey(tenant, versionSource, item.path);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<{ key: string }>).detail?.key !== definitionKey || dirty) return;
      setReloading(true);
      setOverviewVersion((v) => v + 1);
    };
    window.addEventListener(VERSION_RESTORED, on);
    return () => window.removeEventListener(VERSION_RESTORED, on);
  }, [definitionKey, dirty]);

  const editor = (path: string) => (
    <InlineEditor
      key={sourceVersion}
      workspace={workspace || undefined}
      tenant={tenant}
      path={path}
      libraryKind={item.account ? item.kind : undefined}
      onDirtyChange={setSourceDirty}
      // A save of the definition is read back into the form; a save of the code is not its business.
      onSaved={() => {
        if (path !== item.path) return;
        // Settings waits for the saved bytes before it may be edited again.
        setReloading(true);
        setOverviewVersion((v) => v + 1);
      }}
      hideSibling={Boolean(folder)}
      noViewSwitch={!path.endsWith(".md")}
      rows={24}
      bare
    />
  );

  const formDirtyCallout = (
    <Callout tone="warning" role="status" className="mb-3 text-[13px]" actions={
      <span className="flex gap-2">
        <Button size="xs" variant="secondary" onClick={discard}>{$t("components.asset-drawer.discard")}</Button>
        <Button size="xs" variant="primary" onClick={() => void save()} disabled={!mayWrite}>{$t("components.asset-drawer.save")}</Button>
      </span>
    }>
      {$t("components.asset-drawer.overviewHasUnsavedChangesSaveOr", { file: manifestName })}
    </Callout>
  );

  // ---- the sections ----

  const settings = hasForm && !hookUnreadable && (
    <Panel title={$t("components.asset-drawer.settings")}>
      {loadError ? (
        <Callout tone="warning" role="status" className="text-[13px]">{loadError}</Callout>
      ) : content === null ? (
        <OverviewSkeleton />
      ) : (
        <>
          {sourceDirty && manifestOpen && (
            <Callout tone="warning" role="status" className="mb-4 text-[13px]">{$t("components.asset-drawer.sourceHasUnsavedChangesSaveOr", { file: manifestName })}</Callout>
          )}
          <fieldset disabled={(sourceDirty && manifestOpen) || reloading || !mayWrite} className="min-w-0 space-y-6 disabled:opacity-70">
            <SettingsForm key={formVersion} item={item} content={content} onChange={edit} workspace={workspace} tenant={tenant} file={manifestName} />
          </fieldset>
        </>
      )}
    </Panel>
  );

  // What a document, a skill or a state file says, read as it reads.
  const reading = prose && (
    <Panel title={$t("components.asset-drawer.whatItSays")}>
      {loadError ? (
        <Callout tone="warning" role="status" className="text-[13px]">{loadError}</Callout>
      ) : content === null ? (
        <OverviewSkeleton />
      ) : item.kind === "state" ? (
        <StateView path={item.path} content={content} />
      ) : (
        <ReadingView item={item} content={content} />
      )}
    </Panel>
  );

  const test = hasTest(item) && (
    <Panel id={SECTION_ID.test} title={$t("components.asset-drawer.testIt")}>
      <TestPane item={item} workspace={workspace} tenant={tenant} stale={dirty || sourceDirty} />
    </Panel>
  );

  const linkPath = current ?? item.path;
  const links = <SourceLinks workspace={item.account ? undefined : workspace} tenant={tenant}
    path={item.account ? item.kind + "/" + linkPath : linkPath} key={`${sourceVersion}:${overviewVersion}`} />;
  const usedBy = (
    <Panel id={SECTION_ID.usage} title={$t("components.asset-drawer.usedBy")}>
      {item.usedBy ?? <p className="text-sm text-fg-muted">{$t("components.asset-drawer.nothingRecordsWhoUsesThis")}</p>}
    </Panel>
  );

  return (
    <div className="flex flex-1 flex-col">
      {actions.confirmDialog}
      <header className="border-b border-line px-5 py-4 sm:px-6">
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
              <span className="text-xs text-fg-muted">{scope}</span>
              {item.overrides && (
                <span className="text-xs text-fg-muted">
                  {"· "}
                  {item.overrides === "team"
                    ? $t("components.asset-drawer.overridesTeam", { name: String(item.name) })
                    : $t("components.asset-drawer.overridesProject", { name: String(item.name) })}
                </span>
              )}
              {/* A document's OKF type and state; a tool's is in its sort. */}
              {(item.kind === "memory" || item.kind === "knowledge") && item.badges}
            </div>
          </div>
        </div>
        <p className="mt-3 line-clamp-2 text-sm text-fg-muted">{item.description || $t("components.asset-drawer.noDescriptionYet")}</p>
        {kindBlurb(item.kind) && <p className="mt-1 text-xs text-fg-subtle">{kindBlurb(item.kind)}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
        {item.kind !== "state" && <PathRename workspace={workspace} tenant={tenant} shelf={item.account ? item.kind : undefined} path={item.path.replace(/\/(?:SKILL|tool|hook)\.md$/, "")} />}
          {hasTest(item) && testable(item, workspace) && (
            <Button variant="secondary" size="sm" onClick={() => document.getElementById(SECTION_ID.test)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              <Play />{" "}{$t("components.asset-drawer.test")}
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={$t("components.asset-drawer.moreFor", { name: String(item.name) })}>
                <MoreHorizontal />
              </Button>
            </MenuTrigger>
            <MenuContent align="start">
              <VersionsMenuItem onOpen={versions.open} />
              <AssetMenuItems actions={actions} onDone={onGone} />
            </MenuContent>
          </Menu>
          {versions.sheet}
          {actions.status && (
            <span role="status" className={cn("text-xs font-medium", actions.status.failed ? "text-danger" : "text-fg-muted")}>
              {actions.status.text}
            </span>
          )}
        </div>
      </header>

      {/* Columns by the room this page has, not the window's: with the
          assistant docked beside it a wide window leaves a narrow page, and
          a two-column grid chosen by the window clipped Settings off its
          right edge (owner, 13 Dec 2026). */}
      <div className="@container min-h-0 min-w-0 flex-1 px-5 py-5 sm:px-6">
        {item.notice && <div className="mb-5">{item.notice}</div>}
        {hookUnreadable && <div className="mb-5"><HookFacts item={item} why={loadError!} /></div>}

        {folder ? (
          // A folder: its files and the editor on the left, the rest stacked on the right.
          <div className="grid gap-6 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            {!hookUnreadable && (
              <Panel
                title={$rich("components.asset-drawer.filesIn", { folder: folder.folder, span: (chunks) => <span className="font-mono text-sm">{chunks}</span> })}
                className="min-w-0 @4xl:sticky @4xl:top-4 @4xl:self-start"
              >
                <FileList
                  item={item}
                  folder={folder}
                  current={current}
                  runFile={runFile}
                  onPick={(f) => void pick(f)}
                  workspace={workspace}
                  tenant={tenant}
                />
                {current ? (
                  <div className="mt-4 border-t border-line pt-4">
                    {manifestOpen && dirty && formDirtyCallout}
                    {/* Kept mounted under the callout, so its own unsaved text survives. */}
                    <div hidden={manifestOpen && dirty}>{editor(current)}</div>
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-fg-muted">{$t("components.asset-drawer.filesHint")}</p>
                )}
              </Panel>
            )}
            <div className="min-w-0 space-y-6">
              {settings}
              {test}
              {usedBy}
              {links}
            </div>
          </div>
        ) : (
          // One file: the same page as a folder (owner, 13 Dec 2026: "one
          // pattern for all") — the file open on the left, the rest on the right.
          <div className="grid gap-6 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            {!hookUnreadable && (
              <Panel title={<span className="font-mono text-sm">{manifestName}</span>} className="min-w-0 @4xl:sticky @4xl:top-4 @4xl:self-start">
                {dirty && hasForm && formDirtyCallout}
                <div hidden={dirty && hasForm}>{editor(item.path)}</div>
              </Panel>
            )}
            <div className="min-w-0 space-y-6">
              {item.kind === "state" && reading}
              {settings}
              {test}
              {usedBy}
              {links}
            </div>
          </div>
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
              <span className="text-fg-subtle">{mayWrite ? (item.account ? $t("components.asset-drawer.changesHereReachEveryWorkspace") : $t("components.asset-drawer.sSaves", { key: saveKey })) : needs(writeAction)}</span>
            )}
          </div>
          {dirty && (
            <Button variant="ghost" size="sm" onClick={discard}>
              {$t("components.asset-drawer.discard")}
            </Button>
          )}
          <Tooltip label={mayWrite ? saveKey : needs(writeAction)}>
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

/** A folder's files, the definition first, and "+ Add file". A click opens
 *  one in the editor under the list. */
function FileList({
  item,
  folder,
  current,
  runFile,
  onPick,
  workspace,
  tenant,
}: {
  item: AssetItem;
  folder: { folder: string; files: string[] };
  current: string | null;
  runFile?: string;
  onPick: (file: string) => void;
  workspace: string;
  tenant: string;
}) {
  const router = useRouter();
  const { account, kind } = item;
  // "+ Add file" inside a folder: the code, a helper module, a requirements file.
  const [adding, setAdding] = useState(false);
  const [newFile, setNewFile] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  // Files written here before the server's list catches up.
  const [made, setMade] = useState<string[]>([]);
  const writeUrl = account ? teamShelfPath(kind) : `/v1/projects/${workspace}/source`;
  // Adding a file is a write: to the shared library, instructions:write.
  const mayAdd = useCan(account ? "instructions:write" : "project:write");
  const files = [...folder.files, ...made.filter((f) => !folder.files.includes(f))];
  // The program `run:` names, when it is not written yet: one click makes it.
  const runRel = runFile && !/^(workspace|account|shared|library)\//.test(runFile) && !runFile.includes("..") ? runFile.replace(/^\.\//, "") : null;
  // The list holds the folder's own files: a run: in a subfolder is not judged missing.
  const missingRun = runRel && !runRel.includes("/") && !files.includes(`${folder.folder}/${runRel}`) ? runRel : null;

  const addFile = async (name: string) => {
    const base = name.trim();
    if (!base) return;
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.[a-z0-9]+$/.test(base) || base.includes("..")) {
      setAddError($t("components.asset-drawer.aFileNameWithAnExtension"));
      return;
    }
    const rel = `${folder.folder}/${base}`;
    if (files.includes(rel)) {
      setAddError($t("components.asset-drawer.thatFileAlreadyExists"));
      return;
    }
    setAddError(null);
    const res = await fetch(writeUrl, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      // Create only: a stale list must never empty a file that is there.
      body: JSON.stringify({ path: rel, content: "", ifMatch: null }),
    });
    if (res.status === 409) {
      setAddError($t("components.asset-drawer.thatFileAlreadyExists"));
      router.refresh();
      return;
    }
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setAddError(d.error ?? $t("components.asset-drawer.failed", { status: String(res.status) }));
      return;
    }
    setAdding(false);
    setNewFile("");
    setMade((m) => [...m, rel]);
    onPick(rel);
    router.refresh();
  };

  return (
    <div className="space-y-2">
      <ul className="space-y-0.5" aria-label={$t("components.asset-drawer.filesList")}>
        {files.map((f) => {
          // Relative to the folder: the frontmatter name is not the folder
          // name (page_check sits in page-check/).
          const label = f.startsWith(`${folder.folder}/`) ? f.slice(folder.folder.length + 1) : f;
          const on = current === f;
          return (
            <li key={f}>
              <button
                type="button"
                onClick={() => onPick(f)}
                aria-current={on ? "true" : undefined}
                className={cn(
                  "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-start font-mono text-[13px] transition-colors",
                  on ? "bg-muted text-fg" : "text-fg-secondary hover:bg-muted hover:text-fg",
                )}
              >
                <FileCode className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                <span className="min-w-0 truncate">{label}</span>
                {f === item.path ? (
                  <span className="ms-auto font-sans text-xs text-fg-subtle">{$t("components.asset-drawer.theDefinition")}</span>
                ) : runFile && f === `${folder.folder}/${runFile.replace(/^\.\//, "")}` ? (
                  <span className="ms-auto font-sans text-xs text-fg-subtle">{$t("components.asset-drawer.theCode")}</span>
                ) : kind === "skills" && f.startsWith(`${folder.folder}/scripts/`) ? (
                  // Not a tool: nothing grants it, the agent runs it itself while it follows the skill.
                  <span className="ms-auto shrink-0 font-sans text-xs text-fg-subtle">{$t("components.asset-drawer.skillScript")}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {missingRun && mayAdd && (
        <Callout role="status" className="text-[13px]" actions={
          <Button size="xs" variant="primary" onClick={() => void addFile(missingRun)}>
            <Plus />{" "}{$t("components.asset-drawer.createFile", { file: missingRun })}
          </Button>
        }>
          {$rich("components.asset-drawer.runFileMissing", { file: missingRun, span: (chunks) => <span className="font-mono">{chunks}</span> })}
        </Callout>
      )}
      {!adding && mayAdd && (
        <Tooltip label={$t("components.asset-drawer.addAnotherFileToThisFolder")}>
          <span className="inline-flex">
            <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
              <Plus />{" "}{$t("components.asset-drawer.addFile")}
            </Button>
          </span>
        </Tooltip>
      )}
      {adding && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void addFile(newFile);
          }}
        >
          <Input
            autoFocus
            value={newFile}
            onChange={(e) => setNewFile(e.target.value)}
            placeholder="helpers.py"
            spellCheck={false}
            aria-label={$t("components.asset-drawer.newFileName")}
            className="h-8 w-44 px-2 py-0 font-mono text-xs"
          />
          <Button type="submit" variant="primary" size="sm">
            {$t("components.asset-drawer.add")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setAdding(false);
              setAddError(null);
            }}
          >
            {$t("components.asset-drawer.cancel")}
          </Button>
          {addError && <span className="w-full text-xs text-danger">{addError}</span>}
        </form>
      )}
      {!adding && addError && <p className="text-xs text-danger">{addError}</p>}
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
  file,
}: {
  item: AssetItem;
  content: string;
  onChange: (next: string) => void;
  workspace: string;
  tenant: string;
  /** The definition's own name (tool.md, hook.md), where the raw text is edited. */
  file: string;
}) {
  const { data, error } = useMemo(() => readFront(content), [content]);
  const fields = useMemo(() => fieldsFor(item.kind, data), [item.kind, data]);
  const others = otherKeys(item.kind, data, fields);
  const vocab = useVocabulary(workspace, tenant);
  const [safeAtOpen] = useState(() => editableInPlace(content));

  if (error) {
    return (
      <Callout tone="warning" role="status" className="mb-4 text-[13px]">
        {$t("components.asset-drawer.theSettingsAtTheTopOf", { error: error, file })}
      </Callout>
    );
  }

  // Checked against the file as opened: the form's own writes are block
  // style, so an edit in progress never turns this off by itself.
  if (!safeAtOpen) {
    return (
      <div className="space-y-4">
        <Callout tone="warning" role="status" className="mb-4 text-[13px]">
          {$t("components.asset-drawer.thisFileTChangeWithoutRewriting", { file })}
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
  const graphqlTool = item.kind === "tools" && toolTransport(data) === "graphql";
  const grpcTool = item.kind === "tools" && toolTransport(data) === "grpc";
  const set = (key: string, value: unknown) => onChange(setField(content, key, value, { keepEmptyList: (graphqlTool && key === "operations") || (grpcTool && (key === "services" || key === "methods")) }));
  // The few fields that matter; the rest stays in the file's YAML (owner,
  // 13 Dec 2026), named below so nothing set there is hidden.
  const shown = fields.filter((f) => f.primary);
  const rest = [...fields.filter((f) => !f.primary && data[f.key] !== undefined).map((f) => f.key), ...others];

  return (
    <div className="space-y-6">
      <div className="space-y-5">
        {shown.map((f) => (
          <FieldRow key={f.key} field={f} value={data[f.key]} onChange={(v) => set(f.key, v)} vocab={vocab} path={item.path} />
        ))}
      </div>
      {rest.length > 0 && (
        <p className="text-xs text-fg-muted">
          {$rich("components.asset-drawer.alsoInThisFileEditedIn", { join: rest.join(", "), file, span: (chunks) => <span className="font-mono">{chunks}</span> })}
        </p>
      )}
    </div>
  );
}

const SUGGEST: Record<string, string[]> = {
  interpreters: ["python3", "node", "bash", "ruby"],
  mcp: ["npx", "uvx", "docker"],
};

function FieldRow({ field, value, onChange, vocab, path }: { field: UiField; value: unknown; onChange: (v: unknown) => void; vocab: Vocabulary; path: string }) {
  const id = `f-${field.key}`;
  const suggestions = field.suggest === "secrets" ? vocab.secrets : field.suggest ? SUGGEST[field.suggest] : undefined;
  const hookTool = path.endsWith("/hook.md") && field.key === "tool";
  const runs = path.endsWith("/tool.md") && field.key === "run";
  const completion = hookTool ? fieldCompletions(path, field.key, vocab)
    : runs ? (vocab.paths ?? []).filter(p => p.startsWith(path.replace(/tool\.md$/, "")) && !p.endsWith("/") && p !== path)
      .map(p => ({ label: p.slice(path.lastIndexOf("/") + 1) }))
    : undefined;
  const control = (() => {
    switch (field.control) {
      case "select":
        return (
          <Select id={id} searchable={field.key === "on" || undefined} value={asText(value)} onChange={(e) => onChange(e.target.value || undefined)} className="w-full">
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
        if (field.suggest === "secrets") return <MultiSelect id={id} options={vocab.secrets} value={asList(value)} onChange={onChange} removeLabel={name => $t("settings.webhook-subscriptions.removeChoice", { name })} addLabel={name => $t("settings.webhook-subscriptions.addChoice", { name })} allowCustom />;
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
        if (completion) return <CompletingInput source={completion} id={id} value={asText(value)} onChange={e => onChange(e.target.value)} placeholder={field.placeholder} spellCheck={false} className="font-mono" />;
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
      {h.testable !== false && <p className="text-sm text-fg-muted">
        {$rich("components.asset-drawer.handsTheHookASampleEvent", { on: h.on, span: (chunks) => <span className="font-mono">{chunks}</span> })}
        {stale && <span className="text-warning">{" "}{$t("components.asset-drawer.saveFirstTheTestRunsWhat")}</span>}
      </p>}
      <HookTest workspace={workspace} tenant={tenant} hook={item.name} sample={h.sample} testable={h.testable !== false} initiallyOpen />
    </div>
  );
}

