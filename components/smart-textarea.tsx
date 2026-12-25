"use client";

// A textarea that suggests what can go at the cursor.
//
// The rules live in lib/completions.ts; this is only presentation and
// keyboard handling. Every editor in the app uses it, so `[[` behaves the
// same everywhere and a field you learn in one file works in the next.

import { $t } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type KeyboardEvent } from "react";
import { completionsAt, flowOptionCompletionsAt, type CompletionContext, type Vocabulary } from "@/lib/completions";

// Fixed by the textarea's own style below, so caret maths stays exact.
const LINE_HEIGHT = 20;
const CHAR_WIDTH = 7.2;
const PADDING = 12;

const EMPTY: Vocabulary = {
  docs: [],
  agents: [],
  flows: [],
  skills: [],
  tools: [],
  secrets: [],
  types: [],
};

export function useVocabulary(workspace?: string, tenant?: string, pendingRef?: RefObject<Promise<Vocabulary | null> | null>) {
  const [loaded, setLoaded] = useState<{ workspace: string; tenant: string; vocab: Vocabulary }>();
  useEffect(() => {
    if (!workspace || !tenant) return;
    const controller = new AbortController();
    const request = fetch(`/v1/projects/${workspace}/vocabulary`, {
      headers: { "x-foldrun-organization": tenant }, signal: controller.signal,
    })
      .then((r) => r.ok ? r.json() : EMPTY)
      .then((v: Vocabulary) => {
        if (controller.signal.aborted) return null;
        setLoaded({ workspace, tenant, vocab: v });
        return v;
      })
      .catch(() => null);
    if (pendingRef) pendingRef.current = request;
    return () => {
      controller.abort();
      if (pendingRef) pendingRef.current = null;
    };
  }, [workspace, tenant, pendingRef]);
  // Keep the resolved request available until this scope's state has rendered.
  useEffect(() => {
    if (pendingRef && loaded?.workspace === workspace && loaded?.tenant === tenant) pendingRef.current = null;
  }, [pendingRef, loaded, workspace, tenant]);
  return loaded && loaded.workspace === workspace && loaded.tenant === tenant ? loaded.vocab : EMPTY;
}

