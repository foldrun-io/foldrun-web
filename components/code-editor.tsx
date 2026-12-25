"use client";

// A real code editor for the files that are programs.
//
// Half of what the editor opens is code — a tool's run.py, a helper module,
// a JSON state file — and a textarea gives it nothing: no highlighting, no
// bracket matching, no indent-on-enter. That is not a nicety for someone
// writing a tool; it is the difference between an editor and a form field.
//
import { useEffect, useEffectEvent, useRef } from "react";
import type { CompletionContext } from "@codemirror/autocomplete";
import type { Vocabulary } from "@/lib/completions";
import { markdownExtensions, projectCompletion } from "./markdown-completion";
import { useVocabulary } from "./smart-textarea";
import { EditorView, basicSetup } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type LanguageSupport } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";

/** A flow file: frontmatter, numbered agent lines, their indented options.
 *  Enough grammar to read it at a glance; the parser is core's. */
const flowLanguage = StreamLanguage.define<{ front: number; option: boolean }>({
  name: "flow",
  startState: () => ({ front: 0, option: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.option = false;
      if (stream.match(/^---\s*$/)) {
        state.front++;
        return "meta";
      }
      if (state.front === 1) {
        if (stream.match(/^[\w-]+(?=:)/)) return "propertyName";
        stream.skipToEnd();
        return null;
      }
      if (stream.match(/^\d+[?!]?\./)) return "number";
      if (stream.match(/^\s+[a-z_-]+(?=:)/)) {
        state.option = true;
        return "propertyName";
      }
    }
    if (stream.match(/^\[\[[^\]]*\]\]/)) return "typeName";
    if (state.option && stream.match(/^\s*#.*$/)) return "comment";
    if (stream.match(/^<!--.*?-->/)) return "comment";
    stream.next();
    return state.option ? "string" : null;
  },
});

/** Which grammar a path gets. Unknown extensions still get the editor —
 *  line numbers and bracket matching are worth having for anything. */
function languageFor(path: string): LanguageSupport | ReturnType<typeof StreamLanguage.define> | null {
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".py":
      return python();
    case ".js":
    case ".mjs":
    case ".cjs":
      return javascript();
    case ".ts":
      return javascript({ typescript: true });
    case ".json":
      return json();
    case ".yaml":
    case ".yml":
      return yaml();
    case ".sh":
    case ".bash":
      return StreamLanguage.define(shell);
    default:
      return null;
  }
}

/** Does this path want the code editor rather than the prose one? */
export const isCodePath = (path: string) => !path.endsWith(".md");

// Every colour is a palette variable, so the editor follows the dashboard's
// theme (globals.css) without being rebuilt when it changes.
const v = (name: string) => `var(--color-${name})`;
const theme = EditorView.theme({
  "&": {
    fontSize: "12.5px",
    color: v("fg"),
    backgroundColor: v("surface"),
    border: `1px solid ${v("line")}`,
    borderRadius: "0.5rem",
  },
  "&.cm-focused": { outline: "none", borderColor: v("line-strong") },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", lineHeight: "1.6" },
  ".cm-gutters": { backgroundColor: v("sunken"), color: v("fg-subtle"), border: "none" },
  ".cm-activeLineGutter": { backgroundColor: v("muted") },
  ".cm-activeLine": { backgroundColor: v("sunken") },
  ".cm-content": { padding: "8px 0", caretColor: v("fg") },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("fg") },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: v("sky-100"),
  },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": { backgroundColor: v("emerald-100"), outline: "none" },
  ".cm-searchMatch": { backgroundColor: v("amber-100") },
  ".cm-panels": { backgroundColor: v("sunken"), color: v("fg"), borderColor: v("line") },
  ".cm-tooltip": { backgroundColor: v("surface"), color: v("fg"), border: `1px solid ${v("line")}` },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: v("muted"), color: v("fg") },
  ".cm-foldPlaceholder": { backgroundColor: v("muted"), color: v("fg-muted"), border: "none" },
});

// The syntax colours, the same way. basicSetup's own style is only a
// fallback, so this one wins.
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: v("violet-700") },
  { tag: [t.string, t.special(t.string), t.regexp], color: v("emerald-700") },
  { tag: [t.number, t.bool, t.null, t.atom], color: v("amber-700") },
  { tag: [t.comment, t.lineComment, t.blockComment], color: v("fg-subtle"), fontStyle: "italic" },
  { tag: [t.definition(t.variableName), t.function(t.variableName), t.function(t.propertyName)], color: v("blue-700") },
  { tag: [t.typeName, t.className, t.namespace], color: v("sky-700") },
  { tag: [t.propertyName, t.attributeName], color: v("red-700") },
  { tag: [t.meta, t.processingInstruction], color: v("gray-500") },
  { tag: t.invalid, color: v("red-600") },
]);

