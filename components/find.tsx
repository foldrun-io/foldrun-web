"use client";

// Find: one box that reaches anything in the account. F or ⌘K opens it
// from any dashboard page; a few letters find a workspace, an agent, a
// flow, a tool, a knowledge file, a run by id or by what it concluded, or
// a page of the dashboard itself. Enter opens the highlighted row.
//
// The dashboard had a workspace switcher and nothing else: reaching an
// agent meant knowing its workspace, then its shelf, then scrolling. The
// palette is what turns a folder of markdown into something you can ask for
// by name. Results come from /v1/organization/search, ranked by find-model.ts; the
// page list is ranked here with the same rules, so the two never disagree.

import { dashboardJson } from "@/components/dashboard-response";
import { $rich, $t } from "@/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { rank, groupHits, pagesFor, type FindHit, type FindKind } from "./find-model";
import { useShortcut } from "./mod-key";
import { workspaceOf } from "./nav-model";
import { Tag } from "@foldrun/ui/react/page";
import { Button } from "@foldrun/ui/react/button";
import { Dialog, DialogContent, DialogTitle } from "@foldrun/ui/react/dialog";
import { Input, Kbd } from "@foldrun/ui/react/input";
import { Search } from "lucide-react";

export const FIND_EVENT = "foldrun:find";
export function openFind() {
  window.dispatchEvent(new Event(FIND_EVENT));
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

const KIND_DOT: Record<FindKind, string> = {
  workspace: "var(--color-blue-600)",
  agent: "var(--color-gray-900)",
  flow: "var(--color-emerald-600)",
  run: "var(--color-gray-400)",
  tool: "var(--color-amber-400)",
  hook: "var(--color-red-400)",
  skill: "var(--color-gray-400)",
  knowledge: "var(--color-blue-300)",
  memory: "var(--color-violet-300)",
  settings: "var(--color-gray-400)",
  doc: "var(--color-blue-300)",
  page: "var(--color-gray-300)",
};

const STATUS_DOT: Record<string, string> = {
  completed: "var(--color-emerald-500)",
  failed: "var(--color-red-500)",
  running: "var(--color-amber-500)",
  "awaiting-approval": "var(--color-amber-500)",
  queued: "var(--color-gray-400)",
  stopped: "var(--color-gray-400)",
};

/** Search launchers share the same dialog and shortcuts. */
export function FindTrigger({ compact = false }: { compact?: boolean }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={openFind}
      aria-label={compact ? $t("components.find.find") : undefined}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K F"
      className={compact ? "size-8 px-0" : "h-8 shrink-0 gap-2 max-lg:size-8 max-lg:px-0 lg:w-40 lg:justify-start"}
    >
      <Search className="size-4 shrink-0" aria-hidden />
      {!compact && (
        <>
          <span className="hidden flex-1 text-start lg:inline">{$t("components.find.find2")}</span>
          <span className="sr-only lg:hidden">{$t("components.find.find")}</span>
          <Kbd className="hidden lg:inline" aria-hidden>F</Kbd>
        </>
      )}
    </Button>
  );
}

