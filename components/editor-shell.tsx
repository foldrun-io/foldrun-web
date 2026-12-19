"use client";

// The editor (UI refactor, Nov 2026): the page's header and tabs, then one
// card with three columns that fills the window under them.
//
//   left    the tree, with a search box and the create controls
//   centre  a toolbar — the path, what the file is, Edit/Read, Save,
//           who last touched it — over an editor that scrolls on its own
//   right   what the file relates to: who uses it, the secrets it names,
//           its runs, its recent changes, a test box, the reference page
//
// The page reads the disk and hands this plain data; this arranges it. The
// editor keeps its own state (InlineEditor) and renders its controls into
// the header through a portal, so nothing about saving moved.

import { SourceLinks } from "@/components/source-links";
import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight, PanelRightClose, PanelRightOpen } from "lucide-react";
import { WithEmails } from "./email";
import { FileTree } from "./file-tree";
import { InlineEditor } from "./inline-editor";
import { shelfPath } from "./editor-context-model";
import { MoreMenu } from "./versions";
import { ToolTest } from "./tool-test";
import type { TestOperation } from "@/server/graphql-ops";
import { Page, Tag, Chip } from "@foldrun/ui/react/page";
import { Button } from "@foldrun/ui/react/button";
import { SearchField } from "@foldrun/ui/react/list";
import { cn } from "@foldrun/ui/react/cn";
import { fmtAgo } from "./overview-model";
import { useConfirm } from "@foldrun/ui/react/confirm";
import type { Chip as FileChip } from "./editor-context-model";
import { Tooltip } from "@foldrun/ui/react/tooltip";

export interface ContextItem {
  label: string;
  href?: string;
  meta?: string;
  tone?: "ok" | "warn" | "error" | "muted";
  mono?: boolean;
}

export interface ContextSection {
  title: string;
  items: ContextItem[];
  /** Shown when there are no items. */
  empty?: string;
  /** A link at the section's foot. */
  more?: { label: string; href: string };
}

export interface Issue {
  where: string;
  message: string;
}

