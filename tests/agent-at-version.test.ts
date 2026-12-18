import { projectResponseNames } from "../server/project-response-names.ts";
// The 2026-12-14 VersionChange: no "step" in the API. Today's answers say
// `agents` and `at` (server/public-names.ts); a caller pinned earlier gets
// `steps` and `step` back, as the CLI (pinned 2026-10-01) reads them.
//
//   node --import ./tests/register.mjs --test tests/agent-at-version.test.ts

import test from "node:test";
import assert from "node:assert/strict";
const { downgradeBody, VERSION_CHANGES, CURRENT_API_VERSION } = await import("../server/api-version.ts");
const P = await import("../server/public-names.ts");

const OLD = "2026-12-13";
const NOW = CURRENT_API_VERSION;
const NAMES_VERSION = "2026-12-14";

/** A run record as core stores it. */
const stored = () => ({
  id: "r1",
  flow: "daily",
  status: "awaiting-approval",
  rerunOf: { run: "r0", step: 2, instruction: "again" },
  steps: [
    { agent: "a", group: 1, status: "completed", reusedFrom: { run: "r0", step: 0, at: "2026-12-13T00:00:00Z" } },
    { agent: "b", group: 2, status: "awaiting-approval", budgetGate: { id: "bg-1", at: "2026-12-13T00:00:00Z", steps: 2, spentUsd: 1, ceilingUsd: 2 } },
  ],
});

test("a run record: today's names at the edge, the old ones for an older pin", () => {
  const ctx = { method: "GET", path: "/v1/projects/desk/runs/r1", status: 200 };
  const before = stored();
  const now = P.toPublic(ctx.method, ctx.path, before) as Record<string, any>;
  assert.equal(now.steps, undefined);
  assert.equal(now.agents.length, 2);
  assert.deepEqual(now.rerunOf, { run: "r0", at: 2, instruction: "again" });
  assert.equal(now.agents[1].budgetGate.agents, 2);
  assert.equal(now.agents[1].budgetGate.steps, undefined);
  // reusedFrom: the source index is `at`, its time `time` (Codex r4).
  assert.deepEqual(now.agents[0].reusedFrom, { run: "r0", at: 0, time: "2026-12-13T00:00:00Z" });
  assert.deepEqual(before, stored(), "the record passed in is never changed");

  assert.deepEqual(downgradeBody(projectResponseNames(ctx.method, ctx.path, now), OLD, ctx), stored(), "a pin before 2026-12-14 gets the record as it was");
  assert.deepEqual(downgradeBody(now, NOW, ctx), now, "today's pin: today's names");
  assert.deepEqual(P.runFromPublic(now), stored(), "what the run page reads back");
});

test("a stream delta's agents are keyed by index, and renamed the same way", () => {
  const ctx = { method: "GET", path: "/v1/projects/desk/runs/r1/stream", status: 200 };
  const delta = { id: "r1", status: "running", steps: { "1": { agent: "b", budgetGate: { id: "g", steps: 3 }, events: [], from: 4 } } };
  const now = P.toPublic(ctx.method, ctx.path, delta) as Record<string, any>;
  assert.deepEqual(now.agents["1"].budgetGate, { id: "g", agents: 3 });
  assert.deepEqual(downgradeBody(now, OLD, ctx), delta);
});

test("starts, decisions and messages", () => {
  const start = { method: "POST", path: "/v1/projects/desk/flows/daily/run", status: 200 };
  assert.deepEqual(P.toPublic(start.method, start.path, { ok: true, runId: "r", steps: 3 }), { ok: true, runId: "r", agents: 3 });
  const waited = { ok: true, steps: [{ agent: "a", status: "completed" }] };
  for (const path of ["/v1/projects/desk/agents/x/run", "/v1/projects/desk/runs/r/rerun", "/v1/projects/desk/runs/r"]) {
    const ctx = { method: path.endsWith("/r") ? "GET" : "POST", path, status: 202 };
    const now = P.toPublic(ctx.method, path, waited);
    assert.deepEqual(now, { ok: true, agents: [{ agent: "a", status: "completed" }] }, path);
    assert.deepEqual(downgradeBody(now, OLD, ctx), waited, path);
  }
  for (const path of ["/v1/projects/desk/runs/r/approve", "/v1/approve/acct/desk/r", "/v1/inbound/event_example"]) {
    const now = P.toPublic("POST", path, { ok: true, decision: "approve", steps: [1] });
    assert.deepEqual(now, { ok: true, decision: "approve", at: [1] }, path);
    assert.deepEqual(downgradeBody(now, OLD, { method: "POST", path, status: 200 }), { ok: true, decision: "approve", steps: [1] }, path);
  }
  const msg = { method: "POST", path: "/v1/projects/desk/runs/r/message", status: 200 };
  assert.deepEqual(P.toPublic(msg.method, msg.path, { ok: true, step: 1, message: { at: "t" } }), { ok: true, at: 1, message: { at: "t" } });
  assert.deepEqual(downgradeBody({ ok: true, at: 1, message: { at: "t" } }, OLD, msg), { ok: true, step: 1, message: { at: "t" } }, "the message's own time stays `at`");
  assert.deepEqual(P.toPublic(msg.method, msg.path, { running: [{ step: 0, agent: "a" }] }), { running: [{ at: 0, agent: "a" }] });
});

