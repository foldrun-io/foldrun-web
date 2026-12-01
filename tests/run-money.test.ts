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
const route = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/route.ts")) as unknown as {
  GET: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string; runId: string }> }) => Promise<Response>;
};
const { appendLedgerFile } = await import("@/platform/ledger");

const T = "acme", WS = "desk", RUN = "run-money-1";
const ws = path.join(DATA, T, "workspaces", WS);
fs.mkdirSync(path.join(ws, "runs"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify({ id: RUN, flow: "f", status: "completed", startedAt: "2026-11-11T00:00:00Z", finishedAt: "2026-11-11T00:01:00Z", steps: [{ agent: "a", status: "completed", costUsd: 0.02, events: [], result: "ok" }] }));
const get = async () => (await route.GET(new NextRequest(`http://x/v1/workspaces/${WS}/runs/${RUN}`, { headers: { "x-foldrun-tenant": T } }), { params: Promise.resolve({ workspace: WS, runId: RUN }) })).json();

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
const getRun = async (id: string) => (await route.GET(new NextRequest(`http://x/v1/workspaces/${WS}/runs/${id}`, { headers: { "x-foldrun-tenant": T } }), { params: Promise.resolve({ workspace: WS, runId: id }) })).json();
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
