import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyPatternEdit } from "@/lib/flow-patterns";
import { parseFlow } from "@/lib/store";
import { approvalEventConflict, MAX_PATTERN_PREVIEW_BYTES, MAX_PATTERN_ROWS, newPatternDraft, patternEditIssue, patternFocusIndex, patternPayload, patternPickerSections, patternShiftsInspector, routeSource } from "@/components/flow-pattern-model";
import { matchAgents, normalizePickerText, pickerRank, insertedIndex, buildSpine, gapBlocked, moveOptions } from "@/components/flow-spine-model";
import { previewPattern } from "@/app/dashboard/[workspace]/flows/pattern-preview";
import { MAX_EDITABLE_FILE } from "@/lib/paths";
import type { AgentTeam } from "@/components/flow-canvas-model";

test("gap pickers pin patterns regardless of agent count or position; alongside stays agents-only", () => {
  const raw = "1. [[scout]]\n2. [[writer]]\n";
  const steps = parseFlow("flow.md", raw).steps;
  for (const count of [0, 4, 30]) {
    const agents = Array.from({ length: count }, (_, i) => ({ name: `agent-${i}`, description: "Drafts" }) as AgentTeam);
    for (const rail of [0, 1, 2]) {
      assert.equal(insertedIndex(steps, { kind: "gap", rail }), rail);
      assert.deepEqual(patternPickerSections("initial", false, false), { agents: false, groups: [["route", "parallel", "review"]] });
      assert.equal(matchAgents(agents, "").length, count);
    }
  }
  assert.equal(patternPickerSections("all", false, false).groups.flat().length, 12);
  assert.equal(patternPickerSections("agents", true, false).groups.flat().length, 12);
  assert.deepEqual(patternPickerSections("initial", false, true), { agents: true, groups: [] });
});

test("exact names and aliases rank before prefixes and role matches across both languages", () => {
  assert.equal(normalizePickerText(" كي‌س ٣ و ۱۲ "), "کیس 3 و 12");
  assert.equal(pickerRank("ارزياب", "بازبینی", undefined, "review, ارزیاب"), 1);
  const agents = [
    { name: "writer-two", description: "" },
    { name: "editor", description: "Help the writer" },
    { name: "writer", description: "" },
    { name: "راهنما", description: "پاسخ‌گویی به ۳ درخواست" },
  ] as AgentTeam[];
  assert.deepEqual(matchAgents(agents, "writer").map((a) => a.name), ["writer", "writer-two", "editor"]);
  assert.equal(matchAgents(agents, "پاسخگويي به ٣")[0]?.name, "راهنما");
});

test("each sheet builds one core edit and previews valid Markdown", async () => {
  const raw = "1. [[scout]] — Sort incoming requests\n2. [[writer]] — Draft the answer\n";
  const steps = parseFlow("flow.md", raw).steps;
  const base = newPatternDraft(1, true);
  const writer = { target: "writer", instruction: "Draft the answer" };
  const editor = { target: "editor", instruction: "Check the sources" };
  const context = { preceding: routeSource([steps[0]]), eligible: [1], hasNext: true };
  const fallback = { ...context, eligible: [0] };
  const end = { ...context, eligible: [], hasNext: false };
  const cases = ["BUG", "QUESTION", "DOC", "OTHER"].map((value) => ({ value, target: "editor", instruction: "" }));
  const edits = [
    [patternPayload("route", 1, { ...base, cases }, context), /case: OTHER/],
    [patternPayload("parallel", 1, { ...base, slots: [writer, editor, writer] }, context), /2\. \[\[editor\]\]/],
    [patternPayload("each", 0, { ...base, primary: writer, source: "rows", path: "workspace/storage/leads.csv", max: "7", parallel: "2" }, end), /each: rows of workspace\/storage\/leads\.csv[\s\S]*max: 7[\s\S]*parallel: 2/],
    [patternPayload("review", 1, { ...base, primary: writer, secondary: editor }, context), /until: APPROVED[\s\S]*loop: 2/],
    [patternPayload("compare", 1, { ...base, slots: [writer, writer], secondary: editor, mode: "combine" }, context), /Combine the best parts/],
    [patternPayload("workers", 1, { ...base, primary: editor, roster: [writer], summary: { target: "scout", instruction: "" } }, context), /delegate: \[\[writer\]\][\s\S]*Summarize the chosen workers/],
    [patternPayload("fallback", 1, { ...base, primary: editor }, fallback), /on-fail: \[\[editor\]\]/],
    [patternPayload("approval", 1, base, context), /2!.*\[\[writer\]\]/],
    [patternPayload("ask", 2, { ...base, primary: editor, question: "Which source?" }, end), /ask: Which source\?/],
    [patternPayload("wait", 1, { ...base, wait: "event" }, context), /wait: event/],
    [patternPayload("subflow", 1, { ...base, flow: "digest" }, context), /\[\[flow:digest\]\]/],
    [patternPayload("command", 1, { ...base, primary: editor, command: "echo ok" }, context), /run: echo ok/],
  ] as const;
  for (const [edit, expected] of edits) {
    assert.ok(edit, String(expected));
    const text = applyPatternEdit(raw, edit);
    assert.match(text, expected);
    assert.deepEqual(await previewPattern(raw, edit), { text });
  }
  assert.equal(patternFocusIndex(edits[6][0]!, 1), 0);
  assert.ok(patternPayload("wait", 1, { ...base, wait: "event" }, { ...context, blocked: true }));
  assert.equal(patternPayload("route", 1, { ...base, cases }, { ...context, blocked: true }), null);
  assert.equal(patternPayload("each", 0, { ...base, primary: writer }, end), null);
  assert.equal(patternPayload("approval", 1, base, { ...context, eligible: [1, 2] }), null);
});

