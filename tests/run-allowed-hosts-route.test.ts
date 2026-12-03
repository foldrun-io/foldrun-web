// FOL-695: `allowedHosts` on the flow run route — a run held to its own
// hosts. A list it cannot take is a 400 and starts nothing; one it takes is on
// the run and in the answer ([] kept as a list); a retried idempotencyKey with
// another list is a 409; a body that is not JSON starts nothing; the agent run
// route takes it the same way (FOL-703); the OpenAPI schemas document it.
//
//   node --import ./tests/register.mjs --test tests/run-allowed-hosts-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-hosts-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_HELD_RUNS = "1";
await (await import("./people-fixture.ts")).ensurePeople("acme", [{ email: "ana@acme.test" }]);
const ws = path.join(process.env.FOLDRUN_DATA, "acme", "workspaces", "desk");
fs.mkdirSync(path.join(ws, "agents", "w"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents", "w", "agent.md"), "---\nname: w\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows", "f.md"), "---\nname: f\ntrigger: manual\n---\n\n1. [[w]] Write.\n");

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { readRun, listRunSummaries } = await import("@/lib/store");
const agentRun = await import("../app/v1/workspaces/[workspace]/agents/[agent]/run/route.ts");
const flowRun = await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts");
const admin = (await createApiKey("acme", "admin", "ana@acme.test", undefined, "admin")).key;

const raw = (url: string, body: string) =>
  new NextRequest(url, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body });
const flow = (body: unknown) => flowRun.POST(raw("https://app.example.test/v1/workspaces/desk/flows/f/run", typeof body === "string" ? body : JSON.stringify(body)), { params: Promise.resolve({ workspace: "desk", flow: "f" }) });
const agent = (body: unknown) => agentRun.POST(raw("https://app.example.test/v1/workspaces/desk/agents/w/run", JSON.stringify(body)), { params: Promise.resolve({ workspace: "desk", agent: "w" }) });

const { SHAPES } = await import("../server/openapi.ts");

test("a list it cannot take is a 400 and starts nothing", async () => {
  const before = listRunSummaries("acme", "desk").length;
  for (const bad of [["*.example.com"], ["10.0.0.1"], ["x.com:443"], "x.com", [1], null]) {
    const r = await flow({ test: true, allowedHosts: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match((await r.json()).error, /allowedHosts/);
  }
  assert.equal(listRunSummaries("acme", "desk").length, before);
});

test("a body that is not JSON starts nothing", async () => {
  const before = listRunSummaries("acme", "desk").length;
  const r = await flow('{"test": true, "allowedHosts": ["preview-42.example.com"]');
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /not JSON/);
  assert.equal(listRunSummaries("acme", "desk").length, before);
});

test("a list it takes is on the run and in the answer, normalised; [] is kept as a list", async () => {
  const r = await flow({ test: true, allowedHosts: ["Preview-42.example.com."] });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.deepEqual(body.allowedHosts, ["preview-42.example.com"]);
  assert.deepEqual(readRun("acme", "desk", body.runId)!.allowedHosts, ["preview-42.example.com"]);
  const none = await (await flow({ test: true, allowedHosts: [] })).json();
  assert.deepEqual(readRun("acme", "desk", none.runId)!.allowedHosts, []);
  const open = await (await flow({ test: true })).json();
  assert.equal(readRun("acme", "desk", open.runId)!.allowedHosts, undefined);
});

test("a retried idempotencyKey with another list is a 409, never the earlier run", async () => {
  const first = await (await flow({ test: true, idempotencyKey: "k-695", allowedHosts: ["preview-42.example.com"] })).json();
  assert.ok(first.runId);
  const same = await (await flow({ test: true, idempotencyKey: "k-695", allowedHosts: ["preview-42.example.com"] })).json();
  assert.equal(same.started, false);
  assert.equal(same.runId, first.runId);
  const other = await flow({ test: true, idempotencyKey: "k-695", allowedHosts: ["preview-43.example.com"] });
  assert.equal(other.status, 409);
  const unheld = await flow({ test: true, idempotencyKey: "k-695" });
  assert.equal(unheld.status, 409, "absent and a list differ");
});

test("the agent run route takes allowedHosts: on the run and in the answer; [] kept; a bad list is a 400 (FOL-703)", async () => {
  const before = listRunSummaries("acme", "desk").length;
  for (const bad of [["*.example.com"], ["10.0.0.1"], "x.com", null]) {
    const r = await agent({ task: "x", test: true, allowedHosts: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match((await r.json()).error, /allowedHosts/);
  }
  assert.equal(listRunSummaries("acme", "desk").length, before, "a bad list starts nothing");
  const r = await agent({ task: "x", test: true, allowedHosts: ["Preview-42.example.com."] });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.deepEqual(body.allowedHosts, ["preview-42.example.com"]);
  const run = readRun("acme", "desk", body.runId)!;
  assert.deepEqual(run.allowedHosts, ["preview-42.example.com"]);
  assert.deepEqual(run.needs, ["run-hosts"], "a worker that does not know held runs refuses it");
  const none = await (await agent({ task: "x", test: true, allowedHosts: [] })).json();
  assert.deepEqual(readRun("acme", "desk", none.runId)!.allowedHosts, []);
  const open = await (await agent({ task: "x", test: true })).json();
  assert.equal(readRun("acme", "desk", open.runId)!.allowedHosts, undefined);
  assert.equal("allowedHosts" in open, false);
});

test("an agent run takes allowedHosts with an Idempotency-Key, not yet with a request id (FOL-703, Codex r1)", async () => {
  const before = listRunSummaries("acme", "desk").length;
  const r = await agent({ task: "x", test: true, request: "req-703-aaaaaaaa", allowedHosts: ["preview-42.example.com"] });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Idempotency-Key/);
  assert.equal(listRunSummaries("acme", "desk").length, before, "nothing was started or reserved");
  const keyed = (body: unknown) => agentRun.POST(new NextRequest("https://app.example.test/v1/workspaces/desk/agents/w/run", { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json", "idempotency-key": "ik-703" }, body: JSON.stringify(body) }), { params: Promise.resolve({ workspace: "desk", agent: "w" }) });
  const first = await (await keyed({ task: "x", test: true, allowedHosts: ["preview-42.example.com"] })).json();
  assert.ok(first.runId, JSON.stringify(first));
  const again = await (await keyed({ task: "x", test: true, allowedHosts: ["preview-42.example.com"] })).json();
  assert.equal(again.runId, first.runId, "the same body replays the same run");
  assert.equal((await keyed({ task: "x", test: true })).status, 422, "another body under the key starts nothing");
});

test("the OpenAPI schemas document allowedHosts on the flow run body and answer", () => {
  for (const route of ["POST /v1/workspaces/{workspace}/flows/{flow}/run", "POST /v1/workspaces/{workspace}/agents/{agent}/run"]) {
    const shape = SHAPES[route] as { body: { properties: Record<string, unknown> }; response: { properties: Record<string, unknown> } };
    assert.ok(shape.body.properties.allowedHosts, route);
    assert.ok(shape.response.properties.allowedHosts, route);
  }
});

test("an install that has not turned held runs on refuses allowedHosts 409, and starts nothing", async () => {
  delete process.env.FOLDRUN_HELD_RUNS;
  try {
    const before = listRunSummaries("acme", "desk").length;
    const r = await flow({ test: true, allowedHosts: ["preview-42.example.com"] });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, "held_runs_off");
    assert.equal(listRunSummaries("acme", "desk").length, before);
    assert.equal((await flow({ test: true })).status, 200, "a run without a list is untouched");
    const mid = listRunSummaries("acme", "desk").length;
    const a = await agent({ task: "x", test: true, allowedHosts: ["preview-42.example.com"] });
    assert.equal(a.status, 409, "the agent route too");
    assert.equal((await a.json()).code, "held_runs_off");
    assert.equal(listRunSummaries("acme", "desk").length, mid);
  } finally {
    process.env.FOLDRUN_HELD_RUNS = "1";
  }
});
