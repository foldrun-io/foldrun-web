// Monthly capacity and the public spots-left route, through web (FOL-770; owner,
// 7-8 Dec 2026): GET /v1/signup/spots answers places left and nothing else, is
// cached a few seconds and limited per address; the first request of a month
// tops the seats up to the operator's capacity, offers the waiting list first
// and mails it; the estimate route gives a range from the capacity. File-mode store.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/signup-capacity.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-signup-capacity-web-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
process.env.FOLDRUN_RUN_ISOLATION = "container";
process.env.FOLDRUN_TRUST_PROXY = "1"; // x-forwarded-for is the caller, as behind the edge
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_SETUP_TOKEN;
delete process.env.FOLDRUN_RESEND_API_KEY;

const { NextRequest } = await import("next/server");
const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
registerPlatform({ edition: () => "hosted" });
const spotsApi = await import("../app/v1/signup/spots/route.ts");
const estimateApi = await import("../app/v1/signup/waitlist/estimate/route.ts");
const { createUser } = await import("../server/users.ts");
const seats = await import("../../foldrun-platform/src/signup-seats.ts");

const PW = "a long and unusual passphrase 42!";
let ip = 0;
const spots = async (addr = `10.8.0.${++ip}`) => {
  const res = await spotsApi.GET(new NextRequest("http://x/v1/signup/spots", { headers: { "x-forwarded-for": addr } }));
  await Promise.all([...spotsApi.inflight]);
  return res;
};
const left = async () => ((await (await spots()).json()) as { spotsLeft: number | null }).spotsLeft;

test("spots: places left and nothing else, 0 when full, null with no limit; cached a few seconds", async () => {
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  await createUser("founder@example.test", PW, "founder", { request: "free" });
  assert.equal(await left(), null, "no limit");
  const res = await spots();
  assert.deepEqual(Object.keys(await res.json()), ["spotsLeft"]);
  assert.equal(res.headers.get("cache-control"), "public, max-age=5");
  spotsApi.forgetSpots();
  await seats.setSeats("foldrun", 2, "op");
  assert.equal(await left(), 2);
  await seats.takeSeat("foldrun");
  assert.equal(await left(), 2, "the second ask inside the memo is not read again");
  spotsApi.forgetSpots();
  assert.equal(await left(), 1);
  await seats.takeSeat("foldrun");
  spotsApi.forgetSpots();
  assert.equal(await left(), 0, "full: the waiting list's turn");
});

test("safe default: with no monthly capacity set nothing is refilled, written, mailed or limited", async () => {
  for (const k of Object.keys(process.env)) if (k.startsWith("FOLDRUN_SIGNUP_MONTHLY_CAPACITY")) delete process.env[k];
  const { monthlyCapacity, refillIfDue } = await import("../../foldrun-platform/src/signup-capacity.ts");
  assert.deepEqual([monthlyCapacity("foldrun"), monthlyCapacity("cloudagent")], [0, 0]);
  await seats.setSeats("foldrun", null, "op"); // no limit, as an install before the operator sets one
  spotsApi.forgetSpots();
  assert.equal(await refillIfDue("foldrun", new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(await refillIfDue("cloudagent", new Date("2027-01-01T00:00:00Z")), null);
  assert.equal(await seats.seatsLeft("foldrun"), null, "no limit appears");
  assert.equal(await seats.seatsLeft("cloudagent"), null);
  assert.equal(fs.existsSync(path.join(process.env.FOLDRUN_DATA!, ".signup-refill.json")), false, "no refill record is written");
  assert.equal((await seats.listWaitlist("foldrun", { status: "invited" })).length, 0, "nobody is offered a seat");
  assert.equal(await left(), null, "open, no limit: spotsLeft null");
});

test("spots: one address is limited, another is not", async () => {
  spotsApi.forgetSpots();
  let last = 200;
  for (let i = 0; i < 62; i++) last = (await spots("10.7.7.7")).status;
  assert.equal(last, 429);
  assert.equal((await spots("10.7.7.8")).status, 200);
});

test("the month's first request refills to the capacity, offers the list first, and mails it once", async () => {
  process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_FOLDRUN = "2";
  await seats.setSeats("foldrun", 0, "op");
  for (const e of ["w1", "w2", "w3"]) {
    await seats.joinWaitlist("foldrun", `${e}@example.test`);
    await new Promise((r) => setTimeout(r, 5));
  }
  spotsApi.forgetSpots();
  const first = await left();
  const invited = (await seats.listWaitlist("foldrun", { status: "invited" })).map((e) => e.email);
  assert.deepEqual(invited, ["w1@example.test", "w2@example.test"], "oldest first");
  assert.equal(first, 0, "every seat went to the list: the public still sees none");
  spotsApi.forgetSpots();
  await left();
  assert.equal((await seats.listWaitlist("foldrun", { status: "invited" })).length, 2, "the same month again offers nobody more");
});

test("estimate: a range from the capacity; null without one; bad places refused; no address needed", async () => {
  const ask = (q: string) => estimateApi.GET(new NextRequest(`http://x/v1/signup/waitlist/estimate${q}`, { headers: { "x-forwarded-for": `10.6.0.${++ip}` } }));
  process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_FOLDRUN = "50";
  const a = (await (await ask("?place=1")).json()) as { estimate: { months: number; fromWeeks: number; toWeeks: number } };
  assert.equal(a.estimate.months, 1);
  assert.equal(a.estimate.toWeeks, a.estimate.fromWeeks + 1);
  assert.equal(((await (await ask("?place=51")).json()) as { estimate: { months: number } }).estimate.months, 2);
  delete process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_FOLDRUN;
  assert.deepEqual(await (await ask("?place=1")).json(), { estimate: null });
  for (const bad of ["", "?place=0", "?place=x", "?place=1.5", "?place=-3", "?place=99999999"]) assert.equal((await ask(bad)).status, 400, bad);
});