export function Find({ tenant: defaultTenant, showMembers }: { tenant: string; showMembers: boolean }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const tenant = params.get("tenant") ?? defaultTenant;
  const qs = tenant !== "default" ? `tenant=${encodeURIComponent(tenant)}` : "";
  const workspace = workspaceOf(pathname);

  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<{ query: string; tenant: string; hits: FindHit[] } | null>(null);
  // The highlighted row, remembered with the query it belongs to, so a new
  // query starts at the top without an effect resetting anything.
  const [cursor, setCursor] = useState<{ q: string; href: string; title: string } | null>(null);
  const listId = useId();
  const findKey = useShortcut("K");
  const focusBeforeOpen = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const show = () => {
    setQ("");
    setCursor(null);
    setRemote(null);
    focusBeforeOpen.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  };

  // A launcher, not a place: it closes when the page changes under it.
  // Adjusted during render, the React way, rather than in an effect.
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (open) setOpen(false);
  }

  // F when nothing else has the keys; ⌘K / Ctrl+K always; the custom event
  // from any trigger button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) setOpen(false);
        else show();
        return;
      }
      if (open || e.repeat) return;
      if (e.key.toLowerCase() === "f" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        show();
      }
    };
    const onOpen = () => show();
    window.addEventListener("keydown", onKey);
    window.addEventListener(FIND_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(FIND_EVENT, onOpen);
    };
  }, [open]);

  // Ask the server, debounced; an answer that arrives after the query moved
  // on is aborted rather than shown.
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const asked = q;
    const t = setTimeout(() => {
      fetch(`/v1/organization/search?q=${encodeURIComponent(asked)}`, { headers: { "x-foldrun-organization": tenant }, signal: ctrl.signal })
        .then((r) => (r.ok ? dashboardJson(r) : { hits: [] }))
        .then((d: { hits?: FindHit[] }) => {
          if (!ctrl.signal.aborted) setRemote({ query: asked, tenant, hits: d.hits ?? [] });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setRemote({ query: asked, tenant, hits: [] });
        });
    }, asked ? 120 : 0);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, open, tenant]);

  const loading = remote?.query !== q || remote.tenant !== tenant;
  const pages = rank(pagesFor(workspace, qs, showMembers), q, 8);
  const groups = groupHits([...(loading ? [] : remote.hits), ...pages]);
  const flat = groups.flatMap((g) => g.hits);
  const active = Math.max(0, cursor?.q === q ? flat.findIndex((hit) => hit.href === cursor.href && hit.title === cursor.title) : 0);
  const setActive = (i: number) => {
    const hit = flat[i];
    if (hit) setCursor({ q, href: hit.href, title: hit.title });
  };

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, q, loading]);

  const go = (hit: FindHit | undefined) => {
    if (!hit) return;
    setOpen(false);
    router.push(hit.href);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent hideClose aria-describedby={undefined} onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }} onCloseAutoFocus={(e) => { e.preventDefault(); focusBeforeOpen.current?.focus(); }} className="top-[10vh] w-[640px] max-w-[92vw] translate-y-0 rounded-xl">
        <DialogTitle className="sr-only">{$t("components.find.find")}</DialogTitle>
        <div className="flex items-center gap-2.5 border-b border-line-faint px-3.5">
          <span className="text-fg-subtle"><Search className="size-4" aria-hidden /></span>
          <Input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" && flat.length) {
                e.preventDefault();
                setActive(Math.min(flat.length - 1, active + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive(Math.max(0, active - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                go(flat[active]);
              }
            }}
            placeholder={$t("components.find.findAWorkspaceAgentFlowRun")}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={flat.length ? `${listId}-${active}` : undefined}
            aria-label={$t("components.find.find")}
            className="h-12 min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          <kbd className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">Esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[60vh] overflow-auto py-1.5">
          {flat.length === 0 && (
            <p role="status" className="px-4 py-6 text-center text-sm text-fg-subtle">
              {loading ? $t("components.find.looking") : $t("components.find.nothingMatches", { q: String(q) })}
            </p>
          )}
          <div id={listId} role="listbox" aria-label={$t("components.find.find")}>
            {groups.map((g) => (
              <div key={g.kind} role="group" aria-label={g.label} className="px-1.5 pb-1">
                <p className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">{g.label}</p>
                {g.hits.map((h) => {
                  const i = flat.indexOf(h);
                  const on = i === active;
                  return (
                    <button
                      key={`${h.kind}:${h.href}:${h.title}`}
                      type="button"
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={on}
                      tabIndex={-1}
                      data-index={i}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(h)}
                      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-start ${on ? "bg-muted" : "hover:bg-sunken"}`}
                    >
                      <span
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ background: h.kind === "run" ? (STATUS_DOT[h.status ?? ""] ?? KIND_DOT.run) : KIND_DOT[h.kind] }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={`truncate text-sm ${h.kind === "run" ? "font-mono text-xs" : "font-medium"} text-fg`}>{h.title}</span>
                          {h.workspace && (
                            <Tag className="h-5 px-1.5 text-[11px] text-fg-muted">{h.workspace}</Tag>
                          )}
                        </span>
                        {h.subtitle && <span className="block truncate text-xs text-fg-muted">{h.subtitle}</span>}
                      </span>
                      {on && <kbd className="shrink-0 font-mono text-[10px] text-fg-subtle">↵</kbd>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3 border-t border-line-faint px-3.5 py-2 text-[11px] text-fg-subtle">
          <span>{$rich("components.find.move", { kbd: (chunks) => <kbd className="font-mono">{chunks}</kbd> })}</span>
          <span>{$rich("components.find.open", { kbd: (chunks) => <kbd className="font-mono">{chunks}</kbd> })}</span>
          <span>{$rich("components.find.escClose", { kbd: (chunks) => <kbd className="font-mono">{chunks}</kbd> })}</span>
          <span className="ms-auto">{$rich("components.find.fOrKFromAnywhere", { key: findKey, kbd: (chunks) => <kbd className="font-mono">{chunks}</kbd> })}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
