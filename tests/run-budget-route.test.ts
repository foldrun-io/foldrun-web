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
const agentRun = await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts");
const rerun = await import("../app/v1/projects/[workspace]/runs/[runId]/rerun/route.ts");
const evalRun = await import("../app/v1/projects/[workspace]/evals/[evalName]/run/route.ts");
const { readRun, writeRun, listRunSummaries } = await import("@/lib/store");
const flowRun = await import("../app/v1/projects/[workspace]/flows/[flow]/run/route.ts");
const approve = await import("../app/v1/projects/[workspace]/runs/[runId]/approve/route.ts");
const approvals = await import("../app/v1/approvals/route.ts");
const admin = (await createApiKey("acme", "admin", "ana@acme.test", undefined, "admin")).key;

const req = (url: string, body?: unknown, method = "POST", pin?: string) =>
  new NextRequest(url, { method, headers: { authorization: `Bearer ${admin}`, "content-type": "application/json", ...(pin ? { "Foldrun-Version": pin } : {}) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const start = (body: unknown) => flowRun.POST(req("https://app.example.test/v1/projects/desk/flows/f/run", body), { params: Promise.resolve({ workspace: "desk", flow: "f" }) });
const decide = (runId: string, body: unknown) => approve.POST(req(`https://app.example.test/v1/projects/desk/runs/${runId}/approve`, body), { params: Promise.resolve({ workspace: "desk", runId }) });

test("a budget it cannot take is a 400 and starts nothing", async () => {
  const before = listRunSummaries("acme", "desk").length;
  for (const bad of ["2", 0, 0.001, -1, 1e9, true, 2.01, null]) {
    const r = await start({ test: true, budget: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match((await r.json()).error, /budget/);
  }
  assert.equal(listRunSummaries("acme", "desk").length, before);
});

test("a budget it takes is on the run (from: run, as asked) and in the answer", async () => {
  const r = await start({ test: true, budget: 0.5 });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.equal(body.budget, 0.5);
  const run = readRun("acme", "desk", body.runId)!;
  assert.equal(run.budgetUsd, 0.5);
  assert.equal(run.budgetFrom, "run");
  assert.equal(run.budgetAsked, 0.5);
  const flows = await (await start({ test: true })).json();
  assert.equal(readRun("acme", "desk", flows.runId)!.budgetUsd, 2, "absent: the flow ceiling is pinned at launch");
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
  assert.deepEqual(mine[0].budget, { gate, spentUsd: 2.4, ceilingUsd: 2, agents: 2 });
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
  assert.deepEqual((await ok.json()).at, [1, 2]);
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
  assert.deepEqual(listed.budget, { gate, spentUsd: 2.4, ceilingUsd: 2, agents: 2, creditsPerUsd: 100 });
  assert.equal((await decide(runId, { decision: "reject", gate })).status, 200);
  assert.match(readRun("acme", "desk", runId)!.steps[1].events.at(-1)!.text, /^over budget — 240 credits spent of the run's 200 credits budget/);
});

test("the OpenAPI document lists budget on a flow start: what the CLI asks before it sends one (FOL-669)", async () => {
  const { openapiDocument } = await import("../server/openapi.ts");
  const doc = openapiDocument() as { paths: Record<string, { post?: { requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> } } }> };
  const props = doc.paths["/v1/projects/{workspace}/flows/{flow}/run"]?.post?.requestBody?.content?.["application/json"]?.schema?.properties;
  assert.ok(props && "budget" in props, "the CLI refuses --budget on a platform whose document has no budget here");
});

test("flow and agent doors enforce each launch cap, including removal", async () => {
  const projectFile = path.join(ws, "AGENTS.md");
  const agentFile = path.join(ws, "agents", "w", "agent.md");
  const projectBefore = fs.readFileSync(projectFile, "utf8");
  const agentBefore = fs.readFileSync(agentFile, "utf8");
  fs.writeFileSync(projectFile, "---\nname: desk\nlimits: {calls: 8}\nmax_turns: 9\ntimeout: 20s\nsize: large\ncompute: {vcpu: 4}\nnetwork: {level: none, allow: [one.example.test, two.example.test]}\n---\n");
  fs.writeFileSync(agentFile, "---\nname: w\nbudget: 3\n---\nWrite.\n");
  process.env.FOLDRUN_HELD_RUNS = "1";
  const previousIsolation = process.env.FOLDRUN_RUN_ISOLATION;
  process.env.FOLDRUN_RUN_ISOLATION = "k8s";
  const agent = (body: unknown) => agentRun.POST(
    req("https://app.example.test/v1/projects/desk/agents/w/run", body),
    { params: Promise.resolve({ workspace: "desk", agent: "w" }) },
  );
  try {
    for (const send of [start, agent]) {
      const caps = { limits: { calls: 5 }, max_turns: 6, timeout: "15s", size: "small", compute: { vcpu: 2 } };
      const accepted = await send({ test: true, caps, allowedHosts: ["one.example.test"], budget: 1 });
      assert.equal(accepted.status, 200, await accepted.clone().text());
      const run = readRun("acme", "desk", (await accepted.json()).runId)!;
      assert.deepEqual(run.runCaps, caps);
      assert.deepEqual(run.compute, { vcpu: 2 });
      assert.deepEqual(run.allowedHosts, ["one.example.test"]);
      assert.equal(run.budgetUsd, 1);
      const before = listRunSummaries("acme", "desk").length;
      for (const [key, high, ceiling] of [
        ["limits", { calls: 10 }, /8/], ["max_turns", 10, /9/], ["timeout", "30s", /20/],
        ["size", "heavy", /large/], ["compute", { vcpu: 5 }, /4/],
      ] as const) {
        for (const value of [high, null]) {
          const response = await send({ test: true, caps: { [key]: value } });
          assert.equal(response.status, 400, await response.clone().text());
          const text = await response.text();
          assert.match(text, new RegExp(key));
          assert.match(text, ceiling);
        }
      }
      for (const allowedHosts of [["outside.example.test"], null]) {
        const response = await send({ test: true, allowedHosts });
        assert.equal(response.status, 400, await response.clone().text());
        assert.match(await response.text(), /allowedHosts.*one\.example\.test/);
      }
      const removed = await send({ test: true, budget: null });
      assert.equal(removed.status, 400);
      assert.match(await removed.text(), /budget.*ceiling/);
      assert.equal(listRunSummaries("acme", "desk").length, before);
    }
  } finally {
    fs.writeFileSync(projectFile, projectBefore);
    fs.writeFileSync(agentFile, agentBefore);
    delete process.env.FOLDRUN_HELD_RUNS;
    if (previousIsolation === undefined) delete process.env.FOLDRUN_RUN_ISOLATION;
    else process.env.FOLDRUN_RUN_ISOLATION = previousIsolation;
  }
});

test("rerun inherits the launch caps and validates additional overrides", async () => {
  const original = await (await start({ test: true, budget: 1, caps: { max_turns: 7 } })).json();
  const run = readRun("acme", "desk", original.runId)!;
  writeRun("acme", "desk", { ...run, status: "completed", finishedAt: new Date().toISOString() });
  const send = (options: object) => rerun.POST(
    req(`https://app.example.test/v1/projects/desk/runs/${run.id}/rerun`, { at: 1, ...options }),
    { params: Promise.resolve({ workspace: "desk", runId: run.id }) },
  );
  for (const options of [{ budget: 1.5 }, { budget: null }, { caps: { max_turns: 8 } }, { caps: { max_turns: null } }]) {
    const err = await send(options);
    assert.equal(err.status, 400, await err.clone().text());
    assert.match(await err.text(), /ceiling/);
  }
  const lower = await send({ budget: 0.5, caps: { max_turns: 4 } });
  assert.equal(lower.status, 200, await lower.clone().text());
  const fresh = readRun("acme", "desk", (await lower.json()).runId)!;
  assert.equal(fresh.budgetUsd, 0.5);
  assert.deepEqual(fresh.runCaps, { max_turns: 4 });
});

test("eval refuses an unsafe override before claiming the async eval", async () => {
  const dir = path.join(ws, "evals");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "quality.md"), "---\nname: quality\nflow: f\n---\n\n## One\n\nTask: Write.\n\n- contains: output\n");
  for (const options of [{ budget: null }, { budget: 3 }, { caps: { timeout: null } }]) {
    const response = await evalRun.POST(
      req("https://app.example.test/v1/projects/desk/evals/quality/run", { async: true, ...options }),
      { params: Promise.resolve({ workspace: "desk", evalName: "quality" }) },
    );
    assert.equal(response.status, 400, await response.clone().text());
    assert.match(await response.text(), /ceiling/);
  }
});


test("older HTTP API pins keep their response format and cannot raise the ceiling", async () => {
  const url = "https://app.example.test/v1/projects/desk/flows/f/run";
  const ctx = { params: Promise.resolve({ workspace: "desk", flow: "f" }) };
  for (const budget of [null, 3]) {
    const response = await flowRun.POST(req(url, { budget }, "POST", "2026-10-01"), ctx);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /budget.*\$2\.00/);
  }
  const accepted = await flowRun.POST(req(url, { budget: 1 }, "POST", "2026-10-01"), ctx);
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).budget, 1);
});


