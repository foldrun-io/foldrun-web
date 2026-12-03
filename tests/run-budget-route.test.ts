// FOL-669: a run's budget on the routes — `budget` on the flow run route
// (checked, on the run, compared on an idempotent retry against what was
// asked), and a budget gate answered through POST …/runs/<id>/approve by
// naming it (`gate`, `raise`), listed once per gate by GET /v1/approvals.
//
//   node --import ./tests/register.mjs --test tests/run-budget-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-budget-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
await (await import("./people-fixture.ts")).ensurePeople("acme", [{ email: "ana@acme.test" }]);
const ws = path.join(process.env.FOLDRUN_DATA, "acme", "workspaces", "desk");
fs.mkdirSync(path.join(ws, "agents", "w"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents", "w", "agent.md"), "---\nname: w\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows", "f.md"), "---\nname: f\ntrigger: manual\nbudget: 2\n---\n\n1. [[w]] Write.\n2. [[w]] Again.\n2. [[w]] And again.\n");

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { readRun, writeRun, listRunSummaries } = await import("@/lib/store");
const flowRun = await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts");
const approve = await import("../app/v1/workspaces/[workspace]/runs/[runId]/approve/route.ts");
const approvals = await import("../app/v1/approvals/route.ts");
const admin = (await createApiKey("acme", "admin", "ana@acme.test", undefined, "admin")).key;

const req = (url: string, body?: unknown, method = "POST") =>
  new NextRequest(url, { method, headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const start = (body: unknown) => flowRun.POST(req("https://app.example.test/v1/workspaces/desk/flows/f/run", body), { params: Promise.resolve({ workspace: "desk", flow: "f" }) });
const decide = (runId: string, body: unknown) => approve.POST(req(`https://app.example.test/v1/workspaces/desk/runs/${runId}/approve`, body), { params: Promise.resolve({ workspace: "desk", runId }) });

test("a budget it cannot take is a 400 and starts nothing", async () => {
  const before = listRunSummaries("acme", "desk").length;
  for (const bad of ["2", 0, 0.001, -1, 1e9, true]) {
    const r = await start({ test: true, budget: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match((await r.json()).error, /budget/);
  }
  assert.equal(listRunSummaries("acme", "desk").length, before);
});

test("a budget it takes is on the run (from: run, as asked) and in the answer; null is none", async () => {
  const r = await start({ test: true, budget: 0.5 });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.equal(body.budget, 0.5);
  const run = readRun("acme", "desk", body.runId)!;
  assert.equal(run.budgetUsd, 0.5);
  assert.equal(run.budgetFrom, "run");
  assert.equal(run.budgetAsked, 0.5);
  const none = await (await start({ test: true, budget: null })).json();
  assert.equal(readRun("acme", "desk", none.runId)!.budgetUsd, null);
  const flows = await (await start({ test: true })).json();
  assert.equal(readRun("acme", "desk", flows.runId)!.budgetUsd, undefined, "absent: the flow's, stamped when first driven");
  assert.equal(flows.budget, undefined);
});

test("a retried idempotencyKey is compared with the budget asked, not the budget a raise moved", async () => {
  const first = await (await start({ test: true, idempotencyKey: "k-669", budget: 1 })).json();
  // A raise at a gate moves budgetUsd; the retry still matches what was asked.
  const run = readRun("acme", "desk", first.runId)!;
  writeRun("acme", "desk", { ...run, budgetUsd: 5 });
  const same = await (await start({ test: true, idempotencyKey: "k-669", budget: 1 })).json();
  assert.equal(same.started, false);
  assert.equal(same.runId, first.runId);
  assert.equal((await start({ test: true, idempotencyKey: "k-669", budget: 5 })).status, 409);
  assert.equal((await start({ test: true, idempotencyKey: "k-669" })).status, 409, "absent is not the same as an amount");
});

/** A run parked at a budget gate over its second group, as the runner leaves one. */
function parkedAtBudget(creditsPerUsd?: number): { runId: string; gate: string } {
  const runId = `run-budget-${Math.random().toString(36).slice(2, 8)}`;
  const gate = `bg-test-${runId}`;
  const at = new Date().toISOString();
  const held = (instruction: string) => ({
    agent: "w", instruction, group: 2, optional: false, status: "awaiting-approval" as const,
    events: [{ t: at, type: "info" as const, text: "paused: the run has spent $2.40 of its $2.00 budget" }],
    budgetGate: { id: gate, at, spentUsd: 2.4, ceilingUsd: 2, steps: 2, ...(creditsPerUsd ? { creditsPerUsd } : {}) },
  });
  writeRun("acme", "desk", {
    id: runId, flow: "f", tags: [], status: "awaiting-approval", startedAt: at, finishedAt: null, budgetUsd: 2, budgetFrom: "flow",
    steps: [
      { agent: "w", instruction: "Write.", group: 1, optional: false, status: "completed", events: [], costUsd: 2.4 },
      held("Again."),
      held("And again."),
    ],
  } as never);
  return { runId, gate };
}

test("GET /v1/approvals lists a budget gate once for its group, with its figures", async () => {
  const { runId, gate } = parkedAtBudget();
  const r = await approvals.GET(req("https://app.example.test/v1/approvals", undefined, "GET"));
  const mine = (await r.json()).approvals.filter((a: { runId: string }) => a.runId === runId);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].budget, { gate, spentUsd: 2.4, ceilingUsd: 2, steps: 2 });
});

test("approve names the gate: raise continues every held step with more; a plain approve is refused while it waits", async () => {
  const { runId, gate } = parkedAtBudget();
  const plain = await decide(runId, { decision: "approve" });
  assert.equal(plain.status, 409);
  assert.match((await plain.json()).error, /budget gate/);
  assert.equal((await decide(runId, { decision: "approve", gate: "not a gate!" })).status, 400);
  assert.equal((await decide(runId, { decision: "approve", gate, raise: "3" })).status, 400);
  const ok = await decide(runId, { decision: "approve", gate, raise: 3 });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.deepEqual((await ok.json()).steps, [1, 2]);
  const run = readRun("acme", "desk", runId)!;
  assert.equal(run.budgetUsd, 5.4);
  for (const s of run.steps.slice(1)) {
    assert.equal(s.status, "pending");
    assert.equal(s.budgetGate?.raisedTo, 5.4);
    assert.equal(s.budgetGate?.by, "ana@acme.test");
    assert.equal(s.approvedAt, undefined);
  }
  assert.equal((await decide(runId, { decision: "approve", gate })).status, 409, "a stale answer");
});

test("reject at a budget gate stops the run: held steps skipped, the stop on the record", async () => {
  const { runId, gate } = parkedAtBudget();
  const r = await decide(runId, { decision: "reject", gate, reason: "too dear" });
  assert.equal(r.status, 200, await r.clone().text());
  const run = readRun("acme", "desk", runId)!;
  assert.equal(run.budgetStop?.by, "ana@acme.test");
  assert.deepEqual(run.steps.slice(1).map((s) => s.status), ["skipped", "skipped"]);
  assert.match(run.steps[1].events.at(-1)!.text, /^over budget — \$2\.40 spent of the run's \$2\.00 budget; stopped at the budget gate by a human: too dear/);
});

test("a gate opened with the console's credits rate carries it to the approvals list and its stop text", async () => {
  const { runId, gate } = parkedAtBudget(100);
  const listed = (await (await approvals.GET(req("https://app.example.test/v1/approvals", undefined, "GET"))).json()).approvals.find((a: { runId: string }) => a.runId === runId);
  assert.deepEqual(listed.budget, { gate, spentUsd: 2.4, ceilingUsd: 2, steps: 2, creditsPerUsd: 100 });
  assert.equal((await decide(runId, { decision: "reject", gate })).status, 200);
  assert.match(readRun("acme", "desk", runId)!.steps[1].events.at(-1)!.text, /^over budget — 240 credits spent of the run's 200 credits budget/);
});

test("the OpenAPI document lists budget on a flow start: what the CLI asks before it sends one (FOL-669)", async () => {
  const { openapiDocument } = await import("../server/openapi.ts");
  const doc = openapiDocument() as { paths: Record<string, { post?: { requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> } } }> };
  const props = doc.paths["/v1/workspaces/{workspace}/flows/{flow}/run"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties;
  assert.ok(props && "budget" in props, "the CLI refuses --budget on a platform whose document has no budget here");
});
