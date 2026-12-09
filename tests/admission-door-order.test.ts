// Admission at the door (FOL-477), what happens BEFORE the door says no —
// Codex post-merge review, 9 Dec 2026. A start the door turns away records
// nothing on the account: not its end customer (#6), and an A2A task it
// claimed is never handed to a second caller and then taken away (#8).
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/admission-door-order.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-admission-order-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_API_RATE_LIMIT = "off";
for (const k of ["DEPLOY", "RUN_START", "UPLOAD", "INSTALL_CAP", "RETRY_AFTER"]) delete process.env[`FOLDRUN_ADMISSION_${k}`];
process.env.FOLDRUN_ADMISSION_RUN_START = "1";
process.env.FOLDRUN_ADMISSION_RETRY_AFTER = "4";

// Who was recorded as an end customer: the tracking itself needs Postgres,
// so the call that records one is what is watched.
const customersUrl = new URL("../../foldrun-platform/src/customers.ts", import.meta.url).href;
const realCustomers = await import(customersUrl);
const named: string[] = [];
mock.module(customersUrl, {
  namedExports: {
    ...realCustomers,
    admitCustomerNamed: async (tenant: string, customer: string, at?: number) => {
      named.push(customer);
      return realCustomers.admitCustomerNamed(tenant, customer, at);
    },
  },
});

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { admit, resetLocalAdmission } = await import("@/platform/admission");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const agentRun = (await import("../app/v1/workspaces/[workspace]/agents/[agent]/run/route.ts")) as unknown as { POST: Handler };

const ws = path.join(DATA, "acme", "workspaces", "desk");
fs.mkdirSync(path.join(ws, "agents", "writer"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents", "writer", "agent.md"), "---\nname: writer\n---\n\nWrite.\n");
const { key } = await createApiKey("acme", "admin", "owner@acme.test", undefined, "admin");

test("Codex #6: an agent start the door turns away records no new end customer", async () => {
  resetLocalAdmission();
  const held = await admit("run_start", "acme");
  try {
    const r = await agentRun.POST(
      new NextRequest("http://localhost/v1/workspaces/desk/agents/writer/run", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ task: "x", customer: "brand-new-customer" }) }),
      { params: Promise.resolve({ workspace: "desk", agent: "writer" }) },
    );
    assert.equal(r.status, 429);
    assert.deepEqual(named, [], "the refused start recorded its customer");
  } finally {
    await held.release();
  }
});

test("Codex r1 #2: an agent start with a new request id the door turns away records no end customer either", async () => {
  resetLocalAdmission();
  named.length = 0;
  const held = await admit("run_start", "acme");
  try {
    const r = await agentRun.POST(
      new NextRequest("http://localhost/v1/workspaces/desk/agents/writer/run", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ task: "x", customer: "another-new-customer", request: "req-0001-never-seen" }) }),
      { params: Promise.resolve({ workspace: "desk", agent: "writer" }) },
    );
    assert.equal(r.status, 429);
    assert.deepEqual(named, [], "the refused start recorded its customer");
  } finally {
    await held.release();
  }
});

test("a retry of an agent start by its request id is answered with its run, however full the door", async () => {
  resetLocalAdmission();
  const start = () =>
    agentRun.POST(
      new NextRequest("http://localhost/v1/workspaces/desk/agents/writer/run", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ task: "x", request: "req-0002-made-once" }) }),
      { params: Promise.resolve({ workspace: "desk", agent: "writer" }) },
    );
  const first = await start();
  assert.equal(first.status, 200, await first.clone().text());
  const { runId } = (await first.json()) as { runId: string };
  const held = await admit("run_start", "acme");
  try {
    const again = await start();
    assert.equal(again.status, 200, await again.clone().text());
    assert.equal(((await again.json()) as { runId: string }).runId, runId);
  } finally {
    await held.release();
  }
});
