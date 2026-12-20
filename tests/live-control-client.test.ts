import assert from "node:assert/strict";
import { test } from "node:test";
import { liveClient, type Control } from "../components/live-control-client.ts";

const base = "/v1/projects/demo/runs/run-test/live";
const binding = { sessionId: "s", generation: 2, clientId: "viewer", epoch: 3 };
const control: Control = {
  sessionId: "s", generation: 2, epoch: 3, state: "held", mine: true, controlId: "c", nextSeq: 7,
  creditsPerSec: 0.01, remainingSec: 60, maxAdditionalCredits: 0.6, warning: "shared", renewMs: 5000,
  expiresAt: "2026-12-20T12:00:00Z", deadline: "2026-12-20T12:01:00Z",
};
const page = { ...binding, pageEpoch: 4, frameId: "a", viewport: { width: 100, height: 50 }, contentRect: { x: 0, y: 0, width: 100, height: 50 } };

test("control requests use action, explicit release modes and per-write idempotency keys", async t => {
  const calls: { url: string; body: unknown; key: string | null }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (init.method === "GET") assert.equal(headers.get("X-Foldrun-Live-Client"), binding.clientId);
    calls.push({ url, body: init.body && JSON.parse(String(init.body)), key: headers.get("Idempotency-Key") });
    return Response.json({ control });
  });
  const client = liveClient("demo", "run-test", "s", 2, "viewer");
  assert.deepEqual(await client.status(), control);
  await client.change(control, { action: "take" });
  await client.change(control, { action: "renew" });
  for (const mode of ["handback", "discard"] as const) await client.change(control, { action: "release", mode });
  assert.equal(calls[0].url, base + "/control?sessionId=s&generation=2");
  assert.ok(calls.slice(1).every(call => call.url === base + "/control"));
  assert.deepEqual(calls.map(c => c.body), [undefined, { ...binding, action: "take", acknowledged: true },
    { ...binding, action: "renew", controlId: "c" }, { ...binding, action: "release", mode: "handback", controlId: "c" },
    { ...binding, action: "release", mode: "discard", controlId: "c" }]);
  assert.deepEqual(calls.map(c => !!c.key), [false, true, false, true, true]);
  assert.equal(new Set(calls.map(c => c.key)).size, 4);
});

test("nested refusal details survive without replaying a mutation", async t => {
  const error = { type: "conflict", message: "Check the current frame.", reason: "stale" };
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ type: "error", error }, { status: 409 }));
  await assert.rejects(liveClient("demo", "run-test", "s", 2, "viewer").change(control, { action: "renew" }), { ...error, status: 409 });
  assert.equal(fetch.mock.callCount(), 1);
});

test("each frame keeps its own batch across a pending acknowledgement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  const batches: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("Idempotency-Key"), null);
    if (init.method === "GET") return Response.json({ control: { ...control, outcome: "applied", lastAck: 6 + batches.length } });
    assert.equal(url, base + "/input");
    batches.push(JSON.parse(String(init.body)));
    return Response.json(batches.length === 1 ? { control: { ...control, outcome: "pending" } } : { applied: 1 });
  });
  const client = liveClient("demo", "run-test", "s", 2, "viewer");
  const down = { type: "key", action: "down", key: "Shift" } as const, up = { ...down, action: "up" } as const;
  client.enqueue(control, page, down, assert.fail);
  client.enqueue(control, { ...page, frameId: "b" }, up, assert.fail);
  await tick(50);
  await tick(150);
  assert.equal(batches.length, 1);
  await tick(50);
  await tick(50);
  const common = { ...binding, controlId: "c", pageEpoch: 4 };
  assert.deepEqual(batches, [{ ...common, frameId: "a", firstSeq: 7, events: [down] }, { ...common, frameId: "b", firstSeq: 8, events: [up] }]);
});

test("uncertain input stops the queue and is never replayed", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ control: { ...control, outcome: "outcome_unknown" } }));
  const client = liveClient("demo", "run-test", "s", 2, "viewer");
  const failed = t.mock.fn();
  for (const frameId of ["a", "b"]) client.enqueue(control, { ...page, frameId }, { type: "text", text: "x" }, failed);
  t.mock.timers.tick(50);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(failed.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 1);
});