test("account answers: approvals, compute, usage, insights, observe, schedule", () => {
  const approvals = { approvals: [{ runId: "r", step: 1, agent: "a", budget: { gate: "g", steps: 2 } }], questions: [{ id: "q", step: 0 }] };
  const a = { method: "GET", path: "/v1/approvals", status: 200 };
  const now = P.toPublic(a.method, a.path, approvals);
  assert.deepEqual(now, { approvals: [{ runId: "r", at: 1, agent: "a", budget: { gate: "g", agents: 2 } }], questions: [{ id: "q", at: 0 }] });
  assert.deepEqual(downgradeBody(now, OLD, a), approvals);

  const compute = {
    compute: { vcpu: 8, stepVcpu: 2, stepMemGiB: 4, stepDiskGiB: 20, stepDefault: ["stepVcpu", "stepMemGiB"] },
    inUse: { vcpu: 1, steps: 1 },
    workspaces: [{ workspace: "w", inUse: { steps: 1 } }],
    runs: [{ runId: "r", inUse: { steps: 1 } }],
    waiting: [{ runId: "r", step: 3, agent: "b" }],
  };
  const c = { method: "GET", path: "/v1/organization/usage/compute", status: 200 };
  const cn = P.toPublic(c.method, c.path, compute) as Record<string, any>;
  assert.deepEqual(cn.compute, { vcpu: 8, agentVcpu: 2, agentMemGiB: 4, agentDiskGiB: 20, agentDefault: ["agentVcpu", "agentMemGiB"] });
  assert.deepEqual([cn.inUse.agents, cn.workspaces[0].inUse.agents, cn.runs[0].inUse.agents, cn.waiting[0].at], [1, 1, 1, 3]);
  assert.deepEqual(downgradeBody(projectResponseNames(c.method, c.path, cn), OLD, c), compute);
  assert.deepEqual(P.fromPublic(c.method, c.path, cn), compute, "what the compute card reads back");

  const cases: [string, unknown, unknown][] = [
    ["/v1/organization/usage", { compute: { bySize: [{ size: "small", steps: 4 }] } }, { compute: { bySize: [{ size: "small", agents: 4 }] } }],
    ["/v1/insights", { insights: [{ agent: "a", steps: 2, evidence: [{ runId: "r", step: 1 }] }] }, { insights: [{ agent: "a", ran: 2, evidence: [{ runId: "r", at: 1 }] }] }],
    ["/v1/observe", { agents: [{ agent: "a", steps: 5 }] }, { agents: [{ agent: "a", ran: 5 }] }],
    ["/v1/projects/desk/observe", { steps: 9, agents: [{ agent: "a", steps: 5 }] }, { ran: 9, agents: [{ agent: "a", ran: 5 }] }],
    ["/v1/schedule", { scheduled: [{ flow: "f", steps: 3 }] }, { scheduled: [{ flow: "f", agents: 3 }] }],
    ["/v1/projects/desk", { name: "desk", agents: [{ name: "a" }], flows: [{ name: "f", steps: [{ agent: "a" }] }] }, { name: "desk", agents: [{ name: "a" }], flows: [{ name: "f", agents: [{ agent: "a" }] }] }],
    ["/v1/projects/desk/flows", { flows: [{ name: "f", steps: [] }] }, { flows: [{ name: "f", agents: [] }] }],
    ["/v1/projects/desk/hooks", { hooks: [], recent: [{ runId: "r", step: 2 }] }, { hooks: [], recent: [{ runId: "r", at: 2 }] }],
    ["/v1/projects/desk/runs", { runs: [{ id: "r", steps: [{ agent: "a" }] }], next: null }, { runs: [{ id: "r", agents: [{ agent: "a" }] }], next: null }],
    ["/v1/projects/desk/runs/r/compare", { comparison: { steps: [{ step: 1, agent: "a", changes: [] }] } }, { comparison: { agents: [{ at: 1, agent: "a", changes: [] }] } }],
  ];
  for (const [path, old, now2] of cases) {
    assert.deepEqual(P.toPublic("GET", path, old), now2, path);
    assert.deepEqual(downgradeBody(now2, OLD, { method: "GET", path, status: 200 }), old, path);
    assert.deepEqual(downgradeBody(now2, NOW, { method: "GET", path, status: 200 }), now2, path);
  }
  const patch = { method: "PATCH", path: "/v1/projects/desk/flows/daily", status: 200 };
  assert.deepEqual(P.toPublic(patch.method, patch.path, { ok: true, flow: { name: "daily", at: null, steps: [] } }), { ok: true, flow: { name: "daily", at: null, agents: [] } });
});

