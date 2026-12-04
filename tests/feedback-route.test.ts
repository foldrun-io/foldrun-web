// POST/GET /v1/feedback (4 Dec 2026): koder's feedback, bug and crash reports to the foldrun team. A signed-in caller
// of any role sends one (201); a bad body is a 400, a context past 16 KiB a 413; 30 a person an hour (429 with
// Retry-After); GET lists only the caller's own, newest first, without context.
//
//   node --import ./tests/register.mjs --test tests/feedback-route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-feedback-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION = "container";

const PW = "a long enough password 1!";
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const route = await import("../app/v1/feedback/route.ts");
const { getFeedback } = await import("@/platform/feedback");

const owner = await createUser("ana@acme.test", PW, "acme", { request: "free" });
const ben = await createUser("ben@acme.test", PW, "acme", { joining: true, role: "viewer" });
// `foldrun login` keys: their person's. A key made by hand (CI) is its own sender.
const cli = { origin: "cli-login" as const };
const { key: anaKey } = await createApiKey("acme", "ana's laptop", "ana@acme.test", undefined, "admin", null, cli);
const { key: anaKey2 } = await createApiKey("acme", "ana's desktop", "ana@acme.test", undefined, "viewer", null, cli);
const { key: anaCi } = await createApiKey("acme", "ana's ci", "ana@acme.test", undefined, "viewer");
const { key: benKey } = await createApiKey("acme", "ben's laptop", "ben@acme.test", undefined, "viewer", null, cli);
await createUser("cat@other.test", PW, "other", { request: "free" });
const { key: catKey } = await createApiKey("other", "cat", "cat@other.test", undefined, "admin", null, cli);

