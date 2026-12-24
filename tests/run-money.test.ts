// FOL-157: a run's money on GET …/runs/<id> — the list-price estimate until
// the ledger settles it, then the charge, and which is final.
//
//   node --import ./tests/register.mjs --test tests/run-money.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-money-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DEV_NO_AUTH = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_DATABASE_URL;

const { NextRequest } = await import("next/server");
const route = (await import("../app/v1/projects/[workspace]/runs/[runId]/route.ts")) as unknown as {
  GET: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string; runId: string }> }) => Promise<Response>;
};
const { appendLedgerFile } = await import("@/platform/ledger");

const T = "acme", WS = "desk", RUN = "run-money-1";
const ws = path.join(DATA, T, "workspaces", WS);
fs.mkdirSync(path.join(ws, "runs"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify({ id: RUN, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: "2026-11-11T00:01:00Z", steps: [{ agent: "a", status: "completed", costUsd: 0.02, events: [], result: "ok" }] }));
const get = async () => (await route.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${RUN}`, { headers: { "x-foldrun-organization": T } }), { params: Promise.resolve({ workspace: WS, runId: RUN }) })).json();

test("the estimate until the ledger settles the run, then the charge — and which is final", async () => {
  const before = await get();
  assert.equal(before.chargedUsd, null);
  assert.equal(before.settled, false);
  assert.equal(typeof before.estimatedUsd, "number");
  appendLedgerFile(T, [{ t: new Date(Date.now() - 2 * 60_000).toISOString(), kind: "run", usd: -0.05, runId: RUN } as never]);
  const after = await get();
  assert.equal(after.settled, true);
  assert.equal(after.chargedUsd, 0.05);
  assert.equal(after.id, RUN, "the record is still all there");
});

// FOL-635: a run on foldrun's models was shown as charged nothing — its model
// calls settle into their own "usage" line, and a plan's part is coveredUsd.
const gwRun = (id: string, finishedAt: string) => fs.writeFileSync(path.join(ws, "runs", `${id}.json`), JSON.stringify({ id, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt, steps: [
  { agent: "a", status: "completed", costUsd: 0.02, supply: "foldrun", computeSecs: 10, events: [], result: "ok" },
  { agent: "b", status: "completed", costUsd: 0, computeSecs: 10, events: [], result: "ok" },
] }));
const getRun = async (id: string) => (await route.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${id}`, { headers: { "x-foldrun-organization": T } }), { params: Promise.resolve({ workspace: WS, runId: id }) })).json();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("a run's charge holds its model calls' line and what the plan covered, and settles only once they are in", async () => {
  const RUN2 = "run-money-2";
  gwRun(RUN2, ago(6 * 60_000));
  const mu = await import("@/platform/model-usage");
  const call = await mu.reserveCall({ tenant: T, runId: RUN2, provider: "anthropic", model: "claude-sonnet-5-5", kind: "run", estimateUsd: 0.02, priceVersion: 1 } as never, 10);
  appendLedgerFile(T, [{ t: ago(5 * 60_000), kind: "run", usd: 0, split: { modelUsd: 0, computeUsd: 0, networkUsd: 0, coveredUsd: 0.003 }, runId: RUN2 } as never]);
  const waiting = await getRun(RUN2);
  assert.equal(waiting.settled, false, "a run with a model call still to settle is not final");
  assert.equal(waiting.chargedUsd, null);
  assert.ok(waiting.estimatedUsd >= 0.02, "the estimate holds the gateway's tokens");
  // The settlement: the call gets its key, and its line is written.
  assert.equal(await mu.markSettled([(call as unknown as { id: string }).id], "model:test"), 1);
  appendLedgerFile(T, [{ t: ago(1_000), kind: "adjustment", reason: "usage", usd: 0, cost: 0.02, split: { modelUsd: 0, computeUsd: 0, networkUsd: 0, coveredUsd: 0.0212 }, runId: RUN2 } as never]);
  const after = await getRun(RUN2);
  assert.equal(after.settled, true);
  assert.equal(after.chargedUsd, 0.0242, "plan-covered compute + plan-covered model calls");
  assert.equal(after.coveredUsd, 0.0242, "all of it from the plan");
  const { runCharges, agentCharge } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", `${RUN2}.json`), "utf8"));
  const a = agentCharge(rec, "a", charges), b = agentCharge(rec, "b", charges);
  assert.ok(Math.abs(a + b - 0.0242) < 1e-9, `the agents' parts sum to the charge (${a} + ${b})`);
  assert.ok(a >= 0.0212 - 1e-9, "the model calls go to the agent that made them");
});