export function SmartTextarea({
  workspace,
  vocabulary,
  flowOption,
  models,
  tenant,
  path,
  label = $t("components.smart-textarea.fileContents", { path }),
  value,
  onChange,
  onSave,
  rows,
  className = "",
  errorLine = null,
  onKeyDown,
  autoFocus = false,
  placeholder,
}: {
  /** Omit at account scope: there's no workspace to draw real names from,
   *  but fields, methods and types still suggest. */
  workspace?: string;
  vocabulary?: Vocabulary;
  /** When the box edits only a flow option value, rather than a document. */
  flowOption?: string;
  models?: Vocabulary["models"];
  tenant: string;
  /** The file being edited — decides which fields are offered. */
  path: string;
  label?: string;
  value: string;
  onChange: (next: string) => void;
  onSave?: () => void;
  rows?: number;
  className?: string;
  /** 1-based line to mark in the gutter — where a save error points. */
  errorLine?: number | null;
  /** Keys the caller wants, seen ONLY when no completion list is open —
   *  so an editor whose Enter means "save" cannot steal the Enter that
   *  accepts a suggestion. That precedence is why this is a prop rather
   *  than the caller wrapping the textarea itself. */
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** For an editor that opens in place: the box should already have the
   *  caret, or the click that opened it costs a second click. */
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  // Text put in from outside while the box has the caret (a save's answer, a
  // version taken over) sends a textarea's caret to the end: it goes back to
  // where the person had it. Their own typing arrives here as `typed`.
  const typed = useRef(value);
  const caretAt = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && value !== typed.current && caretAt.current && document.activeElement === el) el.setSelectionRange(...caretAt.current);
    typed.current = value;
  }, [value]);
  const fetched = useVocabulary(vocabulary ? undefined : workspace, tenant);
  const loaded = vocabulary ?? fetched;
  const vocab = models ? { ...loaded, models } : loaded;
  const [ctx, setCtx] = useState<CompletionContext | null>(null);
  const [active, setActive] = useState(0);
  // Where the caret is, so the list appears next to what you're typing rather
  // than pinned to the top of the box.
  const [caret, setCaret] = useState({ top: 0, left: 0 });

  // What core offers at the caret, asked as you type or click. A caret moved
  // by the keyboard only closes or updates a list already open: opening one
  // at every frontmatter line you arrow past would take the next ↓ for the
  // list. And a list is only ever what core offers at the caret now — one
  // left open after the caret moved into the prose sat over the body,
  // offering fields where none belong (owner, 13 Dec 2026).
  const refresh = (text: string, cursor: number, selectionEnd: number, mayOpen: boolean) => {
    if (!mayOpen && !ctx) return;
    const next = selectionEnd !== cursor ? null : flowOption
      ? flowOptionCompletionsAt(flowOption, text, cursor, vocab)
      : completionsAt(path, text, cursor, vocab);
    const el = ref.current;
    const at = next && next.items.length && el ? placeAt(el, text, cursor) : null;
    setCtx(at ? next : null);
    // A list that changed under a highlighted item keeps a highlight on it (Codex).
    if (mayOpen || !at) setActive(0);
    else setActive((a) => Math.min(a, next!.items.length - 1));
    if (at) setCaret(at);
  };

  const accept = (index: number) => {
    const el = ref.current;
    if (!el || !ctx) return;
    const item = ctx.items[index];
    if (!item) return;
    const insert = item.insert ?? item.label;
    const next = value.slice(0, ctx.from) + insert + value.slice(ctx.to ?? el.selectionStart);
    onChange(next);
    setCtx(null);
    requestAnimationFrame(() => {
      el.focus();
      const pos = ctx.from + insert.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const lineCount = value.split("\n").length;

  // How many rows each line takes on screen. The textarea wraps a long line
  // onto several rows; a gutter of one number per row put every number after
  // the first wrapped line beside the wrong text, and a save error's marked
  // line with it. Measured at the textarea's width, again when it changes.
  const [wraps, setWraps] = useState<number[] | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Rows per line's text at the current width: a keystroke measures only the
  // line it changed, not the whole file (Codex).
  const rowCache = useRef<{ width: number; rows: Map<string, number> }>({ width: -1, rows: new Map() });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (rowCache.current.width !== el.clientWidth) rowCache.current = { width: el.clientWidth, rows: new Map() };
    const known = rowCache.current.rows;
    setWraps(wrappedRows(el, value, known));
    // Only the lines the file has now stay measured: typing makes a new key a
    // keystroke, so the old ones go (Codex review).
    if (known.size > 64) {
      const now = new Set(value.split("\n"));
      for (const k of known.keys()) if (!now.has(k)) known.delete(k);
    }
  }, [value, width]);
  // Wide enough for the highest line number, so the text does not shift left
  // as a file crosses 100 lines.
  const gutterWidth = Math.max(2, String(lineCount).length) * CHAR_WIDTH + 20;

  return (
    // Source text: the gutter, the textarea and the completion popup measure from the left.
    <div data-ltr className="relative overflow-hidden rounded-lg border border-line bg-surface shadow-sm focus-within:border-line-strong focus-within:ring-2 focus-within:ring-line">
      {/* A YAML error names a line — "bad indentation … at line 12" — which is
          unusable against a bare textarea. The gutter is what makes the message
          actionable, so it marks the offending line rather than only counting.

          Absolutely positioned, and that is load-bearing rather than
          stylistic. As a flex child it contributed its own intrinsic height —
          one div per line — so a file with more lines than the textarea has
          rows stretched the *container* to the gutter's height, and you got a
          column of line numbers running down an empty page beside a
          normal-sized box. Out of flow, the textarea alone decides how tall
          this is and the gutter simply scrolls with it. */}
      <div
        ref={gutterRef}
        aria-hidden="true"
        style={{ lineHeight: `${LINE_HEIGHT}px`, width: `${gutterWidth}px` }}
        className="absolute inset-y-0 start-0 select-none overflow-hidden border-e border-line-faint bg-sunken/70 py-3 pe-2 text-end font-mono text-xs tabular-nums text-fg-subtle"
      >
        {Array.from({ length: lineCount }, (_, i) => i + 1).map((n) => (
          <div key={n} style={wraps?.[n - 1] && wraps[n - 1]! > 1 ? { height: wraps[n - 1]! * LINE_HEIGHT } : undefined} className={n === errorLine ? "font-semibold text-danger" : undefined}>
            {n}
          </div>
        ))}
      </div>

      <div className="relative" style={{ marginLeft: `${gutterWidth}px` }}>
      <textarea
        ref={ref}
        aria-label={label}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onScroll={(e) => {
          // The gutter has no scrollbar of its own; it follows.
          if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
          // An open list follows its caret, and closes once the caret is out of view.
          if (ctx) {
            const at = placeAt(e.currentTarget, e.currentTarget.value, e.currentTarget.selectionStart);
            if (at) setCaret(at);
            else setCtx(null);
          }
        }}
        value={value}
        rows={rows ?? Math.min(28, Math.max(10, value.split("\n").length + 2))}
        spellCheck={false}
        onChange={(e) => {
          typed.current = e.target.value;
          caretAt.current = [e.target.selectionStart, e.target.selectionEnd];
          onChange(e.target.value);
          refresh(e.target.value, e.target.selectionStart, e.target.selectionEnd, true);
        }}
        onClick={(e) => refresh(e.currentTarget.value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd, true)}
        // Every other caret move (arrows, Home/End, a drag) re-asks an open
        // list. The list's own ↑/↓ are taken before they move the caret.
        onSelect={(e) => {
          caretAt.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd];
          refresh(e.currentTarget.value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd, false);
        }}
        // Leaving the box closes it; the list's own buttons act on mousedown,
        // before this blur, so picking one still works.
        onBlur={() => setCtx(null)}
        onKeyDown={(e) => {
          if (ctx) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => (a + 1) % ctx.items.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a - 1 + ctx.items.length) % ctx.items.length);
              return;
            }
            // Tab and Enter both accept. Enter alone would fight with writing
            // prose, so it only accepts while the list is open.
            if (e.key === "Tab" || e.key === "Enter") {
              e.preventDefault();
              accept(active);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setCtx(null);
              return;
            }
          }
          if ((e.metaKey || e.ctrlKey) && e.key === "s") {
            e.preventDefault();
            onSave?.();
            return;
          }
          // Tab indents. Half the files here are programs, and a textarea
          // that moves focus on Tab cannot be used to write one — every
          // indent became a click back into the box. Shift+Tab is left to
          // the browser so keyboard users can still leave.
          if (e.key === "Tab" && !e.shiftKey) {
            e.preventDefault();
            const ta = e.currentTarget;
            const start = ta.selectionStart;
            const end = ta.selectionEnd;
            onChange(`${value.slice(0, start)}  ${value.slice(end)}`);
            requestAnimationFrame(() => {
              ta.selectionStart = ta.selectionEnd = start + 2;
            });
            return;
          }
          onKeyDown?.(e);
        }}
        style={{ lineHeight: `${LINE_HEIGHT}px` }}
        className={`w-full resize-y border-0 bg-transparent p-3 font-mono text-xs text-fg focus:outline-none focus:ring-0 ${className}`}
      />

      {ctx && (
        <div
          style={{ top: caret.top, left: caret.left }}
          // A press anywhere on the list (its scrollbar too) keeps the caret
          // in the box, so the blur above does not close it under the pointer.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute z-20 max-h-64 w-80 overflow-auto rounded-lg border border-line bg-surface shadow-xl"
        >
          <p className="border-b border-line-faint px-3 py-1.5 text-xs font-medium text-fg-muted">
            {ctx.title}
          </p>
          <ul>
            {ctx.items.map((item, i) => (
              <li key={item.label}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(i);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-start text-xs ${
                    i === active ? "bg-muted" : "hover:bg-sunken"
                  }`}
                >
                  <span className="font-mono font-medium text-fg">{item.label}</span>
                  {item.hint && <span className="min-w-0 break-words text-fg-muted">{item.hint}</span>}
                </button>
              </li>
            ))}
          </ul>
          <p className="border-t border-line-faint px-3 py-1 text-[10px] text-fg-subtle">
            {$t("components.smart-textarea.toMoveTabOrEnterTo")}
          </p>
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * Where the list goes for a caret at `cursor`: under the caret's line, inside
 * the box. Null when that line is scrolled out of view.
 *
 * Measured with a copy of the textarea's text up to the caret, laid out with
 * the textarea's own width and wrapping, so a long line that wraps onto
 * several rows is counted as the rows it takes on screen. Counting newlines
 * put the list rows below a wrapped caret, over the prose.
 */
function placeAt(el: HTMLTextAreaElement, text: string, cursor: number): { top: number; left: number } | null {
  const mirror = mirrorOf(el);
  // The rest of the caret's line goes in too: a word the caret is inside
  // wraps whole, and the prefix alone would fit on the row above (Codex).
  const end = text.indexOf("\n", cursor);
  const mark = document.createElement("span");
  mirror.append(text.slice(0, cursor), mark, text.slice(cursor, end === -1 ? undefined : end));
  document.body.appendChild(mirror);
  const lineTop = mark.offsetTop;
  const left = mark.offsetLeft;
  document.body.removeChild(mirror);
  const top = lineTop - el.scrollTop;
  // The caret's own line must be on screen for a list under it to make sense.
  if (top < 0 || top + LINE_HEIGHT > el.clientHeight) return null;
  return {
    top: Math.min(top + LINE_HEIGHT, Math.max(PADDING, el.clientHeight - 40)),
    left: Math.max(0, Math.min(left - PADDING, el.clientWidth - 320)),
  };
}

/** An unseen copy of the textarea's box: same width, padding, font and
 *  wrapping, so text laid out in it takes the rows it takes on screen. */
function mirrorOf(el: HTMLTextAreaElement): HTMLDivElement {
  const style = window.getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const prop of ["boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "tabSize", "textIndent", "wordSpacing"] as const) {
    mirror.style[prop] = style[prop];
  }
  // The editor's own direction, not the page's: on a Persian page the
  // textarea stays left to right, and the body the mirror sits in does not (Codex).
  mirror.style.direction = style.direction;
  mirror.style.textAlign = style.textAlign;
  // The textarea's width less its scrollbar: the rows wrap in what is left.
  mirror.style.width = `${el.clientWidth}px`;
  mirror.style.boxSizing = "border-box";
  mirror.style.borderWidth = "0";
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.overflow = "hidden";
  return mirror;
}

/** Rows each line of `text` takes in the textarea, in order. `known` holds
 *  lines already measured at this width; only the others are laid out. */
function wrappedRows(el: HTMLTextAreaElement, text: string, known: Map<string, number>): number[] {
  const lines = text.split("\n");
  // A short line of plain ASCII (one fixed width a character) cannot wrap:
  // no layout for it. Anything else — tabs, Persian, wide characters — is measured.
  const room = el.clientWidth - 2 * PADDING;
  const fits = (line: string) => line.length * CHAR_WIDTH * 1.05 < room && /^[\x20-\x7e]*$/.test(line);
  const todo = [...new Set(lines.filter((l) => !fits(l) && !known.has(l)))];
  if (todo.length) {
    const mirror = mirrorOf(el);
    mirror.style.paddingTop = "0";
    mirror.style.paddingBottom = "0";
    for (const line of todo) {
      const d = document.createElement("div");
      d.textContent = line;
      mirror.appendChild(d);
    }
    document.body.appendChild(mirror);
    [...mirror.children].forEach((d, i) => known.set(todo[i]!, Math.max(1, Math.round((d as HTMLElement).offsetHeight / LINE_HEIGHT))));
    document.body.removeChild(mirror);
  }
  return lines.map((l) => (fits(l) ? 1 : known.get(l) ?? 1));
}
