// `compact: true` on the AGENT run route: a compaction turn of a conversation
// (one step). Without a `context` it is a 400 in the route's own error shape;
// with one it reaches the run, which is marked as a compaction. The flow run
// route refuses `compact` (compaction is for agent runs), and the OpenAPI
// agent run schema documents it.
//
//   node --import ./tests/register.mjs --test tests/run-compact-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-compact-"));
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
fs.writeFileSync(path.join(ws, "flows", "f.md"), "---\nname: f\ntrigger: manual\n---\n\n1. [[w]] Write.\n");

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { readRun } = await import("@/lib/store");
const agentRun = await import("../app/v1/workspaces/[workspace]/agents/[agent]/run/route.ts");
const flowRun = await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts");
const admin = (await createApiKey("acme", "admin", "ana@acme.test", undefined, "admin")).key;

const req = (url: string, body: unknown) =>
  new NextRequest(url, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const agent = (body: unknown) => agentRun.POST(req("https://app.example.test/v1/workspaces/desk/agents/w/run", body), { params: Promise.resolve({ workspace: "desk", agent: "w" }) });
const flow = (body: unknown) => flowRun.POST(req("https://app.example.test/v1/workspaces/desk/flows/f/run", body), { params: Promise.resolve({ workspace: "desk", flow: "f" }) });

const { SHAPES } = await import("../server/openapi.ts");

test("on the agent route: compact without context is a 400, and a non-boolean compact too", async () => {
  const r = await agent({ task: "x", test: true, compact: true });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /compact: .*context/);
  assert.equal((await agent({ task: "x", test: true, compact: "yes", context: "c1" })).status, 400);
});

test("on the agent route: on the file backend compact is a 400 before any run is made", async () => {
  const { listRunSummaries } = await import("@/lib/store");
  const before = listRunSummaries("acme", "desk").length;
  const r = await agent({ task: "x", test: true, context: "chat-files", compact: true });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /conversation summaries need the platform's database/);
  assert.equal(listRunSummaries("acme", "desk").length, before, "no run was created");
});

test("on the agent route: with a records adapter that has conversationWindow, compact is passed through — the run is a compaction turn of that context", async () => {
  const { registerPlatform, resetPlatform } = await import("@/lib/platform");
  const { fakeRecords } = await import("../../foldrun-core/tests/fake-records.ts");
  registerPlatform({ records: fakeRecords() });
  try {
    await passesThrough();
  } finally {
    resetPlatform();
  }
});

async function passesThrough() {
  const r = await agent({ task: "keep the March numbers", test: true, context: "chat-c", compact: true });
  assert.equal(r.status, 200, await r.clone().text());
  const started = await r.json();
  assert.equal(started.compact, true, "the start answer echoes compact, so a client can tell an older platform");
  const stored = readRun("acme", "desk", started.runId)!;
  assert.equal(stored.context?.id, "chat-c");
  assert.equal(stored.context?.compaction, true);
  assert.equal(stored.steps.length, 1);
  assert.match(stored.steps[0]!.instruction, /checkpoint summary/);
  // Waited for (?wait=true), the answer — 202 still running here, the worker is off — echoes compact too.
  const waited = await agentRun.POST(req("https://app.example.test/v1/workspaces/desk/agents/w/run?wait=true&timeout=1", { task: "again", test: true, context: "chat-c", compact: true }), { params: Promise.resolve({ workspace: "desk", agent: "w" }) });
  assert.equal((await waited.json()).compact, true, "a waited compaction answer echoes compact as well");
  const plainStart = await (await agent({ task: "next", test: true, context: "chat-c" })).json();
  assert.equal(plainStart.compact, undefined, "an ordinary turn's start answer has no compact");
  const plain = readRun("acme", "desk", plainStart.runId)!;
  assert.equal(plain.context?.compaction, undefined, "without compact it is an ordinary turn");
}

test("the flow route refuses compact: compaction is for agent runs", async () => {
  for (const body of [{ task: "x", test: true, context: "chat-f", compact: true }, { task: "x", test: true, compact: true }, { task: "x", test: true, context: "chat-f", compact: false }]) {
    const r = await flow(body);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /compaction is for agent runs/);
  }
  const ok = await flow({ task: "x", test: true, context: "chat-f" });
  assert.equal(ok.status, 200, "a flow turn without compact still starts");
  assert.equal(readRun("acme", "desk", (await ok.json()).runId)!.context?.compaction, undefined);
});

test("the OpenAPI agent run body has compact; the flow run body does not", () => {
  const props = (op: string) => (SHAPES[op]?.body as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  assert.ok("compact" in props("POST /v1/workspaces/{workspace}/agents/{agent}/run"));
  assert.ok(!("compact" in props("POST /v1/workspaces/{workspace}/flows/{flow}/run")));
});

test("the dashboard runs table labels a compaction run as a conversation summary, from the language files (no hard-coded words)", () => {
  const table = fs.readFileSync(path.join(import.meta.dirname, "../components/runs-table.tsx"), "utf8");
  assert.match(table, /context\?\.compaction === true[\s\S]*components\.runs-table\.conversationSummary"/);
  for (const lang of ["en", "fa"]) {
    const msgs = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, `../messages/${lang}/components.json`), "utf8"));
    assert.ok(msgs["runs-table"].conversationSummary && msgs["runs-table"].conversationSummaryHint, lang);
  }
});
