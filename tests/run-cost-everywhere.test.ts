// A run's costUsd is one figure wherever the run is read (9 Dec 2026, a
// customer's report): the wait verdict said costUsd 0.1665 while the run's own
// answer had no costUsd at all, and beside a waived account's chargedUsd 0
// and coveredUsd 0 it read as null. costUsd is the token cost at the models'
// list prices (core runCost); chargedUsd and coveredUsd stay the bill.
//
//   node --import ./tests/register.mjs --test tests/run-cost-everywhere.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-cost-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_DEV_NO_AUTH = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_DATABASE_URL;

const { NextRequest } = await import("next/server");
type Ctx<P> = { params: Promise<P> };
const one = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/route.ts")) as unknown as { GET: (req: InstanceType<typeof NextRequest>, ctx: Ctx<{ workspace: string; runId: string }>) => Promise<Response> };
const list = (await import("../app/v1/workspaces/[workspace]/runs/route.ts")) as unknown as { GET: (req: InstanceType<typeof NextRequest>, ctx: Ctx<{ workspace: string }>) => Promise<Response> };
const { appendLedgerFile } = await import("@/platform/ledger");

const T = "acme", WS = "desk", RUN = "run-cost-waived";
const ws = path.join(DATA, T, "workspaces", WS);
fs.mkdirSync(path.join(ws, "runs"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
fs.writeFileSync(path.join(ws, "runs", `${RUN}.json`), JSON.stringify({ id: RUN, flow: "f", status: "completed", startedAt: ago(10 * 60_000), finishedAt: ago(9 * 60_000), steps: [
  { agent: "a", status: "completed", costUsd: 0.1, events: [], result: "ok" },
  { agent: "b", status: "completed", costUsd: 0.0665, events: [], result: "ok" },
] }));
// The account's charges are waived: the line is written at nothing, with the reason.
appendLedgerFile(T, [{ t: ago(8 * 60_000), kind: "run", usd: 0, split: { modelUsd: 0, computeUsd: 0, networkUsd: 0 }, waived: ["models", "compute", "network"], runId: RUN } as never]);

const headers = { "x-foldrun-tenant": T };
const getOne = async (q = "") => (await one.GET(new NextRequest(`http://x/v1/workspaces/${WS}/runs/${RUN}${q}`, { headers }), { params: Promise.resolve({ workspace: WS, runId: RUN }) })).json();

test("a waived run: the run's answer, its wait verdict and the runs list give the same costUsd; the bill stays at nothing", async () => {
  const record = await getOne();
  assert.equal(record.settled, true);
  assert.equal(record.chargedUsd, 0, "waived: charged nothing");
  assert.equal(record.coveredUsd, 0, "no plan paid it");
  assert.equal(typeof record.costUsd, "number", "the run's own answer carries costUsd");
  assert.ok(Math.abs(record.costUsd - 0.1665) < 1e-9, String(record.costUsd));
  const waited = await getOne("?wait=true&timeout=1");
  assert.equal(waited.costUsd, record.costUsd, "the wait verdict says the same");
  const rows = (await (await list.GET(new NextRequest(`http://x/v1/workspaces/${WS}/runs`, { headers }), { params: Promise.resolve({ workspace: WS }) })).json()).runs as { id: string; costUsd: number }[];
  assert.equal(rows.find((r) => r.id === RUN)!.costUsd, record.costUsd, "and so does the runs list");
});