test("a usage line alone does not settle a run; its own line with nothing left to settle does", async () => {
  const RUN3 = "run-money-3";
  gwRun(RUN3, ago(40 * 60_000));
  appendLedgerFile(T, [{ t: ago(45 * 60_000), kind: "adjustment", reason: "usage", usd: -0.02, runId: RUN3 } as never]);
  assert.equal((await getRun(RUN3)).settled, false);
  appendLedgerFile(T, [{ t: ago(30 * 60_000), kind: "run", usd: -0.01, runId: RUN3 } as never]);
  const r = await getRun(RUN3);
  assert.equal(r.settled, true);
  assert.equal(r.chargedUsd, 0.03);
  assert.equal(r.coveredUsd, 0);
});

test("a run line under a minute old is not final yet", async () => {
  const RUN4 = "run-money-4";
  gwRun(RUN4, ago(10_000));
  appendLedgerFile(T, [{ t: ago(5_000), kind: "run", usd: -0.01, runId: RUN4 } as never]);
  const r = await getRun(RUN4);
  assert.equal(r.settled, false);
  assert.equal(r.chargedUsd, null);
});

test("a line just written for a run that ended long ago is as young: its age is when it landed, not the date it bears", async () => {
  gwRun("run-money-late", ago(40 * 60_000));
  appendLedgerFile(T, [{ t: ago(40 * 60_000), landedAt: ago(5_000), kind: "run", usd: -0.05, runId: "run-money-late" } as never]);
  assert.equal((await getRun("run-money-late")).settled, false);
  gwRun("run-money-landed", ago(40 * 60_000));
  appendLedgerFile(T, [{ t: ago(40 * 60_000), landedAt: ago(120_000), kind: "run", usd: -0.05, runId: "run-money-landed" } as never]);
  assert.equal((await getRun("run-money-landed")).settled, true);
});

// FOL-713 B3b-4 (amendment 27c): a step execution a change of the plan's
// credit booked on its own line (`run:<id>:exec:<executionId>`) is the run's
// own money, by the step and agent that ran it — never a model call's line
// split by gateway tokens, never left to no step.
test("a booked step execution's line is charged to the step and agent that ran it", async () => {
  const RUN5 = "run-money-5";
  fs.writeFileSync(path.join(ws, "runs", `${RUN5}.json`), JSON.stringify({ id: RUN5, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: ago(10 * 60_000), steps: [
    { agent: "a", status: "completed", costUsd: 0.01, computeSecs: 10, executionId: "x-a", executionsHere: ["x-a"], events: [], result: "ok" },
    { agent: "b", status: "completed", costUsd: 0.01, computeSecs: 10, executionId: "x-b", executionsHere: ["x-b"], events: [], result: "ok" },
  ] }));
  appendLedgerFile(T, [
    { t: ago(9 * 60_000), kind: "adjustment", reason: "usage", usd: -0.07, runId: RUN5, key: `run:${RUN5}:exec:x-a`, agents: { a: 0.07 } } as never,
    { t: ago(5 * 60_000), kind: "run", usd: -0.03, runId: RUN5, key: `run:${RUN5}`, agents: { b: 0.03 }, runTotalUsd: 0.1 } as never,
  ]);
  const r = await getRun(RUN5);
  assert.equal(r.settled, true);
  assert.equal(r.chargedUsd, 0.1, "the booked line and the final line");
  const { runCharges, agentCharge } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", `${RUN5}.json`), "utf8"));
  assert.ok(Math.abs(agentCharge(rec, "a", charges) - 0.07) < 1e-9, `a ran the booked execution (${agentCharge(rec, "a", charges)})`);
  assert.ok(Math.abs(agentCharge(rec, "b", charges) - 0.03) < 1e-9, `b is the final line's (${agentCharge(rec, "b", charges)})`);
  const steps = charges.stepsOf(rec);
  assert.ok(Math.abs((steps[0].chargedUsd ?? 0) - 0.07) < 1e-9, `step 1 carries its booked line (${steps[0].chargedUsd})`);
  assert.ok(Math.abs((steps[1].chargedUsd ?? 0) - 0.03) < 1e-9, `step 2 the run's own line (${steps[1].chargedUsd})`);
});

