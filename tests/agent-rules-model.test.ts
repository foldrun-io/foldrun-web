// The rules panel's model against core's own parser and writer: a draft read
// from a line, changed, turned into edits, applied by core, read back — what
// the panel shows after Save is what it wrote, and clearing every rule gives
// back the line it started from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseFlow } from "../../foldrun-core/src/store.ts";
import { applyPatternEdit, RULE_OPTION_KEYS, type PatternEdit } from "../../foldrun-core/src/flow-patterns.ts";
import { draftOf, editsBetween, offersRetrySettings, optionsOf, BEHAVIORS, BEHAVIOR_SECTIONS, pickerBehaviors, canAddBehavior, behaviorsOf, behaviorSet, clearBehavior, seedBehavior, type RulesDraft } from "../components/agent-rules-model.ts";
import { placeLabel } from "../components/flow-canvas-model.ts";

const FLOW = `---
name: desk
trigger: manual
---

1. [[researcher]] — find three sources
2. [[writer]] — draft from what the researcher found
3. [[checker]] — check the draft
`;

const steps = (raw: string) => parseFlow("desk.md", raw).steps;
const apply = (raw: string, edits: PatternEdit[]) => edits.reduce((r, e) => applyPatternEdit(r, e), raw);

test("the panel only offers options the flow writer accepts", () => {
  const keys = Object.keys(optionsOf(draftOf(steps(FLOW)[1])));
  assert.deepEqual(keys.filter((key) => !RULE_OPTION_KEYS.includes(key)), []);
});

test("every rule written by the panel reads back the same, and clearing them restores the line", () => {
  const before = draftOf(steps(FLOW)[1]);
  const to: RulesDraft = {
    ...before,
    instruction: "draft it well",
    retryModel: "[sonnet, opus]", retryEffort: "high", output: true, schema: '{"type":"object"}',
    inputs: "workspace/storage/draft.csv", contextInputs: true,
    verifyKind: "judge", verify: "the draft cites every source",
    retry: "2", onFail: "checker", optional: true,
    whenKind: "marker", when: "READY", route: "case", caseValue: "DRAFT",
    loop: "2", until: "APPROVED", each: "rows", eachPath: "workspace/storage/draft.csv", max: "5", parallel: "2",
    delegate: ["checker"],
    approve: true, preview: "draft/*.md",
  };
  const written = apply(FLOW, editsBetween(1, before, to) as PatternEdit[]);
  const s = steps(written)[1];
  assert.equal(s.optional, true);
  assert.match(written, /^2\?\. \[\[writer\]\] — draft it well$/m);
  assert.match(written, /^ {3}approve: true$/m);
  assert.match(written, /^ {3}each: rows of workspace\/storage\/draft\.csv$/m);
  assert.match(written, /^ {3}verify: judge: the draft cites every source$/m);
  assert.match(written, /^ {3}on-fail: \[\[checker\]\]$/m);
  assert.match(written, /^ {3}delegate: \[\[checker\]\]$/m);
  assert.match(written, /retry: \{times: 2, model: \[sonnet, opus\], effort: high\}/);
  const back = draftOf(s);
  assert.deepEqual(optionsOf(back), optionsOf(to));
  assert.equal(back.instruction, "draft it well");
  assert.equal(back.approve, true);
  // Nothing changed → no edits.
  assert.deepEqual(editsBetween(1, back, back), []);
  // Clear everything: the file is the one it started from.
  const cleared = apply(written, editsBetween(1, back, before) as PatternEdit[]);
  assert.equal(cleared, FLOW);
});

test("approval and ask exclude each other and can replace each other in one save", () => {
  assert.equal(canAddBehavior("approve", ["ask"]), false);
  assert.equal(canAddBehavior("ask", ["approve"]), false);
  const before = draftOf(steps(FLOW)[1]);
  const ask = { ...before, ask: "Which tone?" };
  const approval = { ...before, approve: true, preview: "draft/*.md" };
  let written = FLOW;
  let from = before;
  for (const to of [ask, approval, ask, before]) {
    written = apply(written, editsBetween(1, from, to) as PatternEdit[]);
    from = draftOf(steps(written)[1]);
    assert.deepEqual(from, to);
  }
  assert.equal(written, FLOW);
});

test("retry model lists pasted from the Text editor round-trip YAML quotes", () => {
  const before = draftOf(steps(FLOW)[1]);
  const after = { ...before, retry: "3", retryModel: `[sonnet, "123", 'acme/custom']` };
  const written = apply(FLOW, editsBetween(1, before, after) as PatternEdit[]);
  const saved = steps(written)[1];
  assert.deepEqual(saved.retryModels, ["sonnet", "123", "acme/custom"]);
  assert.equal(optionsOf(draftOf(saved)).retry, optionsOf(after).retry);
});

test("a command, then reuse with inputs: none", () => {
  const d = draftOf(steps(FLOW)[2]);
  const withRun = apply(FLOW, editsBetween(2, d, { ...d, run: "test -s workspace/storage/draft.md" }) as PatternEdit[]);
  assert.match(withRun, /^ {3}run: test -s workspace\/storage\/draft\.md$/m);
  const r = draftOf(steps(withRun)[2]);
  const reuse = apply(withRun, editsBetween(2, r, { ...r, run: "", inputs: "none", reuse: true }) as PatternEdit[]);
  assert.match(reuse, /^ {3}inputs: none\n {3}reuse: true$/m);
  assert.doesNotMatch(reuse, /run:/);
});