export function EditorShell({
  tenant,
  workspace,
  libraryKind,
  files,
  selected,
  treeSelected = selected,
  linkBase,
  linkSuffix,
  linkStyle = "path",
  rootName,
  content,
  crumbs,
  chips,
  kindLabel,
  documentHeader,
  issues,
  lastChange,
  sections,
  test,
  now,
  treeFooter,
  treeFolders,
  secondTree,
  emptyEditor,
  viewer,
  treeReadOnly = false,
  actions,
  header,
}: {
  /** Above the editor card: the page's title and its tabs. */
  header?: ReactNode;
  /** Render this instead of the editor — a preview, a pretty-printed record,
   *  a "not served" note. */
  viewer?: ReactNode;
  /** A tree that lists but never creates, even inside a workspace. */
  treeReadOnly?: boolean;
  /** Controls for the header's right side when there is no editor toolbar —
   *  download, delete. */
  actions?: ReactNode;
  tenant: string;
  workspace?: string;
  libraryKind?: string;
  files: string[];
  selected?: string;
  /** Path in the tree when it uses a different root than the editor. */
  treeSelected?: string;
  linkBase: string;
  linkSuffix: string;
  linkStyle?: "path" | "library";
  rootName: string;
  content: string | null;
  crumbs: { label: string; href?: string }[];
  chips: FileChip[];
  kindLabel: string;
  documentHeader?: { owner: string | null; metadata?: Record<string, unknown> };
  issues: Issue[];
  lastChange: { by: string; at: string; href: string } | null;
  sections: ContextSection[];
  /** For a workspace tool: the test box's inputs. */
  test?: { tool: string; transport: "http" | "script" | "mcp" | "graphql" | "websocket" | "grpc" | null; scriptArgs: string[]; graphqlOps?: TestOperation[] } | null;
  now: number;
  treeFooter?: ReactNode;
  /** Folders the tree shows even when empty. */
  treeFolders?: string[];
  /** A second, read-only tree under the first, in the same column (the
   *  account's files under a project's), searched by the same box. */
  secondTree?: { files: string[]; folders?: string[]; linkBase: string; rootName: string };
  emptyEditor?: ReactNode;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState("");
  const [dirty, setDirty] = useState(false);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const [showContext, setShowContext] = useState(true);
  const [confirm, confirmDialog] = useConfirm();

  // "/" finds a file; Escape clears the filter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        document.getElementById("editor-tree-filter")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leaving a dirty file through the tree asks first. The tree's links are
  // soft navigations, which beforeunload never sees.
  const guard = (e: React.MouseEvent) => {
    if (!dirty) return;
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    const href = a.getAttribute("href");
    void confirm({ title: $t("components.editor-shell.leaveWithoutSaving"), body: $t("components.editor-shell.thisFileHasUnsavedChangesThey"), confirmLabel: $t("components.editor-shell.leave") }).then((ok) => {
      if (ok && href) router.push(href);
    });
  };

  const toneClass = (t?: ContextItem["tone"]) =>
    t === "ok" ? "text-success" : t === "warn" ? "text-warning" : t === "error" ? "text-danger" : t === "muted" ? "text-fg-subtle" : "text-fg-secondary";

  const shown = crumbs.length > 4 ? crumbs.slice(-3) : crumbs;
  const folded = crumbs.length > 4 ? crumbs[crumbs.length - 4] : null;

  return (
    <Page width="full">
      {confirmDialog}
      {header}
      {/* One card: the tree on the left, the open file on the right, and what
          it relates to beside it on a wide screen. It fills the window under
          the header, and each column scrolls on its own. */}
      {/* Laid out by the room the card has, not the window's: with the
          assistant docked a wide window leaves a narrow page, and three
          columns chosen by the window left the file almost no width (Codex). */}
      <div className="@container">
      <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface @xl:h-[calc(100svh-17rem)] @xl:min-h-[30rem] @xl:flex-row">
        <aside
          onClickCapture={guard}
          className="flex shrink-0 flex-col border-line bg-sunken @max-xl:max-h-[40vh] @max-xl:border-b @xl:w-64 @xl:border-e"
        >
          <div className="shrink-0 p-2">
            <SearchField id="editor-tree-filter" size="sm" value={filter} onChange={setFilter} placeholder={$t("components.editor-shell.findAFile")} autoFocusKey={false} slashHint />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            <FileTree
              files={files}
              selected={treeSelected}
              linkBase={linkBase}
              linkSuffix={linkSuffix}
              linkStyle={linkStyle}
              rootName={rootName}
              workspace={workspace}
              tenant={tenant}
              readOnly={treeReadOnly || !workspace}
              filter={filter}
              folders={treeFolders}
            />
            {secondTree && (
              <div className="mt-3 border-t border-line pt-2">
                <FileTree tenant={tenant} files={secondTree.files} folders={secondTree.folders} linkBase={secondTree.linkBase} linkSuffix={linkSuffix} rootName={secondTree.rootName} readOnly filter={filter} />
              </div>
            )}
            {filter.trim() && [...files, ...(secondTree?.files ?? [])].filter((f) => f.toLowerCase().includes(filter.trim().toLowerCase())).length === 0 && (
              <p className="px-2 py-4 text-center text-xs text-fg-muted">{$t("components.editor-shell.noFileMatches", { filter: filter })}</p>
            )}
          </div>
          {treeFooter && <div className="shrink-0 border-t border-line px-3 py-2.5 text-xs leading-relaxed text-fg-muted">{treeFooter}</div>}
        </aside>

        {/* The open file: its path and what it is on the left of a toolbar,
            the editor's own controls (view switch, Save, History) on the
            right, through a portal. */}
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="shrink-0 border-b border-line px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Tooltip label={crumbs.map((c) => c.label).join("/")} side="bottom" align="start">
                <nav className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[13px] text-fg-muted" aria-label={$t("components.editor-shell.path")}>
                  {folded && (
                    <span className="flex items-center gap-1">
                      {folded.href ? <Link href={folded.href} className="hover:text-fg">…</Link> : <span>…</span>}
                      <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    </span>
                  )}
                  {shown.map((c, i) => (
                    <span key={`${c.label}-${i}`} className={cn("flex items-center gap-1", i === shown.length - 1 ? "min-w-0" : "shrink-0")}>
                      {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                      {c.href ? (
                        <Link href={c.href} className="max-w-32 truncate hover:text-fg">{c.label}</Link>
                      ) : (
                        <span className="truncate font-medium text-fg">{c.label}</span>
                      )}
                    </span>
                  ))}
                </nav>
                </Tooltip>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <div ref={setToolbar} className="flex flex-wrap items-center gap-2" />
                {actions}
                {/* The open file's Versions, as on every page that edits one. */}
                {selected && content !== null && !viewer && (libraryKind || workspace) && (
                  <MoreMenu
                    target={{ tenant, source: libraryKind ? { libraryKind } : { workspace: workspace! }, path: shelfPath(selected, libraryKind) }}
                    label={$t("components.versions.moreFor", { name: selected })}
                  />
                )}
                {content !== null && lastChange && (
                  <Tooltip label={lastChange.at}>
                    <Link href={lastChange.href} className="hidden text-xs text-fg-muted hover:text-fg xl:inline">
                      {lastChange.by} · {fmtAgo(now - Date.parse(lastChange.at))}
                    </Link>
                  </Tooltip>
                )}
                <Tooltip label={showContext ? $t("components.editor-shell.hideTheContextPanel") : $t("components.editor-shell.showTheContextPanel")}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setShowContext((v) => !v)}
                    className="@max-4xl:hidden"
                    aria-pressed={showContext}
                    aria-label={showContext ? $t("components.editor-shell.hideTheContextPanel") : $t("components.editor-shell.showTheContextPanel")}
                  >
                    {showContext ? <PanelRightClose /> : <PanelRightOpen />}
                  </Button>
                </Tooltip>
              </div>
            </div>
            {/* What the file says about itself, quietly, under the path. */}
            {(kindLabel || chips.length > 0) && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {kindLabel && <Tag>{kindLabel}</Tag>}
                {chips.map((c) => (
                  <Tag key={c.label} hint={c.title}>{c.label}</Tag>
                ))}
              </div>
            )}
            {documentHeader?.owner && (
              <p className="mt-2 text-xs text-fg-muted">
                {$t("components.editor-shell.fileOwner")} <WithEmails text={documentHeader.owner} />
              </p>
            )}
            {documentHeader?.metadata && (
              <Disclosure className="mt-2 text-xs text-fg-muted" summary={$t("components.editor-shell.fileMetadata")}>
                <pre dir="ltr" className="mt-1 max-h-40 overflow-auto rounded bg-sunken p-2 text-start"><WithEmails text={JSON.stringify(documentHeader.metadata, null, 2)} /></pre>
              </Disclosure>
            )}
          </header>
          {issues.length > 0 && (
            <div role="alert" className="shrink-0 space-y-0.5 border-b border-warning-line bg-warning-soft px-4 py-2 text-xs text-warning">
              {issues.map((i) => (
                <p key={`${i.where}:${i.message}`}>
                  <span className="font-mono font-medium">{i.where}</span> — {i.message}
                </p>
              ))}
            </div>
          )}
          <div tabIndex={viewer ? 0 : undefined} role={viewer ? "region" : undefined} aria-label={viewer ? $t("components.editor-shell.filePreview") : undefined} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {viewer ? (
              <div className="pt-4">{viewer}</div>
            ) : content === null || !selected ? (
              <div className="py-10">{emptyEditor}</div>
            ) : (
              <InlineEditor
                key={selected}
                workspace={workspace}
                libraryKind={libraryKind}
                tenant={tenant}
                // The tree names a library file with its shelf in front
                // (tools/aweger/tool.md); the editor reads and saves it by its
                // path on that shelf, as the library API does. Handed the tree's
                // path, a save wrote library/tools/tools/aweger/tool.md.
                path={shelfPath(selected, libraryKind)}
                initialContent={content}
                rows={40}
                toolbarTarget={toolbar}
                onDirtyChange={setDirty}
                onSaved={() => router.refresh()}
              />
            )}
          </div>
        </section>

        {/* What the file relates to. */}
        {showContext && (selected || sections.length > 0 || (test && workspace)) && (
          <aside className="w-72 shrink-0 overflow-y-auto border-s border-line @max-4xl:hidden">
            {selected && (workspace || libraryKind) && <SourceLinks workspace={workspace} tenant={tenant} path={libraryKind && treeReadOnly ? libraryKind + "/" + selected : selected} key={lastChange?.at} />}
            {sections.map((s) => (
              <div key={s.title} className="border-b border-line px-4 py-3.5 last:border-b-0">
                <p className="mb-2 text-[13px] font-medium text-fg">{s.title}</p>
                {s.items.length === 0 ? (
                  <p className="text-[13px] text-fg-muted">{s.empty ?? $t("components.editor-shell.none")}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {s.items.map((it, i) => (
                      <li key={`${it.label}-${i}`} className="flex items-baseline justify-between gap-2 text-[13px]">
                        {it.href ? (
                          <Link href={it.href} className={cn("min-w-0 truncate hover:underline", it.mono && "font-mono text-xs", toneClass(it.tone))}>{it.label}</Link>
                        ) : (
                          <span className={cn("min-w-0 truncate", it.mono && "font-mono text-xs", toneClass(it.tone))}>{it.label}</span>
                        )}
                        {it.meta && <span className={cn("shrink-0 text-xs", it.tone === "error" ? "text-danger" : it.tone === "warn" ? "text-warning" : it.tone === "ok" ? "text-success" : "text-fg-muted")}>{it.meta}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {s.more && (
                  <Link href={s.more.href} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg">
                    {s.more.label} <ArrowRight className="size-3" aria-hidden />
                  </Link>
                )}
              </div>
            ))}
            {test && workspace && (
              <div className="px-4 py-3.5">
                <p className="mb-2 flex items-center gap-2 text-[13px] font-medium text-fg">
                  {$t("components.editor-shell.test")}{" "}{dirty && <Chip tone="warn">{$t("components.editor-shell.runsWhatIsSaved")}</Chip>}
                </p>
                <ToolTest workspace={workspace} tenant={tenant} tool={test.tool} transport={test.transport} scriptArgs={test.scriptArgs} graphqlOps={test.graphqlOps} stale={dirty} />
              </div>
            )}
          </aside>
        )}
      </div>
      </div>
    </Page>
  );
}