test("a parallel group can precede a route that does not read its result", async () => {
  const raw = "1. [[writer]]\n2. [[editor]]\n   else: true\n";
  const steps = parseFlow("flow.md", raw).steps;
  const spine = buildSpine({ steps, agents: {}, flows: [] });
  assert.equal(spine[1].kind, "route");
  assert.equal(gapBlocked(spine, 1), null);
  const edit = { op: "parallel", rail: 1, targets: [{ target: "scout" }, { target: "reviewer" }] } as const;
  const payload = { ...edit, targets: [...edit.targets] };
  assert.deepEqual(await previewPattern(raw, payload), { text: applyPatternEdit(raw, payload) });
  const dependent = raw.replace("else: true", "case: READY");
  assert.deepEqual(await previewPattern(dependent, payload), { reason: "invalidGap" });
  const independent = dependent.replace("2. [[editor]]", "2. [[decider]]\n   output: json\n3. [[editor]]");
  assert.ok("text" in await previewPattern(independent, payload));
});

test("Wait requires Event mode for an event wait", () => {
  const context = { preceding: false, eligible: [0], hasNext: true };
  const draft = { ...newPatternDraft(0, false), duration: " EvEnT " };
  assert.equal(patternPayload("wait", 0, draft, context), null);
  assert.deepEqual(patternPayload("wait", 0, { ...draft, wait: "event" }, context),
    { op: "gap", rail: 0, action: "wait", step: 0, wait: "event" });
  assert.match(sheetSource(), /invalidDuration/);
});

test("gaps before result-dependent else groups are blocked for insertion and moves", () => {
  const raw = "1. [[writer]]\n2. [[editor]]\n   else: true\n3. [[scout]]\n";
  for (const option of ["when: READY", "each: lines", "each: items", "when: ROWS"]) {
    const { steps } = parseFlow("flow.md", raw.replace("else: true", `else: true\n   ${option}`));
    const spine = buildSpine({ steps, agents: {}, flows: [] });
    const blocked = gapBlocked(spine, 1);
    assert.ok(blocked, option);
    const move = moveOptions(steps, spine, 2).find(({ target }) => target.kind === "gap" && target.rail === 1);
    assert.equal(move?.blocked, blocked);
  }
  for (const option of ["when: ROWS  OF storage/ready.csv", "each: rows of storage/ready.csv"]) {
    const { steps } = parseFlow("flow.md", raw.replace("else: true", `else: true\n   ${option}`));
    assert.equal(gapBlocked(buildSpine({ steps, agents: {}, flows: [] }), 1), null, option);
  }
});

test("approval preview names only the selected route branch", () => {
  assert.match(sheetSource(), /case "approval":[\s\S]*?next\?\.kind === "route"[\s\S]*?patternSheetWords.branchApproval\(\{ target \}\)/);
});