test("behaviors: only the set ones are shown; adding seeds a valid value, removing clears it to nothing", () => {
  const d = draftOf(steps(FLOW)[1]);
  const before = behaviorsOf(d);
  const fan = seedBehavior(d, "each", ["researcher", "writer", "checker"], "writer");
  assert.equal(fan.draft.each, "lines");
  assert.ok(behaviorsOf(fan.draft).includes("each"));
  const rescue = seedBehavior(d, "onFail", ["researcher", "writer", "checker"], "writer");
  assert.notEqual(rescue.draft.onFail, "writer");
  const appr = seedBehavior(d, "approve", [], "writer");
  assert.equal(appr.draft.approve, true);
  // Every behavior set, then each cleared: back to what the line had.
  for (const b of BEHAVIORS) {
    if (b.id === "route") continue;
    const on = seedBehavior(d, b.id, ["checker"], "writer").draft;
    const off = clearBehavior(on, b.id);
    assert.equal(behaviorSet(off, b.id), false, b.id);
  }
  // Removing what a line had writes the option away.
  const had = draftOf(steps("1. [[a]] — x\n   retry: 2\n")[0]);
  assert.ok(behaviorsOf(had).includes("retry"));
  const edits = editsBetween(0, had, clearBehavior(had, "retry"));
  assert.deepEqual(edits, [{ op: "options", step: 0, set: { retry: null } }]);
  assert.deepEqual(before, behaviorsOf(draftOf(steps(FLOW)[1])));
});

test("place labels: number and name, a letter only for the same name in one group", () => {
  const flow = `---\nname: x\n---\n\n1. [[a]] — x\n2. [[b]] — y\n2. [[b]] — z\n2. [[c]] — w\n`;
  const s = steps(flow);
  assert.deepEqual(s.map((_, i) => placeLabel(s, i)), ["1 · a", "2a · b", "2b · b", "2 · c"]);
});

test("a when: is a CSV condition only as core reads one: the whole 'rows of <path>', any case", () => {
  const flow = (w: string) => `---\nname: x\n---\n\n1. [[a]] — x\n   when: ${w}\n`;
  const marker = draftOf(steps(flow("rows ready"))[0]);
  assert.equal(marker.whenKind, "marker");
  assert.equal(marker.when, "rows ready");
  const rows = draftOf(steps(flow("ROWS OF workspace/q.csv"))[0]);
  assert.equal(rows.whenKind, "rows");
  assert.equal(rows.when, "workspace/q.csv");
});

test("editing the retry count preserves YAML-sensitive model names and fallback lists", () => {
  for (const [model, names] of [
    ['"opus[1m]"', ["opus[1m]"]],
    ['[sonnet, "opus[1m]", "true"]', ["sonnet", "opus[1m]", "true"]],
  ] as const) {
    const raw = `1. [[writer]] — write\n   retry: {times: 1, model: ${model}}\n`;
    const before = draftOf(steps(raw)[0]);
    const after = steps(apply(raw, editsBetween(0, before, { ...before, retry: "3" })))[0];
    assert.equal(after.retry, 3);
    assert.deepEqual(after.retryModels, names);
    assert.equal(after.problems, undefined);
  }
});

test("a command card offers only the retry count and legacy subflow retry can be cleared", () => {
  const raw = "1. [[flow:child]]\n   retry: {times: 1, model: opus, effort: high}\n";
  const subflow = steps(raw)[0];
  const draft = draftOf(subflow);
  assert.equal(offersRetrySettings(subflow, draft.run), false);
  assert.equal(offersRetrySettings({ subflow: undefined }, "make test"), false);
  assert.equal(offersRetrySettings({ subflow: undefined }, ""), true);
  assert.equal(optionsOf(draft).retry, "1");
  const saved = steps(apply(raw, editsBetween(0, draft, clearBehavior(draft, "retry"))))[0];
  assert.equal(saved.retry, undefined);
  assert.equal(saved.retryModels, undefined);
  assert.equal(saved.retryEffort, undefined);
});

test("the behavior picker offers Retry for agents but not for subflow calls", () => {
  assert.ok(BEHAVIOR_SECTIONS.flatMap((section) => pickerBehaviors(section)).some(b => b.id === "retry"));
  const subflow = BEHAVIOR_SECTIONS.flatMap((section) => pickerBehaviors(section, true));
  assert.ok(subflow.some(b => b.id === "optional"));
  assert.ok(!subflow.some(b => b.id === "retry"));
});


test("the inspector uses project agents for rescue and delegation and a multiline schema field", () => {
  const inspector = readFileSync(new URL("../app/dashboard/[workspace]/flows/agent-rules.tsx", import.meta.url), "utf8");
  assert.match(inspector, /const others = agents\.filter\(a => a !== step\.agent\)/);
  assert.match(inspector, /\{others\.map\(/);
  assert.match(inspector, /<MultiSelect options=\{others\}/);
  const schema = inspector.slice(inspector.indexOf('data-rule="schema"'), inspector.indexOf("    reuse: ()"));
  assert.match(schema, /<SmartTextarea[\s\S]*flowOption="schema"[\s\S]*value=\{draft\.schema\}/);
  assert.doesNotMatch(schema, /<CompletingInput|draft\.schema\.includes/);
});
