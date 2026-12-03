// A keyed trigger delivery (FOL-686) on Postgres: the delivery's run is its
// claim, made at most once under the request id derived from the key
// (run-requests.ts, FOL-482). The file store's half is doors.test.ts.
//
//   FOLDRUN_TEST_DATABASE_URL=… node --import ./tests/register.mjs --test tests/trigger-delivery-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const skip = url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres";
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-trigger-delivery-db-"));
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const TENANT = `tddb${Date.now().toString(36)}`;
if (!url) {
  test("trigger deliveries on Postgres", { skip }, () => {});
} else {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { pgRecords } = await import("@/platform/records-pg.ts");
  const { registerPlatform } = await import("@/lib/platform.ts");
  registerPlatform({ records: pgRecords({ routed: false }) });
  const ws = path.join(process.env.FOLDRUN_DATA, TENANT, "workspaces", "desk");
  fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
  fs.mkdirSync(path.join(ws, "agents/intake"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  fs.writeFileSync(path.join(ws, "agents/intake/agent.md"), "---\nname: intake\n---\n\nRead it.\n");
  fs.writeFileSync(path.join(ws, "flows/hooked.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\n---\n\n1. [[intake]] — Read the delivery.\n");
  const { admitTrigger, startDelivery, deliveryRequest } = await import("@/platform/trigger-gate.ts");
  const rr = await import("@/platform/run-requests.ts");
  const { enqueueFlowRun } = await import("@/platform/queue.ts");
  const { readFlow, listRunSummaries, deleteRun, readRun } = await import("@/lib/store");
  const flow = readFlow(TENANT, "desk", "hooked")!;
  const runs = () => listRunSummaries(TENANT, "desk").filter((r) => r.flow === "hooked").length;
  const make = (request: string) => (id: string) => enqueueFlowRun(TENANT, "desk", flow.steps, flow.name, undefined, [], null, { id, request });
  const deliver = async (key: string) => {
    const gate = await admitTrigger(TENANT, "desk", flow, { deliveryKey: key });
    if (!gate.admit) return gate.reason;
    const r = await startDelivery(TENANT, "desk", flow, gate.request!, make(gate.request!));
    return "made" in r ? "made" : "replayed" in r ? "replayed" : "gone" in r ? "gone" : "pending";
  };

  await test("keyed deliveries on Postgres: one run per delivery, recovered, freed, never remade", async (t) => {
  await t.test("copies of one delivery at once make one run; later copies are duplicates", async () => {
    const all = await Promise.all([deliver("a-1"), deliver("a-1"), deliver("a-1"), deliver("a-1")]);
    assert.equal(all.filter((x) => x === "made").length, 1, String(all));
    assert.equal(runs(), 1);
    assert.equal(await deliver("a-1"), "duplicate");
  });

  await t.test("a start that stopped after reserving (a crash) is made under its own id by the next copy", async () => {
    const request = deliveryRequest("hooked", "b-1");
    const { newRunId } = await import("@/lib/runner");
    const id = newRunId();
    await rr.reserveRequest(TENANT, "desk", request, id, { flow: "hooked", contextId: null, test: false, customer: null });
    assert.equal(await deliver("b-1"), "made");
    assert.ok(readRun(TENANT, "desk", id), "made under the reserved id");
    assert.equal(await deliver("b-1"), "duplicate");
  });

  await t.test("a start whose create failed with no record frees the delivery; a deleted run's delivery is not made again", async () => {
    const gate = await admitTrigger(TENANT, "desk", flow, { deliveryKey: "c-1" });
    assert.ok(gate.admit);
    await assert.rejects(startDelivery(TENANT, "desk", flow, gate.request!, async () => {
      throw new Error("queue down");
    }));
    assert.equal(await deliver("c-1"), "made", "nothing was made: the retry starts");
    const id = listRunSummaries(TENANT, "desk").find((r) => r.request === gate.request)!.id;
    deleteRun(TENANT, "desk", id);
    assert.equal(await deliver("c-1"), "duplicate", "its run was made, then deleted: never made again");
  });
  });
}
