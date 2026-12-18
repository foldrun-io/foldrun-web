import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET } from "../app/v1/schemas/[kind]/route.ts";
import { frontmatterJsonSchema, schemaKinds } from "@/lib/frontmatter-json-schema";
import { closeBrackets, completionStatus, CompletionContext, insertBracket } from "@codemirror/autocomplete";
import { insertNewlineAndIndent } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { completionsAt, type Vocabulary } from "@/lib/completions";
import { markdownCompletion, markdownExtensions, projectCompletion } from "../components/markdown-completion.ts";

test("every editor schema is public and matches core", async () => {
  for (const kind of [...schemaKinds, "constructor"]) {
    const req = new NextRequest(`http://localhost/v1/schemas/${kind}`);
    const res = await GET(req, { params: Promise.resolve({ kind }) });
    if (kind === "constructor") assert.equal(res.status, 404);
    else {
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), frontmatterJsonSchema(kind));
    }
  }
});

test("CodeMirror preserves core's replacement range, list order, hints and inserted text", () => {
  const path = "flows/publish.md";
  const vocab: Vocabulary = { agents: ["writer"], flows: ["publish"], secrets: [], tools: [], types: [], skills: [] };
  for (const doc of ["---\n", "---\ngovernance:\n  ", "1. [[", "1. [[writer]]\n   on-fail: ", "1. [[writer]]\n   context: i"]) {
    const core = completionsAt(path, doc, doc.length, vocab)!;
    const ctx = new CompletionContext(EditorState.create({ doc }), doc.length, false);
    const cm = markdownCompletion(path, ctx, vocab)!;
    assert.equal(cm.filter, false);
    assert.equal(cm.from, core.from);
    assert.deepEqual(cm.options, core.items.map((i) => ({ label: i.label, detail: i.hint, apply: i.insert ?? i.label })));
  }
});

test("accepting a flow link leaves exactly two closing brackets", () => {
  const vocab: Vocabulary = { agents: ["writer"], flows: [], secrets: [], tools: [], types: [], skills: [] };
  for (const prefix of ["1. [[wr", "1. [[writer]]\n   on-fail: [[wr"]) {
    for (const suffix of ["", "]", "]]"]) {
      const doc = prefix + suffix + " — draft";
      const ctx = new CompletionContext(EditorState.create({ doc }), prefix.length, false);
      const cm = markdownCompletion("flows/publish.md", ctx, vocab)!;
      const item = cm.options.find((i) => i.label === "writer")!;
      assert.equal(doc.slice(0, cm.from) + item.apply + doc.slice(cm.to ?? ctx.pos), prefix.slice(0, -2) + "writer]] — draft");
    }
  }
  // The final bracket of a YAML list stays outside the inserted link.
  const prefix = "---\nafter: [ [[pu";
  for (const suffix of ["]", "]]", "]]]"]) {
    const ctx = new CompletionContext(EditorState.create({ doc: prefix + suffix }), prefix.length, false);
    const cm = markdownCompletion("flows/publish.md", ctx, { ...vocab, flows: ["publish"] })!;
    assert.equal(prefix.slice(0, cm.from) + cm.options[0].apply + suffix, "---\nafter: [ [[flow:publish]]]");
  }
});

test("an outstanding CodeMirror query resolves when the project names arrive", async () => {
  const empty: Vocabulary = { agents: [], flows: [], secrets: [], tools: [], types: [], skills: [] };
  const loaded = { ...empty, agents: ["writer"], models: [{ id: "from-gateway", hint: "" }] };
  for (const [doc, label] of [["1. [[", "writer"], ["---\nmodel: ", "from-gateway"]]) {
    const ctx = new CompletionContext(EditorState.create({ doc }), doc.length, false);
    const waiting = Promise.withResolvers<Vocabulary>();
    const result = projectCompletion("flows/f.md", ctx, empty, waiting.promise);
    waiting.resolve(loaded);
    assert.equal((await result)?.options[0].label, label);
    const cancelled = new CompletionContext(ctx.state, ctx.pos, false);
    Object.defineProperty(cancelled, "aborted", { get: () => true });
    assert.equal(await projectCompletion("flows/f.md", cancelled, empty, waiting.promise), null);
  }
});

test("Enter after the opening fence activates CodeMirror's completion menu", () => {
  const path = "flows/publish.md";
  const vocab: Vocabulary = { agents: [], flows: [], secrets: [], tools: [], types: [], skills: [] };
  let state = EditorState.create({
    doc: "---\n---", selection: { anchor: 3 },
    extensions: markdownExtensions((ctx) => markdownCompletion(path, ctx, vocab)),
  });
  assert.equal(completionStatus(state), null);
  assert.ok(insertNewlineAndIndent({ state, dispatch: (tr) => { state = tr.state; } }));
  assert.equal(state.doc.toString(), "---\n\n---");
  assert.equal(completionStatus(state), "pending", "the editor starts the field query without another keystroke");
});

