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

  await t.test("bursts on Postgres: events at once all counted with their keys; a taken burst made once across a crash, a later event its own run; copies and redeliveries are duplicates", async () => {
    fs.writeFileSync(path.join(ws, "flows/burst.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\ndebounce: 2m\n---\n\n1. [[intake]] — Read.\n");
    const bf = readFlow(TENANT, "desk", "burst")!;
    const { heldBursts, takeBurst } = await import("@/platform/flow-state.ts");
    const { dueDebounced, fireBurst } = await import("@/platform/trigger-gate.ts");
    const t0 = Date.now();
    await Promise.all(["b1", "b2", "b3", "b4", "b5"].map((k, i) => admitTrigger(TENANT, "desk", bf, { deliveryKey: k, body: k, now: t0 + i })));
    const b = (await heldBursts()).find((x) => x.tenant === TENANT && x.flow === "burst")!;
    assert.equal(b.pending.count, 5);
    assert.equal(b.pending.keys!.length, 5);
    const dup = await admitTrigger(TENANT, "desk", bf, { deliveryKey: "b3", body: "b3" });
    assert.equal(dup.admit === false && dup.reason, "duplicate");
    await admitTrigger(TENANT, "desk", bf, { deliveryKey: "b6", body: "b6", now: t0 + 10 });
    // A tick takes the burst (all six, b6 included though it came after the
    // read), makes its run, and dies before letting it go.
    const { sealBurst } = await import("@/platform/flow-state.ts");
    const { startOnce } = await import("@/platform/run-requests.ts");
    const mk = (id: string, request: string) => enqueueFlowRun(TENANT, "desk", bf.steps, bf.name, undefined, ["debounced"], null, { id, request });
    const taken = (await sealBurst(TENANT, "desk", "burst", b.pending, t0 + 600_000))!;
    assert.equal(taken.count, 6);
    await startOnce(TENANT, "desk", `brst.${taken.id}`, { flow: "burst", contextId: null, test: false, customer: null }, (id) => mk(id, `brst.${taken.id}`));
    // b7 arrives meanwhile: a burst of its own.
    await admitTrigger(TENANT, "desk", bf, { deliveryKey: "b7", body: "b7", now: t0 + 20 });
    const runs = () => listRunSummaries(TENANT, "desk").filter((r) => r.flow === "burst").length;
    assert.equal(runs(), 1);
    // The next tick: the taken burst is let go with nothing made twice, and b7 gets its own run.
    const fired: string[] = [];
    for (const d of (await dueDebounced(t0 + 600_000)).filter((x) => x.tenant === TENANT)) fired.push(await fireBurst(d, (id, request) => mk(id, request), t0 + 600_000));
    assert.deepEqual(fired, ["replayed", "made"]);
    assert.equal(runs(), 2);
    assert.equal(await takeBurst(TENANT, "desk", "burst", taken), false, "let go");
    assert.deepEqual((await dueDebounced(t0 + 6_000_000)).filter((d) => d.tenant === TENANT), []);
    for (const k of ["b2", "b6", "b7"]) {
      const late = await admitTrigger(TENANT, "desk", bf, { deliveryKey: k, body: k });
      assert.equal(late.admit === false && late.reason, "duplicate", k);
    }
    // Copies of one delivery at once: one fold.
    const copies = await Promise.all([1, 2, 3].map(() => admitTrigger(TENANT, "desk", bf, { deliveryKey: "b8", body: "b8" })));
    assert.equal(copies.filter((c) => c.admit === false && c.reason === "debounced").length, 1);
    assert.equal((await dueDebounced(t0 + 6_000_000)).find((d) => d.tenant === TENANT)!.count, 1);
  });

  await t.test("a debounced delivery is not a duplicate of a reservation whose start died before its record", async () => {
    fs.writeFileSync(path.join(ws, "flows/held.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\ndebounce: 2m\n---\n\n1. [[intake]] — Read.\n");
    const hf = readFlow(TENANT, "desk", "held")!;
    const { reserveRequest } = await import("@/platform/run-requests.ts");
    const { deliveryRequest } = await import("@/platform/trigger-gate.ts");
    await reserveRequest(TENANT, "desk", deliveryRequest("held", "r1"), "run-never-written", { flow: "held", contextId: null, test: false, customer: null });
    const g = await admitTrigger(TENANT, "desk", hf, { deliveryKey: "r1", body: "r1" });
    assert.equal(g.admit === false && g.reason, "debounced");
    // Fired: the dead reservation now names the burst's run, so a redelivery is a duplicate (Codex r12).
    const { dueDebounced, fireBurst } = await import("@/platform/trigger-gate.ts");
    const later = Date.now() + 10 * 60_000;
    for (const d of (await dueDebounced(later)).filter((x) => x.tenant === TENANT && x.flow === "held")) {
      assert.equal(await fireBurst(d, (id, request) => enqueueFlowRun(TENANT, "desk", hf.steps, hf.name, undefined, ["debounced"], null, { id, request }), later), "made");
    }
    const again = await admitTrigger(TENANT, "desk", hf, { deliveryKey: "r1", body: "r1" });
    assert.equal(again.admit === false && again.reason, "duplicate");
  });

  await t.test("a made delivery is also claimed as the gate before FOL-686 claimed it (a pod on the old version answers duplicate)", async () => {
    const crypto = await import("node:crypto");
    const { cacheClient } = await import("@/platform/cache.ts");
    const gate = await admitTrigger(TENANT, "desk", flow, { deliveryKey: "legacy-1" });
    assert.ok(gate.admit);
    const r = await startDelivery(TENANT, "desk", flow, gate.request!, make(gate.request!), "legacy-1");
    assert.ok("made" in r);
    const h = crypto.createHash("sha256").update(`${TENANT}/desk/${flow.name}/legacy-1`).digest("hex").slice(0, 32);
    const c = await cacheClient();
    assert.ok(c, "Redis");
    assert.equal(await c!.set(`idem:${h}`, "", "PX", 60_000, "NX"), null, "the old pod's SET NX finds it taken");
  });

  await t.test("two keyed deliveries at once under a throttle make one run", async () => {
    fs.writeFileSync(path.join(ws, "flows/slow.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\nthrottle: 10m\n---\n\n1. [[intake]] — Read.\n");
    const sf = readFlow(TENANT, "desk", "slow")!;
    const go = async (key: string) => {
      const gate = await admitTrigger(TENANT, "desk", sf, { deliveryKey: key });
      if (!gate.admit) return gate.reason;
      return Object.keys(await startDelivery(TENANT, "desk", sf, gate.request!, (id) => enqueueFlowRun(TENANT, "desk", sf.steps, sf.name, undefined, [], null, { id, request: gate.request! })))[0];
    };
    const all = await Promise.allSettled([go("s1"), go("s2"), go("s3")]);
    assert.equal(all.filter((r) => r.status === "fulfilled" && r.value === "made").length, 1, JSON.stringify(all.map((r) => (r.status === "fulfilled" ? r.value : (r.reason as Error).message))));
    assert.equal(listRunSummaries(TENANT, "desk").filter((r) => r.flow === "slow").length, 1);
  });
  });
}