test("approval and event waits cannot be combined from either pattern", async () => {
  const event = "1. [[writer]]\n   wait: event\n";
  const approval = "1!. [[writer]]\n";
  const eventStep = parseFlow("flow.md", event).steps[0];
  const approvalStep = parseFlow("flow.md", approval).steps[0];
  const draft = newPatternDraft(0, false);
  const context = { preceding: false, eligible: [0], hasNext: true };
  const approvalConflict = approvalEventConflict("approval", "", eventStep);
  const waitConflict = approvalEventConflict("wait", "event", approvalStep);
  assert.equal(approvalConflict, true);
  assert.equal(waitConflict, true);
  assert.equal(patternPayload("approval", 0, draft, { ...context, gateConflict: approvalConflict }), null);
  assert.equal(patternPayload("wait", 0, { ...draft, wait: "event" }, { ...context, gateConflict: waitConflict }), null);
  assert.equal(approvalEventConflict("wait", "30m", approvalStep), false);
  assert.deepEqual(await previewPattern(event, { op: "gap", rail: 0, action: "approval", step: 0 }), { reason: "approvalEvent" });
  assert.deepEqual(await previewPattern(approval, { op: "gap", rail: 0, action: "wait", step: 0, wait: "EVENT" }), { reason: "approvalEvent" });
});

test("preview rejects edits outside the sheet and bounds its work on large flows", async () => {
  const edit = { op: "parallel", rail: 0, targets: [{ target: "writer" }, { target: "editor" }] };
  const raw = "1. [[writer]]\n".repeat(10_000);
  assert.deepEqual(await previewPattern(raw, edit), { skipped: true });
  assert.deepEqual(await previewPattern("", { ...edit, targets: Array(MAX_PATTERN_ROWS + 1).fill({ target: "writer" }) }), { reason: "invalid" });
  assert.deepEqual(await previewPattern("", { op: "paste", at: { rail: 0 }, text: raw }), { reason: "invalid" });
  assert.deepEqual(await previewPattern("", { op: "insert", at: { rail: 0 }, target: "writer", options: { each: "lines", run: "echo ok" } }), { reason: "invalid" });
  assert.ok("text" in await previewPattern("", { ...edit, targets: Array(MAX_PATTERN_ROWS).fill({ target: "writer" }) }));
});

