// The flow builder's spine: markdown → model (groups, routes, loops,
// rescues, validation, where a move may go), and the round trip every
// picker entry makes — markdown → spine → core's pattern edit → markdown →
// parse → spine — so what the spine shows after a write is what the entry
// promised. The edits themselves are core's, tested line by line in
// foldrun-core/tests/flow-patterns.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import matter from "gray-matter";
import { $t } from "@/i18n";
import { parseFlow, reorderFlowSteps, REMOVED_SETTINGS } from "../../foldrun-core/src/store.ts";
import { applyPatternEdit, editFrontmatterList, type PatternEdit } from "../../foldrun-core/src/flow-patterns.ts";
import { canvasSteps, planMove, groupsOf, removedSettingWarnings, teamProblems, stepChips, stepGates, type AgentTeam } from "../components/flow-canvas-model.ts";
import {
  buildSpine,
  gapBlocked,
  gapLabel,
  insertedIndex,
  loopWords,
  matchAgents,
  moveOptions,
  placeWords,
  routeSummary,
  agentSlug,
  entryMatches,
  pickerScroll,
  type SpineGroup,
} from "../components/flow-spine-model.ts";

const FLOW = `---
name: desk
trigger: schedule
schedule: "0 9 * * 1"   # Monday
---

Prose above the steps stays.

1. [[triage]] — sort the inbox
2. [[bugs]] — fix it
   case: BUG
2. [[docs]] — write it up
   case: DOCS
2. [[general]] — handle the rest
   else: true
3!. [[writer]] — draft the digest
4. [[reviewer]] — review it
   loop: 3
   until: APPROVED
5. [[publisher]] — one post per line
   each: lines
   max: 5
   on-fail: [[fixer]]
6. [[sender]] — send it
   ask: Which list?

Notes below the last step are prose.
`;

const parse = (raw: string) => parseFlow("desk.md", raw);

