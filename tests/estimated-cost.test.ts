// A cost whose model is not in the price list says it is an estimate, beside
// the figure, wherever a page shows a step's, try's or eval's costUsd; a
// charged amount and a run's unsettled "≈" amount never do.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/estimated-cost.test.ts

import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runFromSummary, summarizeRun, type RunRecord } from "@/lib/store";

mock.module(import.meta.resolve("next/navigation.js"), { namedExports: { useRouter: () => ({}), usePathname: () => "/", useSearchParams: () => new URLSearchParams() } });
const { LiveRun } = await import("../app/dashboard/[workspace]/live-run.tsx");
const { RunTimeline } = await import("@/components/run-timeline");
const { ComparisonTable } = await import("../app/dashboard/[workspace]/evals/compare-panel.tsx");
const { nodeStats } = await import("@/components/graph-stats-model");
const { SHAPES } = await import("../server/openapi-shapes/workspace-a.ts");
const { Run } = await import("../server/openapi-shapes/kit.ts");

/** What a reader sees: the page's text, tags out. */
const text = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const step = (agent: string, costUsd: number, o: object = {}) => ({
  agent, instruction: "Do it.", group: 1, optional: false, status: "completed", result: "Done.", events: [], costUsd,
  tokens: { input: 1000, output: 100 }, startedAt: "2026-12-24T00:00:00Z", finishedAt: "2026-12-24T00:01:00Z", ...o,
});
const run = (...steps: object[]) => ({
  id: "run-1", workspace: "desk", flow: "daily", status: "completed", startedAt: "2026-12-24T00:00:00Z", finishedAt: "2026-12-24T00:01:00Z", summary: null, steps,
}) as unknown as RunRecord;
const page = (r: RunRecord, o: Partial<ComponentProps<typeof LiveRun>> = {}) =>
  text(renderToStaticMarkup(createElement(LiveRun, { workspace: "desk", tenant: "default", initial: r, ...o })));

test("an agent's cost on the run page is marked only when it is an estimate", () => {
  assert.match(page(run(step("a", 0.0123, { costEstimated: true }))), /\$0\.0123 estimated/);
  assert.doesNotMatch(page(run(step("a", 0.0123))), /estimated/);
  // The run's own sum counts as one when a part does.
  assert.match(page(run(step("a", 0.01, { costEstimated: true }), step("b", 0.02))), /\$0\.0300 estimated/);
});

test("a charged amount and an unsettled one are not marked", () => {
  const r = run(step("a", 0.0123, { costEstimated: true }));
  for (const [money, shown] of [[{ estimatedUsd: 0.5, chargedUsd: 0.4321 }, "charged $0.4321"], [{ estimatedUsd: 0.5678, chargedUsd: null }, "≈ $0.5678"]] as const) {
    const said = page(r, { stepMoney: [money] });
    assert.ok(said.includes(shown), said);
    assert.ok(!said.includes(`${shown} estimated`), said);
  }
});

test("of a lost browser pod's tries, only the one that is an estimate is marked", () => {
  const tries = [{ n: 1, status: "lost", image: "slim", costUsd: 0.004, costEstimated: true }, { n: 1, status: "completed", image: "full", costUsd: 0.006 }];
  const said = page(run(step("a", 0.01, { tries, status: "failed" })));
  assert.match(said, /slim · lost · \$0\.0040 estimated price → (#\d )?full · completed · \$0\.0060/);
  assert.doesNotMatch(said, /\$0\.0060 estimated/);
});

test("the timeline's total is marked", () => {
  const line = (r: RunRecord) => text(renderToStaticMarkup(createElement(RunTimeline, { run: r, now: 0 })));
  assert.match(line(run(step("a", 0.01, { costEstimated: true }), step("b", 0.02))), /\$0\.0300 estimated/);
  assert.doesNotMatch(line(run(step("b", 0.02))), /estimated/);
});

test("a comparison marks the setting whose model has no price", () => {
  const cfg = (label: string, o: object = {}) => ({ model: label, effort: null, agent: null, label, trials: 1, passed: 1, notRun: 0, rate: 1, costUsd: 0.5, judgeCostUsd: 0.1, avgCostUsd: 0.25, avgSecs: 2, runIds: [], ...o });
  const result = { eval: "e", target: { flow: null, agent: "a" }, judge: { model: "m", effort: null }, startedAt: "", finishedAt: "", repeat: 1, maxUsd: 5, spentUsd: 1, stopped: null, configs: [cfg("known"), cfg("new", { costEstimated: true })], cases: [] };
  const rows = renderToStaticMarkup(createElement(ComparisonTable, { workspace: "desk", tenant: "default", result: result as never })).split("<tr").slice(2).map(text);
  assert.doesNotMatch(rows[0]!, /estimated/);
  assert.equal(rows[1]!.match(/estimated/g)?.length, 2);
});

test("a week's spend on the graph is an estimate when a step's cost in it is", () => {
  const s = nodeStats([run(step("a", 0.01, { costEstimated: true }), step("b", 0.02))].map((r) => ({ ...r, workspace: "desk" })), Date.parse("2026-12-24T01:00:00Z"), 864e5);
  assert.equal(s["agent:desk:a"]?.costEstimated, true);
  assert.equal(s["agent:desk:b"]?.costEstimated, undefined);
  assert.equal(s["flow:desk:daily"]?.costEstimated, true);
});

test("a finished run read from the index keeps the mark on the graph", () => {
  const read = runFromSummary(summarizeRun(run(step("a", 0.01, { costEstimated: true }))));
  const s = nodeStats([{ ...read, workspace: "desk" }], Date.parse("2026-12-24T01:00:00Z"), 864e5);
  assert.equal(s["agent:desk:a"]?.costEstimated, true);
});

test("the API's shapes name costEstimated beside costUsd", () => {
  type S = { properties?: Record<string, S>; items?: S };
  const agent = (Run as S).properties!.agents!.items!;
  assert.ok(agent.properties!.costEstimated && agent.properties!.tries!.items!.properties!.costEstimated);
  assert.ok((Run as S).properties!.costEstimated, "the runs list's own figure");
  const missing: string[] = [];
  const walk = (s: unknown, at: string): void => {
    if (!s || typeof s !== "object") return;
    const p = (s as S).properties;
    if (p?.costUsd && !p.costEstimated) missing.push(at);
    for (const [k, v] of Object.entries(s)) walk(v, `${at}/${k}`);
  };
  for (const [k, v] of Object.entries(SHAPES)) if (k.includes("/evals")) walk(v, k);
  assert.deepEqual(missing, []);
});
