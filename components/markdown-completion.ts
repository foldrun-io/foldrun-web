import { EditorState, Transaction } from "@codemirror/state";
import { autocompletion, type CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { completionsAt, type Vocabulary } from "@/lib/completions";

// Core already filters and orders the list. A second fuzzy match would hide
// choices that SmartTextarea shows for the same cursor.
export function markdownCompletion(path: string, ctx: CompletionContext, vocab: Vocabulary): CompletionResult | null {
  const found = completionsAt(path, ctx.state.doc.toString(), ctx.pos, vocab);
  if (!found?.items.length) return null;
  return {
    from: found.from,
    to: found.to ?? ctx.pos,
    filter: false,
    options: found.items.map((i) => ({ label: i.label, detail: i.hint, apply: i.insert ?? i.label })),
  };
}

// Keep the editor's original query alive across its vocabulary request.
// CodeMirror cancels the query when the selection or document changes.
export function projectCompletion(path: string, ctx: CompletionContext, vocab: Vocabulary, pending: Promise<Vocabulary | null> | null) {
  const result = markdownCompletion(path, ctx, vocab);
  if (result || !pending) return result;
  return new Promise<CompletionResult | null>((resolve) => {
    ctx.addEventListener("abort", () => resolve(null), { onDocChange: true });
    void pending.then((loaded) => resolve(loaded && !ctx.aborted ? markdownCompletion(path, ctx, loaded) : null));
  });
}

// Project Markdown uses core's link closers and completion source.
export function markdownExtensions(source: CompletionSource) {
  return [
    autocompletion({ override: [source] }),
    EditorState.transactionFilter.of((tr) => {
      // Enter is tagged "input". Give a new blank line the same automatic
      // query as typed text. The source decides which fields belong there.
      if (tr.annotation(Transaction.userEvent) === "input" && tr.newDoc.lines > tr.startState.doc.lines
        && !tr.newDoc.lineAt(tr.newSelection.main.head).text.trim()) {
        return [{ userEvent: "input.type" }, tr];
      }
      return tr;
    }),
    EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "{", "'", '"'] } }]),
  ];
}