test("routes outside the table and the onboarding checklist keep their steps", () => {
  assert.deepEqual(P.toPublic("GET", "/v1/me/onboarding", { steps: [{ id: "x" }] }), { steps: [{ id: "x" }] });
  assert.deepEqual(downgradeBody({ steps: [1] }, OLD, { method: "GET", path: "/v1/organization/diagnostics/trace", status: 200 }), { steps: [1] });
});

test("one VersionChange for the public names, every route of the table", () => {
  assert.ok(CURRENT_API_VERSION >= NAMES_VERSION);
  const c = VERSION_CHANGES.find((x) => x.version === NAMES_VERSION)!;
  assert.ok(c, "a 2026-12-14 change");
  assert.equal(c.routes.length, P.PUBLIC_NAME_ROUTES.length);
  assert.equal(VERSION_CHANGES.filter((x) => x.version === NAMES_VERSION).length, 1);
});

test("a request's number in the flow: `at`, else the older `step`", () => {
  assert.equal(P.atOf({ at: 2 }), 2);
  assert.equal(P.atOf({ step: 3 }), 3);
  assert.equal(P.atOf({ at: 0, step: 3 }), 0, "at wins");
  assert.equal(P.atOf({}), undefined);
});

test("account usage: every bucket's count — totals, each project, its flows and agents, compute by size", () => {
  // The shape platform usage.ts accountUsage() answers, trimmed to what is renamed.
  const bucket = (runs: number, steps: number) => ({ runs, steps, tokenCostUsd: 0.5 });
  const stored = {
    tenant: "acme",
    totals: { ...bucket(3, 7), storageBytes: 10 },
    workspaces: [
      { workspace: "desk", ...bucket(3, 7), byFlow: { daily: bucket(2, 5), steps: bucket(1, 2) }, byAgent: { writer: bucket(3, 4), checker: bucket(1, 3) }, storage: { sourceBytes: 1, filesBytes: 2, runsBytes: 3 } },
    ],
    compute: { bySize: [{ size: "small", steps: 4 }] },
  };
  const ctx = { method: "GET", path: "/v1/organization/usage", status: 200 };
  const now = P.toPublic(ctx.method, ctx.path, structuredClone(stored)) as any;
  assert.deepEqual(now.totals, { runs: 3, agents: 7, tokenCostUsd: 0.5, storageBytes: 10 });
  assert.equal(now.workspaces[0].agents, 7);
  assert.equal(now.workspaces[0].steps, undefined);
  assert.deepEqual(now.workspaces[0].byFlow.daily, { runs: 2, agents: 5, tokenCostUsd: 0.5 });
  assert.deepEqual(now.workspaces[0].byFlow.steps, { runs: 1, agents: 2, tokenCostUsd: 0.5 }, "a flow named steps keeps its name; its count is renamed");
  assert.deepEqual(Object.values(now.workspaces[0].byAgent).map((b: any) => b.agents), [4, 3]);
  assert.equal(now.compute.bySize[0].agents, 4);
  assert.deepEqual(downgradeBody(projectResponseNames(ctx.method, ctx.path, now), OLD, ctx), stored, "a pin before 2026-12-14 gets every count as steps");
  assert.deepEqual(downgradeBody(now, NOW, ctx), now);
});

test("at and the older step: the same number is one place; two numbers are refused", () => {
  assert.equal(P.atConflict({ at: 1, step: 1 }), null);
  // Digits are an index only where the route reads digits (message, the events link).
  assert.equal(P.atConflict({ at: 1, step: "1" }, P.indexOrDigits), null);
  assert.match(P.atConflict({ at: 1, step: "1" })!, /not "1"/);
  assert.equal(P.atConflict({ at: 1 }), null);
  assert.equal(P.atConflict({ step: 2 }), null);
  assert.match(P.atConflict({ at: 0, step: 1 })!, /disagree/);
});