test("Checks points to lines with removed model and effort settings and explains how to migrate them", () => {
  const flow = parse("1. [[writer]] — draft\n   model: opus\n   effort: high\n2. [[checker]] — check\n   retry: {times: 1, model: opus}\n3. [[editor]] — edit\n   effort: low\n");
  const warnings = removedSettingWarnings(flow);
  assert.deepEqual(warnings.map(({ step, line, level }) => [step, line, level]), [[0, 1, "warn"], [2, 6, "warn"]]);
  assert.match(warnings[0].message, /writer.*model, effort/);
  assert.match(warnings[1].message, /editor.*\(effort\)/);
  assert.match(warnings[0].detail, /agent.*flow's defaults.*retry mapping/);
});

test("FlowSpine steps omit server-only symbols while Checks can still see removed settings", () => {
  const flow = parse("1. [[writer]] — draft\n   model: [haiku,]\n   effort: high\n   retry: {times: 2, model: opus}\n");
  const [step] = canvasSteps(flow.steps);
  assert.deepEqual(Object.getOwnPropertySymbols(step), []);
  assert.equal(step.instruction, "draft");
  assert.deepEqual(step.retryModels, ["opus"]);
  assert.ok(Object.hasOwn(flow.steps[0], REMOVED_SETTINGS));
  assert.match(removedSettingWarnings(flow)[0].message, /writer.*model, effort/);
});

const agent = (name: string, o: Partial<AgentTeam> = {}): AgentTeam => ({
  name,
  description: `${name} does things`,
  model: "default",
  effort: null,
  tools: [],
  consults: [],
  subagents: [],
  ...o,
});
const AGENTS: Record<string, AgentTeam> = Object.fromEntries(
  ["triage", "bugs", "docs", "general", "writer", "reviewer", "publisher", "fixer", "sender", "researcher", "editor"].map((n) => [n, agent(n)]),
);
AGENTS.writer = agent("writer", { subagents: ["researcher"], consults: ["editor"], tools: ["read", "ask"], model: "max" });


// ---------- markdown → spine ----------

const spineOf = (raw: string, agents = AGENTS, flows: string[] = ["digest"]) => buildSpine({ steps: parse(raw).steps, agents, flows });
const cardOf = (sp: SpineGroup[], agentName: string) => {
  const c = sp.flatMap((g) => g.cards).find((x) => x.step.agent === agentName);
  assert.ok(c, `no card for ${agentName}`);
  return c!;
};

test("spine: one numbered place per group, in order; parallel, route and single told apart", () => {
  const sp = spineOf(FLOW);
  assert.deepEqual(sp.map((g) => g.n), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(sp.map((g) => g.kind), ["single", "route", "single", "single", "single", "single"]);
  assert.equal(sp[1].label, "2 · bugs, docs, general");
  assert.equal(cardOf(sp, "docs").label, "2 · docs");
  const par = spineOf("1. [[writer]]\n1. [[editor]]\n2. [[sender]]\n");
  assert.equal(par[0].kind, "parallel");
  assert.equal(par[0].cards.length, 2);
});

test("spine: route exits carry their outcome; loop spans the group before; rescue hangs under its card", () => {
  const sp = spineOf(FLOW);
  assert.deepEqual(sp[1].cards.map((c) => c.route), [{ kind: "case", value: "BUG" }, { kind: "case", value: "DOCS" }, { kind: "else" }]);
  assert.deepEqual(routeSummary(sp[1]), { condition: "BUG", first: "2 · bugs", count: 3 });
  assert.deepEqual(sp[3].loop, { index: 5, times: 3, until: "APPROVED", from: 3, to: 4 });
  assert.equal(loopWords(sp, 3), "Repeats 3 · writer → 4 · reviewer until APPROVED, at most 3 times");
  assert.deepEqual(cardOf(sp, "publisher").rescuer, { name: "fixer", missing: false });
  // Routes and loops hold what they connect in place.
  assert.ok(sp[0].locked && sp[1].locked && sp[2].locked && sp[3].locked);
  assert.equal(sp[4].locked, null);
  assert.deepEqual(cardOf(sp, "writer").gates.map((g) => g.label), ["needs approval"]);
  const send = cardOf(sp, "sender");
  assert.deepEqual(send.gates.map((g) => `${g.kind}:${g.label}`), ["ask:asks: Which list?"]);
  assert.deepEqual(send.chips, []);
  // The team is the agent's own: on the card's data, never drawn.
  assert.deepEqual(cardOf(sp, "writer").agent?.subagents, ["researcher"]);
});

test("spine: validation — missing agent, sub-agent without description or not here, prose verify", () => {
  const raw = "1. [[ghost]] — boo\n2. [[lead]] — lead\n   verify: the reply names every source it used\n";
  const agents = {
    lead: agent("lead", { subagents: ["quiet", "nobody", "lead"], consults: ["gone"] }),
    quiet: agent("quiet", { description: "" }),
  };
  assert.deepEqual(
    teamProblems(agents.lead, agents).map((p) => p.message),
    [
      'subagents: "quiet" has no description — the model picks a sub-agent by it',
      'subagents: "nobody" is not an agent in this project',
      'subagents: "lead" is this agent itself',
      'agents: "gone" is not an agent in this project',
    ],
  );
  const sp = buildSpine({
    steps: parse(raw).steps,
    agents,
    flows: [],
    warnings: [
      { step: 0, message: "[[ghost]] is not an agent in this project" },
      { step: 1, message: "verify: reads as a sentence, so it will be run as a shell command" },
    ],
  });
  const [ghost] = sp[0].cards;
  const [lead] = sp[1].cards;
  assert.equal(ghost.missing, true);
  assert.equal(ghost.problems[0].level, "error");
  assert.equal(lead.problems.filter((p) => p.level === "error").length, 5);
  assert.ok(lead.problems.some((p) => /no description/.test(p.message)));
});

test("spine: a [[flow:x]] place says when x is missing", () => {
  const sp = buildSpine({ steps: parse("1. [[flow:digest]]\n2. [[flow:nope]]\n").steps, agents: {}, flows: ["digest"] });
  assert.equal(sp[0].cards[0].name, "flow:digest");
  assert.equal(sp[0].cards[0].missing, false);
  assert.equal(sp[1].cards[0].missing, true);
  assert.match(sp[1].cards[0].problems[0].message, /not a flow/);
});

test("chips: every compact option", () => {
  const f = parse("1. [[a]]\n2?. [[b]] — x\n   wait: 30m\n   verify: judge: fine\n   retry: {times: 2, model: anthropic/claude-haiku-4.5}\n   when: GO\n   delegate: [[a]], [[c]]\n   each: rows of ../../storage/x.csv\n   model: anthropic/claude-haiku-4.5\n   timeout: 15m\n3. [[c]]\n   wait: event\n   verify: npm test\n");
  assert.deepEqual(stepChips(f.steps[1]).map((c) => c.label), [
    "optional", "when: GO", "fan out: rows of ../../storage/x…", "check: judge", "retry ×2 · claude-haiku-4.5", "delegate → a, c", "timeout 15m",
  ]);
  assert.deepEqual(stepChips(f.steps[2]).map((c) => c.label), ["check: command"]);
  assert.deepEqual(stepGates(f.steps[1], null).map((g) => g.label), ["waits 30m"]);
  assert.deepEqual(stepGates(f.steps[2], null).map((g) => g.label), ["waits for an event"]);
});

// ---------- gaps, places, moving ----------

test("chips omit retries on calls to another flow", () => {
  const f = parse("1. [[flow:child]]\n   retry: {times: 2, model: opus, effort: high}\n");
  assert.equal(f.steps[0].retry, 2);
  assert.deepEqual(stepChips(f.steps[0]), []);
});

test("gaps: named for screen readers, and refused between a route or loop and what it reads", () => {
  const sp = spineOf(FLOW);
  assert.equal(gapLabel([], 0), "Add the first agent");
  assert.equal(gapLabel(sp, 0), "Insert before 1 · triage");
  assert.equal(gapLabel(sp, 3), "Insert after 3 · writer");
  assert.match(gapBlocked(sp, 1) ?? "", /route/);
  assert.match(gapBlocked(sp, 3) ?? "", /repeat/i);
  assert.equal(gapBlocked(sp, 0), null);
  assert.equal(gapBlocked(sp, 5), null);
  assert.equal(placeWords(sp, { kind: "gap", rail: 2 }), "After 2 · bugs, docs, general");
  assert.equal(placeWords(sp, { kind: "column", column: 4 }), "Alongside 5 · publisher");
});

test("moveOptions: every place with its new number; routes and loops stay put", () => {
  const steps = parse(FLOW).steps;
  const sp = spineOf(FLOW);
  // The publisher (5) may go before the sender: "Becomes 5 · publisher" is a no-op, so after 6.
  const opts = moveOptions(steps, sp, 6);
  const after6 = opts.find((o) => o.label === "Move after 6 · sender")!;
  assert.equal(after6.blocked, null);
  assert.equal(after6.preview, "Becomes 6 · publisher");
  const beside = opts.find((o) => o.label === "Run alongside 6 · sender")!;
  assert.equal(beside.preview, "Becomes 5 · publisher, alongside sender");
  // Into a route, or between a loop and what it repeats: refused, said why.
  assert.ok(opts.find((o) => o.label === "Run alongside 2 · bugs, docs, general")!.blocked);
  assert.ok(opts.find((o) => o.label === "Move after 3 · writer")!.blocked);
  // A card that a route or loop holds cannot move at all.
  assert.ok(moveOptions(steps, sp, 5).every((o) => o.blocked));
});

test("planMove: snaps to a valid arrangement, refuses what cannot run first, no-op is no-op", () => {
  const steps = parse(FLOW).steps;
  assert.deepEqual(planMove(steps, 0, { kind: "column", column: 0 }), { noop: true });
  const moved = planMove(steps, 4, { kind: "gap", rail: 1 });
  assert.ok("groups" in moved);
  if ("groups" in moved) assert.deepEqual(moved.groups, [[0], [4], [1, 2, 3], [5], [6], [7]]);
  const refused = planMove(steps, 1, { kind: "gap", rail: 0 });
  assert.ok("refused" in refused);
  if ("refused" in refused) assert.match(refused.refused, /cannot run first — case:/);
});

test("planMove round-trip: PATCH-groups markdown parses to the planned arrangement", () => {
  const steps = parse(FLOW).steps;
  const plan = planMove(steps, 7, { kind: "column", column: 3 });
  assert.ok("groups" in plan);
  if (!("groups" in plan)) return;
  const again = parse(reorderFlowSteps(FLOW, plan.groups)).steps;
  assert.deepEqual(groupsOf(again).map((g) => g.map((i) => again[i].agent)), plan.groups.map((g) => g.map((i) => steps[i].agent)));
});

test("pickers: agents by name then role, without a browse cap; entries by any word; new names slugged", () => {
  const list = Object.values(AGENTS);
  assert.equal(matchAgents(list, "").length, list.length);
  assert.deepEqual(matchAgents(list, "writ").map((a) => a.name), ["writer"]);
  assert.deepEqual(matchAgents([agent("x", { description: "drafts the weekly digest" })], "digest").map((a) => a.name), ["x"]);
  assert.ok(entryMatches("fan", "Run for each item", "", "fan-out each"));
  assert.ok(!entryMatches("loop", "Retry", "Try again after failure.", "retry"));
  assert.equal(agentSlug(" Weekly Writer! "), "weekly-writer");
});

// ---------- round trip: picker entry → edit → markdown → spine ----------

/** What a picker entry writes, applied as the server does, read back. */
function write(raw: string, edit: PatternEdit | PatternEdit[]) {
  let out = raw;
  for (const e of Array.isArray(edit) ? edit : [edit]) out = applyPatternEdit(out, e);
  return { out, after: spineOf(out) };
}

test("round trip: an agent at a gap is a new place there, and insertedIndex finds it", () => {
  const steps = parse(FLOW).steps;
  const { out, after } = write(FLOW, { op: "insert", target: "editor", at: { rail: 2 } });
  assert.equal(after.length, 7);
  assert.equal(cardOf(after, "editor").label, "3 · editor");
  assert.equal(parse(out).steps[insertedIndex(steps, { kind: "gap", rail: 2 })].agent, "editor");
  const first = write("", { op: "insert", target: "editor", at: { rail: 0 } });
  assert.equal(first.after[0].label, "1 · editor");
});

test("round trip: Add agent alongside joins that place; insertedIndex finds it", () => {
  const steps = parse(FLOW).steps;
  const { out, after } = write(FLOW, { op: "insert", target: "editor", at: { column: 4 } });
  assert.equal(after.length, 6);
  assert.equal(after[4].kind, "parallel");
  assert.equal(parse(out).steps[insertedIndex(steps, { kind: "column", column: 4 })].agent, "editor");
});

test("round trip: Run another flow is a subflow place", () => {
  const { after } = write(FLOW, { op: "insert", target: "digest", subflow: true, at: { rail: 6 } });
  assert.equal(after[6].cards[0].name, "flow:digest");
  assert.equal(after[6].cards[0].missing, false);
});

test("round trip: Route by outcome from a gap — a decider, then labelled exits", () => {
  const { after } = write("1. [[writer]]\n", { op: "router", router: "triage", rail: 1, cases: [{ value: "BUG", target: "bugs" }], else: "general" });
  assert.equal(after[1].label, "2 · triage");
  assert.equal(after[2].kind, "route");
  assert.deepEqual(after[2].cards.map((c) => [c.name, c.route]), [["bugs", { kind: "case", value: "BUG" }], ["general", { kind: "else" }]]);
});

test("round trip: Route by outcome from a card — its exits are the next place", () => {
  const { after } = write("1. [[triage]]\n2. [[writer]]\n", [
    { op: "insert", target: "bugs", at: { rail: 1 }, options: { case: "BUG" } },
    { op: "insert", target: "docs", at: { column: 1 }, options: { case: "DOCS" } },
    { op: "insert", target: "general", at: { column: 1 }, options: { else: "true" } },
  ]);
  assert.equal(after[1].kind, "route");
  assert.deepEqual(after[1].cards.map((c) => c.route?.kind === "case" ? c.route.value : "else"), ["BUG", "DOCS", "else"]);
  assert.equal(after[2].label, "3 · writer");
});

test("round trip: Run together from a gap makes one new place of several agents", () => {
  const { after } = write("1. [[writer]]\n", [
    { op: "insert", target: "researcher", at: { rail: 0 } },
    { op: "insert", target: "editor", at: { column: 0 } },
  ]);
  assert.equal(after[0].kind, "parallel");
  assert.deepEqual(after[0].cards.map((c) => c.name), ["researcher", "editor"]);
  assert.equal(after[1].label, "2 · writer");
});

for (const { approval, ask, writerGates, researcherGates } of [
  { approval: "writer", ask: "researcher", writerGates: ["approve", "wait"], researcherGates: ["ask"] },
  { approval: "researcher", ask: "writer", writerGates: ["ask", "wait"], researcherGates: ["approve"] },
]) {
  test(`round trip: Run for each item, behaviors, rescue show on the card with approval on ${approval}`, () => {
    const i = (raw: string, a: string) => cardOf(spineOf(raw), a).index;
    let { out: raw } = write("1. [[researcher]]\n", { op: "insert", target: "writer", at: { rail: 1 }, options: { each: "items", max: "4", parallel: "2" } });
    raw = applyPatternEdit(raw, { op: "options", step: i(raw, "writer"), set: { loop: "2", until: "DONE", verify: "judge: it is done" } });
    raw = applyPatternEdit(raw, { op: "approve", step: i(raw, approval), on: true });
    raw = applyPatternEdit(raw, { op: "options", step: i(raw, ask), set: { ask: "Which tone?" } });
    raw = applyPatternEdit(raw, { op: "options", step: i(raw, "writer"), set: { wait: "30m" } });
    raw = applyPatternEdit(raw, { op: "options", step: i(raw, "writer"), set: { "on-fail": "fixer" } });
    const sp = spineOf(raw);
    const w = cardOf(sp, "writer");
    assert.deepEqual(w.chips.map((x) => x.label), ["fan out: items ×4", "check: judge"]);
    assert.deepEqual(w.gates.map((g) => g.kind), writerGates);
    assert.deepEqual(cardOf(sp, "researcher").gates.map((g) => g.kind), researcherGates);
    assert.equal(loopWords(sp, 1), "Repeats 1 · researcher → 2 · writer until DONE, at most 2 times");
    assert.deepEqual(w.rescuer, { name: "fixer", missing: false });
  });
}

test("round trip: agent definition edits reach the card's data, never its drawing", () => {
  const md = "---\nname: writer # lead\ntools: [read]\n---\n\nWrite.\n";
  let file = editFrontmatterList(md, "subagents", "researcher", "add");
  file = editFrontmatterList(file, "agents", "editor", "add");
  file = editFrontmatterList(file, "tools", "ask", "add");
  const front = matter(file).data;
  const writer: AgentTeam = { ...AGENTS.writer, tools: front.tools, subagents: front.subagents, consults: front.agents };
  const sp = spineOf("1. [[writer]]\n", { ...AGENTS, writer });
  assert.deepEqual(cardOf(sp, "writer").agent?.subagents, ["researcher"]);
  assert.deepEqual(cardOf(sp, "writer").agent?.consults, ["editor"]);
  const removed = editFrontmatterList(file, "subagents", "researcher", "remove");
  assert.deepEqual(matter(removed).data.subagents, []);
  assert.equal(matter(removed).content, matter(md).content);
});

test("FOL-792: a card whose agent runs a hook that may ask carries the gate, naming the hooks; others do not", () => {
  const f = parse("---\ntrigger: manual\n---\n\n1. [[guarded]] — tidy the repo\n2. [[plain]] — report\n3. [[guarded]] — clean up\n   run: npm run clean\n4. [[edits]] — build\n   run: npm run build\n");
  const agents = {
    guarded: agent("guarded", { askingHooks: [{ name: "deletes", bash: true }, { name: "spend", bash: false }] }),
    plain: agent("plain", { askingHooks: [] }),
    edits: agent("edits", { askingHooks: [{ name: "edits", bash: false }] }),
  };
  const sp = buildSpine({ steps: f.steps, agents, flows: [] });
  const gatesOf = (i: number) => sp.flatMap((g) => g.cards).find((c) => c.index === i)!.gates;
  const hook = $t("components.flow-canvas-model.hookMayAsk");
  const badge = gatesOf(0).find((x) => x.label === hook);
  assert.ok(badge, "the guarded card shows it");
  assert.equal(badge!.kind, "hook");
  assert.match(badge!.title ?? "", /deletes, spend/);
  assert.ok(!gatesOf(1).some((x) => x.label === hook));
  const cmd = gatesOf(2).find((x) => x.label === hook);
  assert.ok(cmd);
  assert.match(cmd!.title ?? "", /deletes/);
  assert.doesNotMatch(cmd!.title ?? "", /spend/);
  assert.ok(!gatesOf(3).some((x) => x.label === hook));
});

test("FOL-794: a hook that may ask before the agent starts is its own gate, on a command's card too", () => {
  const f = parse("---\ntrigger: manual\n---\n\n1. [[held]] — send\n2. [[held]] — build\n   run: npm run build\n3. [[both]] — tidy\n");
  const start = { name: "sends", bash: false, on: "agent.before" };
  const agents = { held: agent("held", { askingHooks: [start] }), both: agent("both", { askingHooks: [start, { name: "deletes", bash: true, on: "tool.before" }] }) };
  const sp = buildSpine({ steps: f.steps, agents, flows: [] });
  const gatesOf = (i: number) => sp.flatMap((g) => g.cards).find((c) => c.index === i)!.gates;
  const hold = $t("components.flow-canvas-model.hookMayHoldStart"), call = $t("components.flow-canvas-model.hookMayAsk");
  for (const i of [0, 1]) assert.deepEqual(gatesOf(i).map((g) => g.label), [hold]);
  assert.match(gatesOf(0)[0].title ?? "", /sends/);
  assert.deepEqual(gatesOf(2).map((g) => g.label), [hold, call]);
  assert.doesNotMatch(gatesOf(2)[1].title ?? "", /sends/);
});

test("a picker scrolls only by what it lacks below its +, never the + under the top bar", () => {
  const room = { top: 72, bottom: 16 };
  const at = (anchorTop: number, picker: number, viewport = 1080) => pickerScroll({ anchorTop, anchorBottom: anchorTop + 28, viewport, picker, offset: 6, room });
  // Room enough below (a + at 600 on a 1080 screen, a 400px picker): no jump at all.
  assert.equal(at(600, 400), 0);
  // Just fits: 600 + 28 + 6 + 430 + 16 = 1080.
  assert.equal(at(600, 430), 0);
  // 20px short: scrolls 20, not to the top.
  assert.equal(at(600, 450), 20);
  // Far short, near the bottom: scrolls the shortfall (1000+28+6+512+16-1080 = 482).
  assert.equal(at(1000, 512), 482);
  // A short screen: never further than brings the + to the top bar (200 - 72).
  assert.equal(at(200, 512, 600), 128);
  // Already at the top bar: nothing to gain.
  assert.equal(at(60, 512, 600), 0);
});