const client = { name: "koder", version: "41.6.0", os: "darwin", runtime: "node 26" };
let n = 0;
const post = (key: string | null, body: unknown, headers: Record<string, string> = {}) =>
  route.POST(
    new NextRequest("http://localhost/v1/feedback", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), "idempotency-key": `k-${++n}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const list = (key: string | null, q = "") =>
  route.GET(new NextRequest(`http://localhost/v1/feedback${q}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }));

test("no credential: 401 on both", async () => {
  assert.equal((await post(null, { kind: "bug", text: "x", client })).status, 401);
  assert.equal((await list(null)).status, 401);
});

test("a report is stored with team, person and credential and answers 201 { id, receivedAt }; a viewer may send one", async () => {
  const r = await post(benKey, { kind: "bug", text: "the diff was lost", client, context: { error: "ENOENT", steps: [1, 2] }, requestId: "req_abc" });
  assert.equal(r.status, 201);
  const body = (await r.json()) as { id: string; receivedAt: string };
  assert.deepEqual(Object.keys(body).sort(), ["id", "receivedAt"]);
  assert.ok(!Number.isNaN(Date.parse(body.receivedAt)));
  const rec = await getFeedback(body.id);
  assert.equal(rec?.tenant, "acme");
  assert.equal(rec?.userId, ben.id);
  assert.equal(rec?.person, "ben@acme.test");
  assert.match(rec!.actor, /^key:/);
  assert.deepEqual(rec?.context, { error: "ENOENT", steps: [1, 2] });
  assert.equal(rec?.requestId, "req_abc");
  assert.equal(rec?.status, "new");
  // A crash needs no words.
  assert.equal((await post(benKey, { kind: "crash", client: { name: "koder", version: "41.6.0" } })).status, 201);
});

test("a bad body is a 400, a context past 16 KiB a 413", async () => {
  for (const bad of [
    "not json",
    [],
    { kind: "praise", text: "x", client },
    { kind: "feedback", client },
    { kind: "bug", text: "x" },
    { kind: "bug", text: "x".repeat(4001), client },
    { kind: "bug", text: "x", client: { name: "koder" } },
    { kind: "bug", text: "x", client: { name: "n".repeat(41), version: "1" } },
    { kind: "bug", text: "x", client, context: "a string" },
    { kind: "bug", text: "x", client, requestId: "r".repeat(129) },
  ]) {
    const r = await post(anaKey, bad);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
    assert.ok(((await r.json()) as { error?: unknown }).error);
  }
  const big = await post(anaKey, { kind: "crash", client, context: { stack: "s".repeat(16_384) } });
  assert.equal(big.status, 413);
  const huge = await post(anaKey, { kind: "crash", client, context: { stack: "s".repeat(70_000) } });
  assert.equal(huge.status, 413);
  // A declared length past 64 KiB is refused before the body is read, with or without an Idempotency-Key.
  const declared = await route.POST(new NextRequest("http://localhost/v1/feedback", { method: "POST", headers: { authorization: `Bearer ${anaKey}`, "content-type": "application/json", "content-length": "70000", "idempotency-key": "big" }, body: "{}" }));
  assert.equal(declared.status, 413);
  // What Postgres could not hold is a 400, not a 500.
  assert.equal((await post(anaKey, { kind: "bug", text: "a\u0000b", client })).status, 400);
});

test("GET lists what the calling credential sent, newest first, without context; limit is checked", async () => {
  const a = (await (await post(anaKey, { kind: "feedback", text: "love it", client, context: { secret: 1 } })).json()) as { id: string };
  const a2 = (await (await post(anaKey, { kind: "bug", text: "again", client })).json()) as { id: string };
  const b = (await (await post(anaKey2, { kind: "bug", text: "from her desktop", client })).json()) as { id: string };
  const r = await list(anaKey);
  assert.equal(r.status, 200);
  const { feedback } = (await r.json()) as { feedback: Record<string, unknown>[] };
  assert.deepEqual(feedback.map((f) => f.id), [a2.id, a.id]);
  assert.deepEqual(Object.keys(feedback[0]).sort(), ["client", "id", "kind", "receivedAt", "status", "text"]);
  // Her other key lists its own; both are recorded as hers for the operator.
  assert.deepEqual(((await (await list(anaKey2)).json()) as { feedback: { id: string }[] }).feedback.map((f) => f.id), [b.id]);
  assert.equal((await getFeedback(b.id))?.userId, owner.id);
  // Ben's list holds Ben's alone; another account's caller sees none of acme's.
  const bens = ((await (await list(benKey)).json()) as { feedback: { id: string }[] }).feedback;
  assert.equal(bens.length, 2);
  assert.ok(!bens.some((f) => f.id === a.id || f.id === b.id));
  assert.deepEqual(((await (await list(catKey)).json()) as { feedback: unknown[] }).feedback, []);
  assert.equal(((await (await list(anaKey, "?limit=1")).json()) as { feedback: unknown[] }).feedback.length, 1);
  for (const q of ["?limit=0", "?limit=101", "?limit=x", "?limit=1.5"]) assert.equal((await list(anaKey, q)).status, 400, q);
  // A key made by hand lists what it sent, not its maker's; it is still recorded as its maker's.
  const ci = (await (await post(anaCi, { kind: "bug", text: "from a pipeline", client })).json()) as { id: string };
  assert.deepEqual(((await (await list(anaCi)).json()) as { feedback: { id: string }[] }).feedback.map((f) => f.id), [ci.id]);
  assert.equal((await getFeedback(ci.id))?.userId, owner.id);
  // Her browser session is its own sender too: it sent nothing.
  const cookie = `${SESSION_COOKIE}=${(await mintSession(owner)).value}`;
  const viaSession = await route.GET(new NextRequest("http://localhost/v1/feedback", { headers: { cookie } }));
  assert.equal(viaSession.status, 200);
  assert.deepEqual(((await viaSession.json()) as { feedback: unknown[] }).feedback, []);
});

test("an Idempotency-Key replays the first answer instead of a second report", async () => {
  const body = { kind: "feedback", text: "once", client };
  const first = await post(catKey, body, { "idempotency-key": "same" });
  const again = await post(catKey, body, { "idempotency-key": "same" });
  assert.equal(first.status, 201);
  assert.equal(again.status, 201);
  assert.equal(((await again.json()) as { id: string }).id, ((await first.json()) as { id: string }).id);
  assert.equal(((await (await list(catKey)).json()) as { feedback: unknown[] }).feedback.length, 1);
});

test("30 reports a person an hour, across their keys; the 31st is a 429 with Retry-After, never replayed; keys with no person share a team's hour", async () => {
  // cat sent 1 above: 29 more fit, on either of cat's keys, one of them made by hand.
  const { key: catKey2 } = await createApiKey("other", "cat 2", "cat@other.test", undefined, "viewer");
  for (let i = 0; i < 29; i++) assert.equal((await post(i % 2 ? catKey : catKey2, { kind: "bug", text: `n${i}`, client })).status, 201, `report ${i}`);
  const refused = await post(catKey2, { kind: "bug", text: "one too many", client }, { "idempotency-key": "late" });
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  // The refusal is not kept under its Idempotency-Key: the same retry is asked again (a replay has no Retry-After).
  const retried = await post(catKey2, { kind: "bug", text: "one too many", client }, { "idempotency-key": "late" });
  assert.equal(retried.status, 429);
  assert.equal(retried.headers.get("idempotent-replayed"), null);
  assert.ok(Number(retried.headers.get("retry-after")) > 0);
  // Without a key, the internal marker does not leave.
  const unkeyed = await route.POST(new NextRequest("http://localhost/v1/feedback", { method: "POST", headers: { authorization: `Bearer ${catKey}`, "content-type": "application/json" }, body: JSON.stringify({ kind: "bug", text: "x", client }) }));
  assert.equal(unkeyed.status, 429);
  assert.equal(unkeyed.headers.get("x-foldrun-no-replay"), null);
  // Two keys with no person behind them (dan is no member) share one hour for the team; cat's hour is not theirs.
  const { key: dan1 } = await createApiKey("other", "dan 1", "dan@other.test", undefined, "admin");
  const { key: dan2 } = await createApiKey("other", "dan 2", undefined, undefined, "admin");
  for (let i = 0; i < 30; i++) assert.equal((await post(i % 2 ? dan1 : dan2, { kind: "bug", text: `d${i}`, client })).status, 201, `ownerless ${i}`);
  assert.equal((await post(dan1, { kind: "bug", text: "over", client })).status, 429);
});

test("a damaged store is a 500 that no Idempotency-Key keeps: repaired, the same retry is taken", async () => {
  const f = path.join(DATA, ".feedback.json");
  const kept = fs.readFileSync(f, "utf8");
  fs.writeFileSync(f, "{not json");
  const body = { kind: "bug", text: "while broken", client };
  const broken = await post(benKey, body, { "idempotency-key": "repair" });
  assert.equal(broken.status, 500);
  fs.writeFileSync(f, kept);
  const again = await post(benKey, body, { "idempotency-key": "repair" });
  assert.equal(again.status, 201);
});