test("a reused flow start key cannot disguise null caps as an omitted field", async () => {
  const fields = { test: true, idempotencyKey: "no-cap-removal" };
  assert.equal((await start(fields)).status, 200);
  const response = await start({ ...fields, caps: null });
  assert.equal(response.status, 400, await response.text());
});

test("flow and agent replays match the recorded options after an owner tightens both ceilings", async () => {
  const flowFile = path.join(ws, "flows/f.md");
  const agentFile = path.join(ws, "agents/w/agent.md");
  const flowBefore = fs.readFileSync(flowFile, "utf8");
  const agentBefore = fs.readFileSync(agentFile, "utf8");
  const flowOptions = { budget: 1, caps: { max_turns: 7 }, idempotencyKey: "replay-caps" };
  const agentOptions = { budget: 1, caps: { max_turns: 7 } };
  const agent = (body: unknown) => {
    const request = req("https://app.example.test/v1/projects/desk/agents/w/run", body);
    request.headers.set("Idempotency-Key", "agent-replay-caps");
    return agentRun.POST(request, { params: Promise.resolve({ workspace: "desk", agent: "w" }) });
  };
  const write = (budget: number, turns: number) => {
    const caps = `budget: ${budget}\nmax_turns: ${turns}\n`;
    fs.writeFileSync(flowFile, flowBefore.replace("budget: 2\n", caps));
    fs.writeFileSync(agentFile, agentBefore.replace("---\n", `---\n${caps}`));
  };
  try {
    write(2, 10);
    const original = await (await start(flowOptions)).json();
    assert.equal(original.launchCapsHeld, true);
    const originalAgent = await (await agent(agentOptions)).json();
    assert.equal(originalAgent.launchCapsHeld, true);
    write(0.5, 5);
    const retryAgent = await agent(agentOptions);
    assert.equal(retryAgent.status, 200, await retryAgent.clone().text());
    assert.equal((await retryAgent.json()).runId, originalAgent.runId);
    const retry = await start(flowOptions);
    assert.equal(retry.status, 200, await retry.clone().text());
    const body = await retry.json();
    assert.equal(body.runId, original.runId);
    assert.equal(body.launchCapsHeld, true);
    assert.equal((await start({ ...flowOptions, caps: { max_turns: 6 } })).status, 409);
    assert.equal((await start({ budget: 1, caps: flowOptions.caps })).status, 400);
  } finally {
    fs.writeFileSync(flowFile, flowBefore);
    fs.writeFileSync(agentFile, agentBefore);
  }
});