test("accepting a completion replaces the token across the caret", () => {
  const vocab: Vocabulary = { agents: ["writer"], flows: ["publish"], secrets: ["TOKEN"], tools: [], types: [], skills: [] };
  for (const [marked, label, expected] of [
    ["1. [[wr|ter]] — draft", "writer", "1. [[writer]] — draft"],
    ["---\nafter: [ [[pu|sh]] ]", "flow:publish", "---\nafter: [ [[flow:publish]] ]"],
    ["---\nafter: [ [[pu|sh, next]", "flow:publish", "---\nafter: [ [[flow:publish]], next]"],
    ["---\ntrig|er: webhook", "trigger", "---\ntrigger: webhook"],
    ["Use ${TO|} now", "TOKEN", "Use ${TOKEN} now"],
    ["Use ${TO|EN} now", "TOKEN", "Use ${TOKEN} now"],
    ["1. [[writer]]\n   context: i|puts", "inputs", "1. [[writer]]\n   context: inputs"],
  ]) {
    const doc = marked.replace("|", "");
    const ctx = new CompletionContext(EditorState.create({ doc }), marked.indexOf("|"), false);
    const cm = markdownCompletion("flows/publish.md", ctx, vocab)!;
    const item = cm.options.find((i) => i.label === label)!;
    assert.equal(doc.slice(0, cm.from) + item.apply + doc.slice(cm.to ?? ctx.pos), expected);
  }
});

test("accepting a flow value replaces the scalar and preserves the YAML comment", () => {
  const vocab: Vocabulary = { agents: [], flows: [], secrets: [], tools: [], types: [], skills: [], models: [{ id: "bed-new-model", hint: "" }] };
  for (const [marked, label, expected] of [
    ["trigger:| manual", "manual", "trigger: manual"],
    ['schedule: |"*/5 * * * *" # keep', "0 * * * *", 'schedule: "0 * * * *" # keep'],
    ["schedule: '0 |4 * * *'  # keep", "0 * * * *", 'schedule: "0 * * * *"  # keep'],
    ["model: bed|rock:0 # keep", "bed-new-model", "model: bed-new-model # keep"],
  ]) {
    const doc = "---\n" + marked.replace("|", "") + "\n---";
    const ctx = new CompletionContext(EditorState.create({ doc }), 4 + marked.indexOf("|"), false);
    const cm = markdownCompletion("flows/f.md", ctx, vocab)!;
    const item = cm.options.find((i) => i.label === label)!;
    assert.equal(doc.slice(0, cm.from) + item.apply + doc.slice(cm.to), "---\n" + expected + "\n---");
  }
});

test("flow value suggestions respect the field and its parent", () => {
  const vocab: Vocabulary = { agents: ["writer"], flows: ["publish"], secrets: [], tools: [], types: [], skills: [] };
  const choices = (doc: string, path = "flows/publish.md") => markdownCompletion(path,
    new CompletionContext(EditorState.create({ doc }), doc.length, false), vocab)?.options.map((o) => o.label);
  for (const doc of [
    "---\nname: h", "---\nfilter:\n  trigger: ", "---\nprovider:\n  name: h",
    "---\ntools: [", "---\ndelegate: [[", "---\ntrigger: [[",
    "1. [[writer]]\n   trigger: ", "   context: ", "1. [[writer]]\n   schema:\n     context: ",
  ]) {
    assert.equal(choices(doc), undefined, doc);
  }
  assert.ok(choices("---\nprovider:\n  name: h", "AGENTS.md")?.includes("huggingface"));
  assert.ok(choices("---\nprovider:\n  fallback:\n    name: h", "AGENTS.md")?.includes("huggingface"));
  assert.ok(choices("Read: [[")?.includes("writer"));
  assert.ok(choices("---\ntrigger: ")?.includes("manual"));
  assert.ok(choices("1. [[writer]]\n   context: ")?.includes("inputs"));
});

test("the flow editor pairs quotes, parentheses and braces while core closes links", () => {
  const state = EditorState.create({ extensions: [closeBrackets(), markdownExtensions(() => null)] });
  for (const [open, close] of [["(", ")"], ["{", "}"], ["'", "'"], ['"', '"']]) {
    assert.equal(insertBracket(state, open)?.newDoc.toString(), open + close);
  }
  assert.equal(insertBracket(state, "["), null);
});

test("AGENTS.md uses schema fields and the scope's model catalogue in the editor", () => {
  const vocab: Vocabulary = { agents: [], flows: [], secrets: [], tools: [], types: [], skills: [], models: [{ id: "openai/gpt-5.5", hint: "" }] };
  const complete = (line: string) => {
    const content = `---\n${line}`;
    return completionsAt("AGENTS.md", content, content.length, vocab)?.items.map(({ label }) => label) ?? [];
  };
  assert.ok(complete("mo").includes("model"));
  assert.ok(complete("ef").includes("effort"));
  assert.deepEqual(complete("model: openai/"), ["openai/gpt-5.5"]);
  assert.ok(complete("effort: x").includes("xhigh"));
});

test("frontmatter model completions keep the supplied English family and catalogue hints", () => {
  const models = [
    { id: "sonnet", hint: "model family", family: true },
    { id: "openai/gpt-5.5", hint: "$1/$2 per MTok · plan credit", facts: { in: "$1", out: "$2", payer: "plan", state: "ok" } },
  ] as const;
  const vocab: Vocabulary = { agents: [], flows: [], secrets: [], tools: [], types: [], skills: [], models: [...models] };
  const content = "---\nmodel: ";
  for (const model of models) {
    const text = content + model.id;
    const completion = completionsAt("AGENTS.md", text, text.length, vocab)?.items.find(item => item.label === model.id);
    assert.equal(completion?.hint, model.hint);
  }
});
