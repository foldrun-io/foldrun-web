// Monthly capacity and the public spots-left route, through web (FOL-770; owner,
// 7-8 Dec 2026): GET /v1/signup/spots answers places left and nothing else, is
// cached a few seconds and limited per address; the first request of a month
// tops the seats up to the operator's capacity, offers the waiting list first
// and mails it; the estimate route gives a range from the capacity. File-mode store.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/signup-capacity.test.ts

import test, { mock } from "node:test";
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
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "cloudagent.example.test";

const { NextRequest } = await import("next/server");
const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
let edition: "hosted" | "self-hosted" = "hosted";
registerPlatform({ edition: () => edition });
const spotsApi = await import("../app/v1/signup/spots/route.ts");
const estimateApi = await import("../app/v1/signup/waitlist/estimate/route.ts");
const { createUser } = await import("../server/users.ts");
const seats = await import("../../foldrun-platform/src/signup-seats.ts");

const PW = "a long and unusual passphrase 42!";
let ip = 0;
const spots = async (addr = `10.8.0.${++ip}`, host = "x") => {
  const res = await spotsApi.GET(new NextRequest(`http://${host}/v1/signup/spots`, { headers: { "x-forwarded-for": addr, host } }));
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
  const file = JSON.parse(fs.readFileSync(path.join(process.env.FOLDRUN_DATA!, ".signup-seats.json"), "utf8")) as { refills?: object };
  assert.deepEqual(file.refills ?? {}, {}, "no refill mark is written");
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

test("a closed self-hosted sign-up is 0, not unlimited (Codex FOL-770 #10)", async () => {
  edition = "self-hosted";
  try {
    process.env.FOLDRUN_OPEN_SIGNUP = "1";
    await seats.setSeats("foldrun", 0, "op");
    spotsApi.forgetSpots();
    assert.equal(await left(), 0, "seats used up: no door open, whatever the edition");
    delete process.env.FOLDRUN_OPEN_SIGNUP;
    await seats.setSeats("foldrun", null, "op");
    spotsApi.forgetSpots();
    assert.equal(await left(), 0, "sign-up closed: 0");
  } finally {
    edition = "hosted";
    process.env.FOLDRUN_OPEN_SIGNUP = "1";
    spotsApi.forgetSpots();
  }
});

test("a paused CloudAgent sign-up makes no offers its links would refuse; the month waits for the pause to lift (Codex FOL-770 #6)", async () => {
  process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_CLOUDAGENT = "2";
  process.env.FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED = "1";
  try {
    await seats.setSeats("cloudagent", 0, "op");
    await seats.joinWaitlist("cloudagent", "paused-1@example.test");
    spotsApi.forgetSpots();
    assert.equal((await (await spots(undefined, "cloudagent.example.test")).json()).spotsLeft, 0);
    assert.equal((await seats.listWaitlist("cloudagent", { status: "invited" })).length, 0, "nobody is offered a seat during the pause");
    delete process.env.FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED;
    spotsApi.forgetSpots();
    await spots(undefined, "cloudagent.example.test");
    assert.deepEqual((await seats.listWaitlist("cloudagent", { status: "invited" })).map((e) => e.email), ["paused-1@example.test"], "the first request after the pause refills");
  } finally {
    delete process.env.FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED;
    delete process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_CLOUDAGENT;
  }
});

test("a refill's offers are all mailed, however long the mail takes: no request waits for it (Codex FOL-770 #9)", async () => {
  process.env.FOLDRUN_SIGNUP_MONTHLY_CAPACITY_FOLDRUN = "3";
  process.env.FOLDRUN_RESEND_API_KEY = "re_test_key";
  await seats.setSeats("foldrun", 0, "op");
  for (const e of ["slow1", "slow2", "slow3"]) {
    await seats.joinWaitlist("foldrun", `${e}@example.test`);
    await new Promise((r) => setTimeout(r, 5));
  }
  const realFetch = globalThis.fetch;
  const mailed: string[] = [];
  // A new month, and a mail service that takes 31 s a message.
  // A month after any the other cases refilled (they run on the real clock), whenever this runs (Codex r1).
  const today = new Date();
  const month = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 3, 1, 0, 0, 1);
  const monthTag = new Date(month).toISOString().slice(0, 7);
  mock.timers.enable({ apis: ["Date"], now: month });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.resend.com/")) return realFetch(input, init);
    mailed.push(JSON.parse(String(init?.body)).to);
    mock.timers.tick(31_000);
    return new Response(JSON.stringify({ id: `m${mailed.length}` }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    spotsApi.forgetSpots();
    await spots();
    const offered = (await seats.listWaitlist("foldrun", { status: "invited" })).filter((e) => e.invitedAt?.startsWith(monthTag)).map((e) => e.email);
    // The month's three, and the seats of earlier offers that ran out unused (FOL-534's rule).
    assert.ok(offered.length >= 3, "the month's seats went to the list");
    assert.deepEqual(mailed.sort(), offered.sort(), "every offer made is mailed");
  } finally {
    globalThis.fetch = realFetch;
    mock.timers.reset();
    delete process.env.FOLDRUN_RESEND_API_KEY;
  }
});

test("the open sign-up routes are open in the API document, and the estimate's place is required (Codex FOL-770 #11)", async () => {
  const { openapiDocument } = await import("../server/openapi.ts");
  const doc = openapiDocument() as { paths: Record<string, Record<string, { security?: unknown[]; parameters: { name?: string; in?: string; required?: boolean }[] }>> };
  for (const [p, m] of [["/v1/signup/spots", "get"], ["/v1/signup/waitlist/estimate", "get"], ["/v1/signup/waitlist", "post"]] as const) assert.deepEqual(doc.paths[p][m].security, [], `${m} ${p} takes no key`);
  const place = doc.paths["/v1/signup/waitlist/estimate"].get.parameters.find((q) => q.in === "query" && q.name === "place");
  assert.equal(place?.required, true);
});