export function CodeEditor({
  path,
  tenant,
  workspace,
  value,
  onChange,
  onSave,
  rows = 16,
  readOnly = false,
  flow = false,
  diagnostics,
  goToLine,
  onCursorLine,
}: {
  path: string;
  tenant?: string;
  workspace?: string;
  value: string;
  onChange: (next: string) => void;
  onSave?: () => void;
  rows?: number;
  /** A viewer's copy: shown, selectable, not typed into. */
  readOnly?: boolean;
  /** The flow grammar, for a flow file (markdown otherwise gets none). */
  flow?: boolean;
  /** Findings shown on their lines (1-based), in the gutter and underlined. */
  diagnostics?: { line: number; message: string; level: "error" | "warn" }[];
  /** Put the cursor on this line (1-based) and scroll it into view; `nonce` repeats it. */
  goToLine?: { line: number; nonce: number } | null;
  /** The line the cursor is on (1-based), as it moves. */
  onCursorLine?: (line: number) => void;
}) {
  const markdown = path.endsWith(".md");
  const pendingRef = useRef<Promise<Vocabulary | null> | null>(null);
  const vocab = useVocabulary(markdown && !readOnly ? workspace : undefined, tenant, pendingRef);
  const complete = useEffectEvent((ctx: CompletionContext) => projectCompletion(path, ctx, vocab, pendingRef.current));
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // The latest callbacks, called by extensions that were built once.
  // Rebuilding the editor on every render would lose the cursor and the undo
  // history; an effect event always sees this render's props.
  const changed = useEffectEvent((next: string) => onChange(next));
  const save = useEffectEvent(() => onSave?.());
  const cursor = useEffectEvent((line: number) => onCursorLine?.(line));
  const language = useRef(new Compartment());

  useEffect(() => {
    if (!host.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        ...(markdown && !readOnly ? markdownExtensions(complete) : []),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            run: () => {
              save();
              return true;
            },
          },
        ]),
        language.current.of(flow ? flowLanguage : (languageFor(path) ?? [])),
        ...(diagnostics ? [lintGutter()] : []),
        theme,
        syntaxHighlighting(highlight),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) changed(u.state.doc.toString());
          if (u.selectionSet || u.docChanged) cursor(u.state.doc.lineAt(u.state.selection.main.head).number);
        }),
      ],
    });
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // The document is seeded once; later `value` changes come from us.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, flow, readOnly]);

  // A value that changed from outside — a reload, a reset — is pushed in
  // without disturbing an editor whose text already matches.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current !== value) {
      // Only what differs, so the cursor stays where it is (a save's answer
      // changes the final newline alone).
      let from = 0;
      while (from < current.length && from < value.length && current[from] === value[from]) from++;
      let end = 0;
      while (end < current.length - from && end < value.length - from && current[current.length - 1 - end] === value[value.length - 1 - end]) end++;
      v.dispatch({ changes: { from, to: current.length - end, insert: value.slice(from, value.length - end) } });
    }
  }, [value]);

  // Findings on their lines: refreshed whenever they or the text change.
  useEffect(() => {
    const v = view.current;
    if (!v || !diagnostics) return;
    const doc = v.state.doc;
    const list: Diagnostic[] = diagnostics
      .filter((d) => d.line >= 1 && d.line <= doc.lines)
      .map((d) => {
        const l = doc.line(d.line);
        return { from: l.from, to: Math.max(l.from, l.to), severity: d.level === "error" ? "error" : "warning", message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, list));
  }, [diagnostics, value]);

  useEffect(() => {
    const v = view.current;
    if (!v || !goToLine) return;
    const n = Math.min(Math.max(1, goToLine.line), v.state.doc.lines);
    const l = v.state.doc.line(n);
    v.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: "center" }) });
    v.focus();
  }, [goToLine]);

  return (
    <div
      ref={host}
      style={{ minHeight: `${rows * 1.6 * 12.5 + 16}px` }}
      className="[&_.cm-editor]:min-h-[inherit]"
    />
  );
}