// Codex on B3b-4a r1: a loop step booked once and run again is weighed on the
// final line by what that line charges of it; a pot line's plan part is covered.
test("a step booked for one execution and charged on the final line for another is weighed by its unbooked rows; pot lines' plan draw is covered", async () => {
  const RUN6 = "run-money-6";
  const row = (execution: string, costUsd: number) => ({ n: 1, status: "completed", costUsd, tokens: null, computeSecs: 0, startedAt: "", finishedAt: "", execution });
  fs.writeFileSync(path.join(ws, "runs", `${RUN6}.json`), JSON.stringify({ id: RUN6, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: ago(10 * 60_000), steps: [
    { agent: "a", status: "completed", costUsd: 10, computeSecs: 0, executionRun: RUN6, executionId: "x-a2", executionsHere: ["x-a1", "x-a2"], tries: [row("x-a1", 9), row("x-a2", 1)], events: [], result: "ok" },
    { agent: "b", status: "completed", costUsd: 1, computeSecs: 0, executionRun: RUN6, executionId: "x-b", executionsHere: ["x-b"], tries: [row("x-b", 1)], events: [], result: "ok" },
  ] }));
  appendLedgerFile(T, [
    { t: ago(9 * 60_000), kind: "adjustment", reason: "usage", usd: -9, runId: RUN6, key: `run:${RUN6}:exec:x-a1`, agents: { a: 9 }, draw: { plan: 9, bought: 0 } } as never,
    { t: ago(5 * 60_000), kind: "run", usd: -2, runId: RUN6, key: `run:${RUN6}`, agents: { a: 1, b: 1 }, draw: { plan: 1.5, bought: 0.5 }, runTotalUsd: 11 } as never,
  ]);
  const r = await getRun(RUN6);
  assert.equal(r.chargedUsd, 11);
  assert.equal(r.coveredUsd, 10.5, "the plan's draw on both lines");
  const { runCharges } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", `${RUN6}.json`), "utf8"));
  const steps = charges.stepsOf(rec);
  const { agentCharge } = await import("@/server/run-charges");
  assert.ok(Math.abs(agentCharge(rec, "a", charges) + agentCharge(rec, "b", charges) - 11) < 1e-9, `the agents' parts are the charge (${agentCharge(rec, "a", charges)} + ${agentCharge(rec, "b", charges)})`);
  assert.ok(Math.abs((steps[0].chargedUsd ?? 0) - 10) < 1e-9, `step 1: its booked 9 and half the final line (${steps[0].chargedUsd})`);
  assert.ok(Math.abs((steps[1].chargedUsd ?? 0) - 1) < 1e-9, `step 2: the other half (${steps[1].chargedUsd})`);
});

// Codex on B3b-4a r3: a carried step that ran again here is weighed by its own fresh, unbooked rows.
test("a carried step that ran again here takes its part of the final line by its own unbooked rows", async () => {
  const RUN7 = "run-money-7";
  const row = (execution: string, costUsd: number) => ({ n: 1, status: "completed", costUsd, tokens: null, computeSecs: 0, startedAt: "", finishedAt: "", execution });
  fs.writeFileSync(path.join(ws, "runs", `${RUN7}.json`), JSON.stringify({ id: RUN7, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: ago(10 * 60_000), steps: [
    { agent: "a", status: "completed", costUsd: 15, computeSecs: 0, carriedFrom: "run-src", executionRun: RUN7, executionId: "x-a2", executionsHere: ["x-a1", "x-a2"], tries: [row("x-src", 5), row("x-a1", 9), row("x-a2", 1)], events: [], result: "ok" },
    { agent: "b", status: "completed", costUsd: 1, computeSecs: 0, executionRun: RUN7, executionId: "x-b", executionsHere: ["x-b"], tries: [row("x-b", 1)], events: [], result: "ok" },
  ] }));
  appendLedgerFile(T, [
    { t: ago(9 * 60_000), kind: "adjustment", reason: "usage", usd: -9, runId: RUN7, key: `run:${RUN7}:exec:x-a1`, agents: { a: 9 } } as never,
    { t: ago(5 * 60_000), kind: "run", usd: -2, runId: RUN7, key: `run:${RUN7}`, agents: { a: 1, b: 1 }, runTotalUsd: 11 } as never,
  ]);
  const { runCharges } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", `${RUN7}.json`), "utf8"));
  const steps = charges.stepsOf(rec);
  assert.ok(Math.abs((steps[0].chargedUsd ?? 0) - 10) < 1e-9, `step 1: 9 booked + 1 of the final line (${steps[0].chargedUsd})`);
  assert.ok(Math.abs((steps[1].chargedUsd ?? 0) - 1) < 1e-9, `step 2 (${steps[1].chargedUsd})`);
});