test("the tightened host restriction is versioned for both starts and applies to old pins", async () => {
  const { VERSION_CHANGES } = await import("../server/api-version.ts");
  const change = VERSION_CHANGES.find(c => c.version === "2026-12-23")!;
  assert.match(change.summary, /allowedHosts.*every pin/);
  const file = path.join(ws, "agents/w/agent.md");
  const previous = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, previous.replace("---\n", "---\nnetwork: none\n"));
  const oldHeld = process.env.FOLDRUN_HELD_RUNS;
  process.env.FOLDRUN_HELD_RUNS = "1";
  try {
    for (const [kind, handler] of [
      ["flows/f", (r: InstanceType<typeof NextRequest>) => flowRun.POST(r, { params: Promise.resolve({ workspace: "desk", flow: "f" }) })],
      ["agents/w", (r: InstanceType<typeof NextRequest>) => agentRun.POST(r, { params: Promise.resolve({ workspace: "desk", agent: "w" }) })],
    ] as const) {
      const apiPath = `/v1/projects/desk/${kind}/run`;
      assert.ok(change.routes.some(route => route.method === "POST" && route.path.test(apiPath)));
      const res = await handler(req(`https://app.example.test${apiPath}`, { allowedHosts: ["outside.example.test"] }, "POST", "2026-12-22"));
      assert.equal(res.status, 400, await res.clone().text());
      assert.equal((await res.json()).code, "cap_override");
    }
  } finally {
    fs.writeFileSync(file, previous);
    if (oldHeld === undefined) delete process.env.FOLDRUN_HELD_RUNS;
    else process.env.FOLDRUN_HELD_RUNS = oldHeld;
  }
});


test("agent launch overrides use the Idempotency-Key header instead of a recoverable request reservation", async () => {
  const url = "https://app.example.test/v1/projects/desk/agents/w/run";
  const params = Promise.resolve({ workspace: "desk", agent: "w" });
  const before = listRunSummaries("acme", "desk").length;
  for (const options of [{ budget: 1 }, { caps: { max_turns: 3 } }]) {
    const refusal = await agentRun.POST(req(url, { request: "reserve-caps", ...options }), { params });
    assert.equal(refusal.status, 400, await refusal.clone().text());
    assert.match(await refusal.text(), /Idempotency-Key/);
  }
  assert.equal(listRunSummaries("acme", "desk").length, before);

  const send = (caps: object) => {
    const request = req(url, { test: true, budget: 1, caps });
    request.headers.set("Idempotency-Key", "agent-held-launch");
    return agentRun.POST(request, { params });
  };
  const caps = { max_turns: 3 };
  const first = await send(caps);
  assert.equal(first.status, 200, await first.clone().text());
  const receipt = await first.json();
  assert.equal(receipt.launchCapsHeld, true);
  const retry = await send(caps);
  assert.equal((await retry.json()).runId, receipt.runId);
  assert.equal((await send({ max_turns: 4 })).status, 422);
  assert.equal(listRunSummaries("acme", "desk").length, before + 1);
});