test("an answer from a server one release behind reads in today's names: approvals, compare (the dashboard's readers)", () => {
  const old = { approvals: [{ runId: "r", step: 2, agent: "a", budget: { gate: "g", steps: 1 } }, { runId: "r", step: 3, agent: "b" }], questions: [{ id: "q", step: 0 }] };
  const now = P.toPublic("GET", "/v1/approvals", old) as any;
  assert.deepEqual(now.approvals.map((g: any) => g.at), [2, 3]);
  assert.equal(now.approvals[0].budget.agents, 1);
  assert.equal(now.questions[0].at, 0);
  assert.deepEqual(P.toPublic("GET", "/v1/approvals", now), now, "today's answer is left as it is");

  const path = "/v1/projects/desk/runs/r%201/compare";
  const cmp = P.toPublic("GET", path, { comparison: { base: "b", steps: [{ step: 1, agent: "a", changes: [] }] }, chosen: "x" }) as any;
  assert.deepEqual(cmp.comparison.agents, [{ at: 1, agent: "a", changes: [] }]);
  assert.equal(cmp.comparison.steps, undefined);
  assert.deepEqual(P.toPublic("GET", path, cmp), cmp);
});

test("reusedFrom: the source index is at, the time it was kept is time; older pins and the run pages get the record back", () => {
  // The record core stores (store.ts StepRecord.reusedFrom), in a run, a runs list and a stream delta.
  const rec = () => ({ id: "r", steps: [{ agent: "a", reusedFrom: { run: "r0", step: 1, attempt: "t1", at: "2026-12-13T01:02:03Z" } }] });
  const one = { method: "GET", path: "/v1/projects/desk/runs/r", status: 200 };
  const now = P.toPublic(one.method, one.path, rec()) as any;
  assert.deepEqual(now.agents[0].reusedFrom, { run: "r0", at: 1, attempt: "t1", time: "2026-12-13T01:02:03Z" });
  assert.deepEqual(downgradeBody(now, OLD, one), rec());
  assert.deepEqual(P.runFromPublic(now), rec());

  const list = { method: "GET", path: "/v1/projects/desk/runs", status: 200 };
  const rows = P.toPublic(list.method, list.path, { runs: [rec()] }) as any;
  assert.deepEqual(rows.runs[0].agents[0].reusedFrom, { run: "r0", at: 1, attempt: "t1", time: "2026-12-13T01:02:03Z" });
  assert.deepEqual(downgradeBody(rows, OLD, list), { runs: [rec()] });

  const stream = { method: "GET", path: "/v1/projects/desk/runs/r/stream", status: 200 };
  const delta = { steps: { "0": { reusedFrom: { run: "r0", step: 0, at: "t" } } } };
  const d = P.toPublic(stream.method, stream.path, delta) as any;
  assert.deepEqual(d.agents["0"].reusedFrom, { run: "r0", at: 0, time: "t" });
  assert.deepEqual(downgradeBody(d, OLD, stream), delta);
});

test("a page that said no version: the old names beside today's, today's winning where both name a field", () => {
  const path = "/v1/approvals";
  const now = P.toPublic("GET", path, { approvals: [{ runId: "r", step: 2, agent: "a", budget: { gate: "g", steps: 1 } }], questions: [{ id: "q", step: 0 }] });
  const both = P.withOldNamesBeside("GET", path, now) as any;
  assert.equal(both.approvals[0].at, 2);
  assert.equal(both.approvals[0].step, 2, "an old banner still names its gate");
  assert.deepEqual(both.approvals[0].budget, { gate: "g", agents: 1, steps: 1 });
  assert.deepEqual(both.questions[0], { id: "q", at: 0, step: 0 });

  const run = P.toPublic("GET", "/v1/projects/desk/runs/r", { id: "r", steps: [{ agent: "a", reusedFrom: { run: "r0", step: 1, at: "t" } }] });
  const r = P.withOldNamesBeside("GET", "/v1/projects/desk/runs/r", run) as any;
  assert.equal(r.steps[0].agent, "a", "an old live-run page reads run.steps");
  assert.equal(r.agents[0].agent, "a");
  assert.deepEqual(r.agents[0].reusedFrom, { run: "r0", at: 1, time: "t" });
  assert.equal(r.steps[0].reusedFrom.step, 1);
  assert.equal((P.runFromPublic(r) as any).steps[0].agent, "a", "the new page reads it too");
  assert.deepEqual((P.toPublic("GET", path, both) as any).approvals[0].at, 2);
});