// Codex on B3b-4a r4: ownership by executionRun, with or without bookings.
test("a carried step untouched here takes nothing of the final line; one that ran again here takes its share", async () => {
  const row = (execution: string, costUsd: number) => ({ n: 1, status: "completed", costUsd, tokens: null, computeSecs: 0, startedAt: "", finishedAt: "", execution });
  const mk = (id: string, again: boolean) => {
    fs.writeFileSync(path.join(ws, "runs", `${id}.json`), JSON.stringify({ id, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: ago(10 * 60_000), steps: [
      again
        ? { agent: "a", status: "completed", costUsd: 10, computeSecs: 0, carriedFrom: "src", executionRun: id, executionId: "x-a", executionsHere: ["x-a"], tries: [row("x-src", 9), row("x-a", 1)], events: [], result: "ok" }
        : { agent: "a", status: "completed", costUsd: 9, computeSecs: 0, carriedFrom: "src", executionRun: "src", executionId: "x-src", executionsHere: ["x-src"], tries: [row("x-src", 9)], events: [], result: "ok" },
      { agent: "b", status: "completed", costUsd: 1, computeSecs: 0, executionRun: id, executionId: "x-b", executionsHere: ["x-b"], tries: [row("x-b", 1)], events: [], result: "ok" },
    ] }));
    appendLedgerFile(T, [{ t: ago(5 * 60_000), kind: "run", usd: again ? -2 : -1, runId: id, key: `run:${id}` } as never]);
  };
  mk("run-money-8", false);
  mk("run-money-9", true);
  const { runCharges } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const get = (id: string) => charges.stepsOf(JSON.parse(fs.readFileSync(path.join(ws, "runs", `${id}.json`), "utf8"))).map((x) => x.chargedUsd);
  assert.deepEqual(get("run-money-8"), [0, 1], "the untouched carried step ran elsewhere");
  assert.deepEqual(get("run-money-9"), [1, 1], "the step that ran again here takes its share");
});

test("dashboard list charges use the original ledger without exposing billing origin", async () => {
  const original = "prior-payer", moved = "moved-run", local = "local-run";
  const t = new Date(Date.now() - 120_000).toISOString();
  appendLedgerFile(original, [{ t, kind: "run", usd: -0.7, runId: moved } as never]);
  appendLedgerFile(T, [{ t, kind: "run", usd: -0.2, runId: local } as never]);
  const { runChargesFor } = await import("@/server/run-charges");
  const { runLite } = await import("@/server/run-lite");
  const { withoutPayer } = await import("@/server/run-links");
  const base = { flow: "f", workspace: WS, status: "completed" as const, startedAt: t, finishedAt: t, steps: [] };
  const records = [{ ...base, id: moved, billingOrigin: original }, { ...base, id: local }];
  const chargesFor = await runChargesFor(T, records);
  const shown = records.map((run) => runLite(withoutPayer(run), chargesFor(run)));
  assert.deepEqual(shown.map(({ costUsd, charged }) => [costUsd, charged]), [[0.7, true], [0.2, true]]);
  assert.doesNotMatch(JSON.stringify(shown), /prior-payer|billingOrigin/);
});

test("a run a subscription's credits paid in part: each agent's share is of the whole charge, once", async () => {
  const RUN_CREDITS = "run-money-credits";
  gwRun(RUN_CREDITS, ago(10 * 60_000));
  appendLedgerFile(T, [{ t: ago(5 * 60_000), kind: "run", usd: -1, runId: RUN_CREDITS, key: `run:${RUN_CREDITS}`, agents: { a: 1, b: 3 }, split: { modelUsd: 0, computeUsd: 1, networkUsd: 0, coveredUsd: 3, subPeriod: ago(86_400_000), covered: { modelUsd: 0, computeUsd: 3, networkUsd: 0 } } } as never]);
  const r = await getRun(RUN_CREDITS);
  assert.deepEqual([r.chargedUsd, r.coveredUsd], [4, 3]);
  const { runCharges, agentCharge } = await import("@/server/run-charges");
  const charges = await runCharges(T);
  const rec = JSON.parse(fs.readFileSync(path.join(ws, "runs", `${RUN_CREDITS}.json`), "utf8"));
  assert.deepEqual([agentCharge(rec, "a", charges), agentCharge(rec, "b", charges)], [1, 3]);
});

test("one wallet: what a renewed plan paid of a run is its part, not the wallet's, and the total stays", async () => {
  const id = "run-renewed", closes = "2026-11-10T00:00:00.000Z";
  gwRun(id, ago(10 * 60_000));
  appendLedgerFile(T, [
    { t: ago(9 * 60_000), kind: "run", usd: -0.3, runId: id, split: { awaits: { closes, usd: 0.2 } } } as never,
    { t: ago(5 * 60_000), kind: "adjustment", usd: 0.2, key: `renewal-paid:${T}`, receipt: { closes } } as never,
  ]);
  const { runCharges } = await import("@/server/run-charges");
  const c = await runCharges(T);
  assert.equal(c.usd.get(id), 0.3);
  assert.equal(c.covered.get(id), 0.2, "the plan's part");
});