test("a waited rerun confirms the launch caps and held hosts even when it is still queued", async () => {
  process.env.FOLDRUN_HELD_RUNS = "1";
  try {
    const first = await start({ test: true, allowedHosts: ["one.example.test"] });
    assert.equal(first.status, 200, await first.clone().text());
    const { runId } = await first.json();
    const run = readRun("acme", "desk", runId)!;
    writeRun("acme", "desk", { ...run, status: "completed", finishedAt: new Date().toISOString() });
    const res = await rerun.POST(
      req(`https://app.example.test/v1/projects/desk/runs/${runId}/rerun?wait=true&timeout=0.001`, { at: 1, caps: { max_turns: 3 } }),
      { params: Promise.resolve({ workspace: "desk", runId }) },
    );
    assert.equal(res.status, 202, await res.clone().text());
    const result = await res.json();
    assert.equal(result.launchCapsHeld, true);
    assert.deepEqual(result.allowedHosts, ["one.example.test"]);
  } finally {
    delete process.env.FOLDRUN_HELD_RUNS;
  }
});

test("a synchronous eval confirms the caps alongside the result", async (t) => {
  const { platform } = await import("@/lib/platform");
  const { driveRun } = await import("@/lib/runner");
  const enqueue = platform.enqueueFlowRun;
  t.mock.method(platform, "enqueueFlowRun", async (...args: Parameters<typeof enqueue>) => {
    const run = await enqueue(...args);
    await driveRun(args[0], args[1], run);
    return run;
  });
  const dir = path.join(ws, "evals");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "receipt.md"), "---\nflow: f\n---\n\n## one\ntask: Write.\nexpect:\n  - contains: output\n");
  fs.writeFileSync(path.join(ws, "agents/w/stub.md"), "output\n");
  process.env.FOLDRUN_STUB_STEP = "1";
  try {
    const response = await evalRun.POST(
      req("https://app.example.test/v1/projects/desk/evals/receipt/run", { budget: 1, caps: { max_turns: 4 } }),
      { params: Promise.resolve({ workspace: "desk", evalName: "receipt" }) },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json();
    assert.equal(body.launchCapsHeld, true);
    assert.equal(body.passed, 1);
    assert.deepEqual(readRun("acme", "desk", body.cases[0].runId)?.runCaps, { max_turns: 4 });
  } finally {
    delete process.env.FOLDRUN_STUB_STEP;
    fs.unlinkSync(path.join(ws, "agents/w/stub.md"));
  }
});

test("a project-scoped key reads the combined resource ceiling through the project", async () => {
  const { GET } = await import("../app/v1/projects/[workspace]/route.ts");
  const scoped = (await createApiKey("acme", "desk only", undefined, undefined, "editor", ["desk"])).key;
  const accountFile = path.join(ws, "../..", "AGENTS.md");
  const projectFile = path.join(ws, "AGENTS.md");
  const project = fs.readFileSync(projectFile, "utf8");
  const account = fs.existsSync(accountFile) ? fs.readFileSync(accountFile, "utf8") : null;
  const get = () => GET(new NextRequest("https://app.example.test/v1/projects/desk", {
    headers: { authorization: `Bearer ${scoped}` },
  }), { params: Promise.resolve({ workspace: "desk" }) });
  try {
    fs.writeFileSync(accountFile, "---\nsize: small\n---\n");
    fs.writeFileSync(projectFile, "---\nsize: heavy\n---\n");
    const result = await get();
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal((await result.json()).resourceSizeCeiling, "small");
    fs.writeFileSync(accountFile, "---\nsize: heavy\n---\n");
    fs.writeFileSync(projectFile, "---\nsize: large\n---\n");
    assert.equal((await (await get()).json()).resourceSizeCeiling, "large");
    fs.writeFileSync(accountFile, "");
    fs.writeFileSync(projectFile, project);
    assert.equal((await (await get()).json()).resourceSizeCeiling, null);
  } finally {
    if (account === null) fs.unlinkSync(accountFile);
    else fs.writeFileSync(accountFile, account);
    fs.writeFileSync(projectFile, project);
  }
});
