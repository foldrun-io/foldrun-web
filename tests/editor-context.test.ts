// The editor's reading of a file: its kind from the path, its frontmatter as
// chips, the secrets it names.

import test from "node:test";
import assert from "node:assert/strict";
import { kindOf, chipsFor, secretRefs, crumbs, DOC_FOR } from "../components/editor-context-model.ts";

test("a path says what kind of thing it is", () => {
  assert.equal(kindOf("agents/writer/agent.md"), "agent");
  assert.equal(kindOf("agents/writer/skills/tone/SKILL.md"), "skill");
  assert.equal(kindOf("agents/writer/memory/lesson.md"), "memory");
  assert.equal(kindOf("flows/weekly.md"), "flow");
  assert.equal(kindOf("tools/sql/tool.md"), "tool");
  assert.equal(kindOf("tools/sql/run.py"), "tool");
  assert.equal(kindOf("knowledge/prices.md"), "knowledge");
  assert.equal(kindOf("evals/writer.md"), "eval");
  assert.equal(kindOf("state/cursor.json"), "state");
  assert.equal(kindOf("scripts/fetch.sh"), "script");
  assert.equal(kindOf("AGENTS.md"), "config");
  assert.equal(kindOf("README.md"), "other");
  assert.equal(DOC_FOR.tool, "tools");
});

test("frontmatter reads as chips", () => {
  assert.deepEqual(
    chipsFor("tool", { transport: "http", methods: ["POST"], base: "https://api.resend.com", timeout: 30 }).map((c) => c.label),
    ["http", "POST", "api.resend.com", "30s"],
  );
  assert.deepEqual(chipsFor("tool", { run: "run.py", args: { query: "x", files: "y" } }).map((c) => c.label), ["run run.py", "2 args"]);
  assert.deepEqual(chipsFor("agent", { model: "sonnet", tools: ["a", "b", "c"], agents: ["x"] }).map((c) => c.label), ["sonnet", "3 tools", "asks 1"]);
  const limited = chipsFor("agent", { model: "fast", limits: { "web.search": 40, calls: 300 } });
  assert.deepEqual(limited.map((c) => c.label), ["fast", "2 limits"]);
  assert.equal(limited[1].title, "each time the agent runs: web.search 40, calls 300");
  assert.deepEqual(chipsFor("flow", { trigger: "schedule", schedule: "0 5 * * 1", budget: 4 }).map((c) => c.label), ["schedule", "0 5 * * 1", "budget $4"]);
  assert.deepEqual(chipsFor("knowledge", { type: "Reference", status: "stable" }).map((c) => c.label), ["Reference", "stable"]);
  assert.deepEqual(chipsFor("other", { anything: 1 }), []);
});

test("the secrets a file names, once each, sorted", () => {
  assert.deepEqual(secretRefs("Authorization: Bearer ${RESEND_API_KEY}\nx: ${A_B}\ny: ${RESEND_API_KEY} ${lower}"), ["A_B", "RESEND_API_KEY"]);
});

test("breadcrumbs carry the folder prefix each one opens", () => {
  assert.deepEqual(crumbs("agents/writer/agent.md"), [
    { label: "agents", prefix: "agents" },
    { label: "writer", prefix: "agents/writer" },
    { label: "agent.md", prefix: "agents/writer/agent.md" },
  ]);
});

// A library file's path is relative to its shelf ("aweger/tool.md"); core
// reads its kind from the path, so without the shelf in front a tool, hook
// or skill was read as a knowledge note and offered a note's fields
// (owner, 13 Dec 2026). Every shelf gets its own list.
test("a library file is completed as its own kind, not as a note", async () => {
  const { completionsAt } = await import("../../foldrun-core/src/completions.ts");
  const { kindQualifiedPath } = await import("../components/editor-context-model.ts");
  const vocab = { docs: [], agents: [], flows: [], skills: [], tools: [], secrets: [], scripts: [], types: [] };
  const titleAt = (kind: string, rel: string) => completionsAt(kindQualifiedPath(rel, kind), "---\n\n---\nbody\n", 4, vocab)?.title ?? null;
  assert.equal(titleAt("tools", "aweger/tool.md"), "tool fields");
  assert.equal(titleAt("tools", "slugify.md"), "tool fields");
  assert.equal(titleAt("hooks", "guard/hook.md"), "hook fields");
  assert.equal(titleAt("skills", "plain-english/SKILL.md"), "skill fields");
  assert.equal(titleAt("knowledge", "legal.md"), "note fields");
  assert.equal(titleAt("memory", "lesson.md"), "note fields");
  // The bug itself: the bare shelf path reads as a note.
  assert.equal(completionsAt("aweger/tool.md", "---\n\n---\n", 4, vocab)?.title, "note fields");
  // Below the closing --- core offers nothing, so no list shows over the prose.
  assert.equal(completionsAt(kindQualifiedPath("aweger/tool.md", "tools"), "---\nname: a\n---\nbo", 18, vocab), null);
});

test("a project file's path already says its kind", async () => {
  const { kindQualifiedPath } = await import("../components/editor-context-model.ts");
  assert.equal(kindQualifiedPath("tools/x/tool.md"), "tools/x/tool.md");
  assert.equal(kindQualifiedPath("x/tool.md", "tools"), "tools/x/tool.md");
});

// The Files editor's tree names a library file with its shelf in front; the
// editor saves by the shelf path. Handed the tree's path, a save wrote
// library/tools/tools/aweger/tool.md.
test("the tree's library path becomes the shelf path the API takes", async () => {
  const { shelfPath } = await import("../components/editor-context-model.ts");
  assert.equal(shelfPath("tools/aweger/tool.md", "tools"), "aweger/tool.md");
  assert.equal(shelfPath("skills/tone/SKILL.md", "skills"), "tone/SKILL.md");
  assert.equal(shelfPath("tools/x/tool.md"), "tools/x/tool.md");
});

test("a tool's or hook's definition has no reading view; prose keeps one", async () => {
  const { isDefinitionFile } = await import("../components/editor-context-model.ts");
  assert.equal(isDefinitionFile("tools/aweger/tool.md"), true);
  assert.equal(isDefinitionFile("tools/slugify.md"), true);
  assert.equal(isDefinitionFile("hooks/guard/hook.md"), true);
  assert.equal(isDefinitionFile("tools/aweger/README.md"), false);
  assert.equal(isDefinitionFile("skills/tone/SKILL.md"), false);
  assert.equal(isDefinitionFile("knowledge/legal.md"), false);
  assert.equal(isDefinitionFile("agents/writer/agent.md"), false);
});
