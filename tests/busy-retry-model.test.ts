// The dashboard waits and tries again when the door is busy (FOL-477).
//
//   node --import ./tests/register.mjs --test tests/busy-retry-model.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { busyAnswer, fetchPatient, isOwnApi, resendable, BUSY_MAX_TRIES } from "../components/busy-retry-model.ts";

const busy = (code = "busy_account", after = "2") => new Response(JSON.stringify({ error: "busy", code, retry_after: Number(after) }), { status: code === "busy_install" ? 503 : 429, headers: { "retry-after": after } });
const ok = () => new Response("{}", { status: 200 });

test("only the door's busy answers are waited out", async () => {
  assert.deepEqual(await busyAnswer(busy("busy_account", "2")), { seconds: 2 });
  assert.deepEqual(await busyAnswer(busy("busy_install", "5")), { seconds: 5 });
  assert.equal(await busyAnswer(new Response(JSON.stringify({ error: "slow down" }), { status: 429, headers: { "retry-after": "1" } })), null, "the API's own rate limit is not the door");
  assert.equal(await busyAnswer(new Response("down", { status: 503 })), null);
  assert.equal(await busyAnswer(ok()), null);
});

test("it asks again after Retry-After and hands back the answer that came", async () => {
  const answers = [busy(), busy(), ok()];
  const slept: number[] = [];
  const waits: (number | null)[] = [];
  const res = await fetchPatient((async () => answers.shift()!) as typeof fetch, "/v1/x", { method: "POST", body: "{}" }, (s) => waits.push(s), async (ms) => void slept.push(ms));
  assert.equal(res.status, 200);
  assert.deepEqual(slept, [2000, 2000]);
  assert.deepEqual(waits, [2, 2, null], "told before each wait, and told it is over");
});

test("it gives up after its tries and returns the last busy answer", async () => {
  let sent = 0;
  const res = await fetchPatient((async () => (sent++, busy("busy_install", "1"))) as typeof fetch, "/v1/x", undefined, () => {}, async () => {});
  assert.equal(sent, BUSY_MAX_TRIES);
  assert.equal(res.status, 503);
});

test("it does not wait past ninety seconds in all", async () => {
  let sent = 0;
  await fetchPatient((async () => (sent++, busy("busy_account", "50"))) as typeof fetch, "/v1/x", undefined, () => {}, async () => {});
  assert.equal(sent, 2);
});

test("only the dashboard's own /v1 calls with a body that can be sent twice", () => {
  assert.equal(isOwnApi("/v1/workspaces", "https://dash.example"), true);
  assert.equal(isOwnApi("https://other.example/v1/x", "https://dash.example"), false);
  assert.equal(isOwnApi("/api/other", "https://dash.example"), false);
  assert.equal(resendable("/v1/x", { method: "POST", body: "{}" }), true);
  assert.equal(resendable("/v1/x", { method: "PUT", body: new ReadableStream() as unknown as BodyInit }), false);
});

test("a Retry-After past a minute is waited as sent, so the retry lands when the door opens (FOL-477 review)", async () => {
  // The door asks for 75 s (the setting allows up to 600) and opens at 75 s.
  let clock = 0;
  const res = await fetchPatient((async () => (clock >= 75 ? ok() : busy("busy_install", "75"))) as typeof fetch, "/v1/x", undefined, () => {}, async (ms) => void (clock += ms / 1000));
  assert.equal(res.status, 200, "sent again at 75 s, inside the 90 s budget");
  assert.deepEqual(await busyAnswer(busy("busy_account", "600")), { seconds: 600 }, "never shortened; the budget decides whether to wait");
});
