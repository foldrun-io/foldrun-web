// A code request waits out a database that does not answer for a moment
// (dev, 7 Dec 2026: the request failed once in the background and no code was
// ever mailed, while the page said one was on its way). Only the steps that may
// run twice are retried; the mail never is.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { whileDatabaseBlips, databaseBlip, BLIP_FOR_MS } from "../server/login-codes.ts";

const pg = (code: string, message = "boom") => Object.assign(new Error(message), { code });

test("which failures are a moment's blip and which are not", () => {
  assert.equal(databaseBlip(new Error("pooler error: query_wait_timeout")), true);
  assert.equal(databaseBlip(pg("57014", "canceling statement due to statement timeout")), true);
  assert.equal(databaseBlip(pg("08P01", "expected SASL response, got message type 88")), true);
  assert.equal(databaseBlip(pg("ECONNRESET")), true);
  assert.equal(databaseBlip(new Error("timeout exceeded when trying to connect")), true);
  assert.equal(databaseBlip(pg("42P01", 'relation "login_codes" does not exist')), false);
  assert.equal(databaseBlip(new Error("the platform has no mail credential")), false);
  // The ORM's wrapper, as dev threw it: the driver's error is the cause.
  const wrapped = Object.assign(new Error('Failed query: select "id" from "users" …'), { cause: pg("57014", "canceling statement due to statement timeout") });
  assert.equal(databaseBlip(wrapped), true);
  assert.equal(databaseBlip(Object.assign(new Error("Failed query: …"), { cause: pg("42P01") })), false);
});

test("it tries again through a blip and returns the answer", async () => {
  let calls = 0;
  const waits: number[] = [];
  const out = await whileDatabaseBlips(
    async () => {
      calls++;
      if (calls < 3) throw new Error("pooler error: query_wait_timeout");
      return "issued";
    },
    { sleep: async (ms) => void waits.push(ms), clock: () => 0 },
  );
  assert.equal(out, "issued");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1_000, 2_000]);
});

test("a failure that is not a blip is thrown at once", async () => {
  let calls = 0;
  await assert.rejects(
    whileDatabaseBlips(async () => { calls++; throw pg("42P01"); }, { sleep: async () => {}, clock: () => 0 }),
    /boom/,
  );
  assert.equal(calls, 1);
});

test("it gives up once the next wait would pass its time, and throws the last error", async () => {
  let t = 0;
  let calls = 0;
  await assert.rejects(
    whileDatabaseBlips(async () => { calls++; throw new Error("pooler error: query_wait_timeout"); }, {
      sleep: async (ms) => { t += ms; },
      clock: () => t,
    }),
    /query_wait_timeout/,
  );
  assert.ok(t <= BLIP_FOR_MS, `waited ${t} ms, more than ${BLIP_FOR_MS}`);
  assert.ok(calls > 3, `only ${calls} tries`);
  assert.ok(BLIP_FOR_MS <= 3 * 60_000, "the code must still have most of its life when it arrives");
});

test("the code request retries the lookup and the record, never the mail", () => {
  const src = fs.readFileSync(new URL("../server/login-codes.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export async function requestCode("), src.indexOf("export type Verdict"));
  assert.match(body, /whileDatabaseBlips\(\(\) => issueCode\(/);
  assert.equal((body.match(/whileDatabaseBlips\(\(\) => markSent\(/g) ?? []).length, 2);
  assert.doesNotMatch(body, /whileDatabaseBlips\([^)]*(mailCode|sendSmsCode)/);
  // The one send, by mail or (FOL-531) by text, outside the retry.
  assert.match(body, /const sent = channel === "sms" \? await sendSmsCode\(.*: await mailCode\(/);
});