test("large flows can still save valid route, parallel, fan-out, and subflow edits", async () => {
  const raw = Array.from({ length: 257 }, (_, i) => `${i + 1}. [[writer]]\n`).join("");
  const rail = 257;
  const edits = [
    { op: "router", rail, cases: [{ value: "READY", target: "editor" }] },
    { op: "parallel", rail, targets: [{ target: "writer" }, { target: "editor" }] },
    { op: "insert", at: { rail }, target: "writer", options: { each: "lines" } },
    { op: "insert", at: { rail }, target: "digest", subflow: true },
  ] satisfies Parameters<typeof applyPatternEdit>[1][];
  for (const edit of edits) {
    assert.deepEqual(await previewPattern(raw, edit), { skipped: true });
    assert.notEqual(applyPatternEdit(raw, edit), raw);
  }
  assert.match(sheetSource(), /const canSave = .+\(previewSkipped \|\|/);
});

test("command fields preserve pasted line breaks for validation, even without a Markdown preview", async () => {
  assert.match(sheetSource(), /<SmartTextarea[^\n]+flowOption="run"[^\n]+value=\{draft\.command\}[^\n]+set\("command", value\)/);
  for (const command of ["echo first\necho second", "echo first\r\necho second", "echo first\n"]) {
    const draft = { ...newPatternDraft(0, false), primary: { target: "writer", instruction: "" }, command };
    const edit = patternPayload("command", 0, draft, { preceding: false, eligible: [], hasNext: false });
    assert.ok(edit && "command" in edit);
    assert.equal(edit.command, command);
    for (const raw of ["", "1. [[writer]]\n".repeat(257)]) {
      assert.deepEqual(await previewPattern(raw, edit), { reason: "invalidCommand" });
    }
  }
});

test("preview returns actionable reasons for bad durations and questions on command steps", async () => {
  assert.deepEqual(await previewPattern("1. [[writer]]\n", { op: "gap", rail: 0, action: "wait", step: 0, wait: "a bit" }), { reason: "invalidDuration" });
  assert.deepEqual(await previewPattern("1. [[writer]]\n   run: echo ok\n", { op: "gap", rail: 0, action: "ask", step: 0, question: "Ready?" }), { reason: "askCommand" });
});

test("Wait validates durations even when the sheet skips the Markdown request", async () => {
  const raw = "1. [[writer]]\n\n" + "é".repeat(MAX_PATTERN_PREVIEW_BYTES / 2);
  const [step] = parseFlow("flow.md", raw).steps;
  const edit = { op: "gap", action: "wait", rail: 0, step: 0 } as const;
  for (const wait of ["0s", "soon", "9".repeat(400)]) {
    assert.equal(patternEditIssue({ ...edit, wait }, step), "invalidDuration", wait);
    assert.deepEqual(await previewPattern(raw, { ...edit, wait }), { reason: "invalidDuration" });
    assert.equal(patternEditIssue({ op: "gap", action: "wait", rail: 2, add: { target: "writer" }, wait }), "invalidDuration", wait);
  }
  for (const wait of ["90", "0.5 S", "30m", "31d", " EvEnT "]) {
    assert.equal(patternEditIssue({ ...edit, wait }, step), null, wait);
    assert.deepEqual(await previewPattern(raw, { ...edit, wait }), { skipped: true });
  }
});

test("skipping Markdown still validates the selected step", async () => {
  const raw = "1. [[writer]]\n   run: echo ok\n" + "2. [[editor]]\n".repeat(256);
  const edit = { op: "gap", rail: 0, action: "ask", step: 0, question: "Ready?" } as const;
  assert.deepEqual(await previewPattern(raw, edit), { reason: "askCommand" });
  assert.deepEqual(await previewPattern(raw, { ...edit, step: 1 }), { reason: "invalidGap" });
  assert.deepEqual(await previewPattern(raw.replace("run: echo ok", "wait: event"), edit), { reason: "askEvent" });
  assert.deepEqual(await previewPattern(raw.replace("1. [[writer]]\n   run: echo ok", "1!. [[writer]]"), edit),
    { reason: "approvalAsk" });
});

test("a preview over the byte budget still allows a multibyte flow to save", async () => {
  const edit = { op: "gap", action: "command", rail: 1, target: "editor", command: "echo ready" } as const;
  const fits = "1. [[writer]]\n\n" + "é".repeat(MAX_EDITABLE_FILE / 2 - 100) + "\n";
  assert.ok("text" in await previewPattern(fits, edit));
  for (const raw of [fits + "é".repeat(90), fits + "é".repeat(150)]) {
    const rewritten = applyPatternEdit(raw, edit);
    assert.ok(Buffer.byteLength(rewritten) > MAX_EDITABLE_FILE);
    assert.ok(rewritten.length < MAX_EDITABLE_FILE);
    assert.deepEqual(await previewPattern(raw, edit), { skipped: true });
  }
  assert.deepEqual(await previewPattern(fits.replace(/é+/u, "x".repeat(MAX_EDITABLE_FILE - 30)), edit), { reason: "previewTooLarge" });
});

test("only insertions at or before the inspected step need to close the inspector", () => {
  const edit = { op: "parallel", rail: 1, targets: [{ target: "writer" }, { target: "editor" }] } as const;
  const insertion = { ...edit, targets: [...edit.targets] };
  assert.equal(patternShiftsInspector(insertion, 2, 2), true);
  assert.equal(patternShiftsInspector(insertion, 2, 3), true);
  assert.equal(patternShiftsInspector(insertion, 2, 1), false);
  assert.equal(patternShiftsInspector(insertion, 2, null), false);
  assert.equal(patternShiftsInspector({ op: "gap", rail: 1, action: "approval", step: 2 }, 2, 2), false);
});

test("review sentences add a full stop when the criterion has no terminal punctuation", () => {
  const context = { preceding: false, eligible: [], hasNext: false };
  for (const [instruction, expected] of [
    ["Check whether the draft cites every source", /cites every source\. If it passes/],
    ["Does the draft cite every source?", /cite every source\? If it passes/],
  ] as const) {
    const draft = { ...newPatternDraft(0, false), primary: { target: "writer", instruction: "" }, secondary: { target: "editor", instruction } };
    const edit = patternPayload("review", 0, draft, context);
    assert.ok(edit);
    assert.match(applyPatternEdit("", edit), expected);
  }
});

const sheetSource = () => readFileSync(new URL("../app/dashboard/[workspace]/flows/pattern-sheet.tsx", import.meta.url), "utf8");
const spineSource = () => readFileSync(new URL("../app/dashboard/[workspace]/flows/flow-spine.tsx", import.meta.url), "utf8");

test("opening or cancelling a route keeps the inspector mounted until a successful save", () => {
  const spine = spineSource();
  const open = spine.split("const routeFrom =")[1].split("const pickerSections =")[0];
  assert.match(open, /openPattern\("route"/);
  assert.doesNotMatch(open, /select\(|setInspected\(|confirmDiscardRules\(/);
  assert.match(spine, /<Sheet open=\{!!inspector\} onOpenChange=\{\(o\) => !o && !pattern/);
  assert.match(spine, /onClose=\{\(\) => setPattern\(null\)\}/);
  const save = spine.split("const savePattern =")[1].split("const routeFrom =")[0];
  assert.match(save, /if \(!result\.ok\)[\s\S]*?throw new Error\(result.error\);[\s\S]*?if \(closeInspector\) \{[\s\S]*?setInspected\(null\)/);
});

test("a dirty inspector requires discard confirmation even for an in-place pattern", () => {
  const save = spineSource().split("const savePattern =")[1].split("const routeFrom =")[0];
  assert.match(save, /const dirty = rulesDirty.current;\s*const closeInspector = dirty \|\|/);
  assert.match(save, /if \(dirty \|\| shiftsInspector\) \{\s*const proceed = dirty \? await confirmDiscardRules\(\)/);
  assert.match(save, /if \(!proceed\) return "cancelled";[\s\S]*?await flowWrite/);
});

test("a failed preview offers to retry the same draft and validation errors do not", () => {
  const sheet = sheetSource();
  assert.match(sheet, /\(\) => \{ if \(!cancelled\) setChecked\(\{ raw, key, result: \{ reason: "previewFailed" \}/);
  assert.match(sheet, /const previewFailed = .*validation.reason === "previewFailed"/);
  assert.match(sheet, /\{previewFailed && <Button[\s\S]*?setChecked\(undefined\);\s*setPreviewAttempt\(\(attempt\) => attempt \+ 1\)/);
  assert.match(sheet, /\}, \[raw, key, previewAttempt, selectedStep\]\)/);
});

test("a confirmed optimistic agent is removed from the pending list before later refreshes", () => {
  const spine = spineSource();
  assert.match(spine, /pendingAgents = addedAgents\.filter\(\(name\) => !agentNames\.includes\(name\)\)/);
  assert.match(spine, /if \(pendingAgents.length !== addedAgents.length\) setAddedAgents\(pendingAgents\)/);
  assert.match(spine, /agents=\{\[\.\.\.new Set\(\[\.\.\.agentNames, \.\.\.pendingAgents\]\)/);
});

test("a stale save enables gap reconfirmation when refresh ends with identical text", () => {
  const sheet = sheetSource();
  assert.match(sheet, /\[refreshing, startRefresh\] = useTransition\(\)/);
  assert.match(sheet, /if \(result === "stale"\) \{\s*setConflict\(true\);\s*startRefresh\(\(\) => router.refresh\(\)\)/);
  assert.match(sheet, /stale = conflict \|\| accepted !== raw/);
  assert.match(sheet, /refreshing \?[\s\S]*setAccepted\(raw\);\s*setConflict\(false\)/);
});

test("the preview uses role labels until agents are selected", () => {
  const preview = sheetSource().split("function PatternPreview")[1];
  assert.doesNotMatch(preview, /\bpick\(\)/);
  for (const role of ["writer", "critic", "candidate", "judge", "coordinator", "worker"]) {
    assert.ok(preview.includes(`$t("workspace.flows-patterns.${role}"`), role);
  }
});

test("the agent creation button uses the kit link style and a plus icon", () => {
  const button = sheetSource().split('<Button type="button" variant="link"')[1]?.split("</Button>")[0] ?? "";
  assert.match(button, /setCreating/);
  assert.match(button, /<Plus aria-hidden[^\n]*newAgent/);
});

test("flow-step pickers use the runnable project agent list", () => {
  const graph = readFileSync(new URL("../app/dashboard/[workspace]/graph/flow-panel.tsx", import.meta.url), "utf8");
  assert.match(sheetSource(), /const names = agents\.map\(/);
  assert.match(graph, /\{agents\.map\(/);
  assert.doesNotMatch(sheetSource() + graph, /vocab\.agents/);
});

test("the expanded picker opens with a chevron back row and no repeated Patterns heading", () => {
  const spine = spineSource();
  const expanded = /if \(view === "all"\) return \[([\s\S]*?)\n    \];/.exec(spine)?.[1] ?? "";
  assert.match(expanded, /^\s*\{ key: "back"[\s\S]*flows-patterns\.fewer[\s\S]*view: "initial"[\s\S]*<ChevronLeft/);
  assert.doesNotMatch(expanded, /flows-patterns\.patterns/);
});
