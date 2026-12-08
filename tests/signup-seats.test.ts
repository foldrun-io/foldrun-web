// Sign-up seats and the waiting list, through web (FOL-534; owner, 8 Dec
// 2026): a stranger's sign-up takes a seat; full refuses every address with
// the closed sentence; an invite and a sign-up link take none; GET /v1/signup
// shows places left and the waiting list; POST /v1/signup/waitlist takes an
// address only while full or closed and answers the same for anyone; the
// console's operations raise the seats to the list first and mark a link
// sign-up joined. File-mode store.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/signup-seats.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-signup-seats-web-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
process.env.FOLDRUN_RUN_ISOLATION = "container";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_SETUP_TOKEN;
delete process.env.FOLDRUN_RESEND_API_KEY;

const { NextRequest } = await import("next/server");
const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
registerPlatform({ edition: () => "hosted" });
const signupApi = await import("../app/v1/signup/route.ts");
const waitlistApi = await import("../app/v1/signup/waitlist/route.ts");
const { createUser, createLinkedAccount, findUser } = await import("../server/users.ts");
const { signupPageState, signupModesSeated } = await import("../server/signup.ts");
const { SIGNUP_LINK_TTL_MS } = await import("../server/auth-tokens.ts");
const seats = await import("../../foldrun-platform/src/signup-seats.ts");

const PW = "a long and unusual passphrase 42!";
const pub = async () => (await (await signupApi.GET(new NextRequest("http://x/v1/signup"))).json()) as { free: boolean; seatsLeft: number | null; waitlist: boolean };
let ip = 0;
const join = async (email: unknown) => {
  const res = await waitlistApi.POST(new NextRequest("http://x/v1/signup/waitlist", { method: "POST", body: JSON.stringify({ email }), headers: { "content-type": "application/json", "x-forwarded-for": `10.9.0.${++ip}` } }));
  await Promise.all([...waitlistApi.inflight]);
  return res;
};

test("an offer holds its seat exactly as long as the sign-up link lives", () => {
  assert.equal(seats.INVITE_HOLD_MS, SIGNUP_LINK_TTL_MS);
});

test("seats: each stranger's sign-up takes one; full refuses every address alike; the page and GET agree", async () => {
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  await createUser("founder@example.test", PW, "founder", { request: "free" }); // the install's first account: no seat
  await seats.setSeats("foldrun", 2, "op");
  assert.deepEqual(await pub(), { free: true, paid: false, plans: [], seatsLeft: 2, waitlist: false });
  await createUser("a@example.test", PW, "team-a", { request: "free" });
  assert.equal((await pub()).seatsLeft, 1);
  await createUser("b@example.test", PW, "team-b", { request: "free" });
  assert.equal(await seats.seatsLeft("foldrun"), 0);
  const p = await pub();
  assert.deepEqual([p.free, p.seatsLeft, p.waitlist], [false, null, true]);
  // A registered address and an unknown one hear the same.
  const refusal = async (email: string) => createUser(email, PW, `t${Math.random().toString(36).slice(2, 8)}`, { request: "free" }).then(() => "made", (e: Error) => e.message);
  assert.equal(await refusal("a@example.test"), "signups are closed on this install");
  assert.equal(await refusal("new@example.test"), "signups are closed on this install");
  const modes = await signupModesSeated(true);
  assert.equal(signupPageState({ inviteGiven: false, inviteValid: false, setupRequired: false, setupGiven: false, modes }), "full");
  // A member joining an existing team takes no seat.
  await createUser("member@example.test", PW, "team-a", { joining: true });
  assert.equal(await seats.seatsLeft("foldrun"), 0);
});

test("the waiting list: only while full or closed; the same answer for anyone; listed once", async () => {
  assert.equal((await join("not an address")).status, 400);
  for (const email of ["w1@example.test", "W1@example.test", "a@example.test", "w2@example.test"]) {
    const res = await join(email);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  }
  const list = await seats.listWaitlist("foldrun");
  assert.deepEqual(list.map((e) => e.email), ["w1@example.test", "w2@example.test"], "a registered address is not listed; a second join keeps the first");
  // Open again: sign up instead.
  await seats.setSeats("foldrun", 5, "op");
  assert.equal((await join("w3@example.test")).status, 409);
  await seats.setSeats("foldrun", 0, "op");
});

test("raising offers the list first; the offer is a sign-up link that takes no seat and marks the entry joined", async () => {
  const r = await seats.raiseSeats("foldrun", 1, "op");
  assert.deepEqual(r.invited.map((e) => e.email), ["w1@example.test"]);
  assert.equal(r.seatsLeft, 0, "the one seat went to the list");
  await createLinkedAccount("w1@example.test", PW, "team-w1", "foldrun");
  assert.ok(await findUser("w1@example.test"));
  assert.equal(await seats.seatsLeft("foldrun"), 0);
  const w1 = (await seats.listWaitlist("foldrun")).find((e) => e.email === "w1@example.test")!;
  assert.equal(w1.status, "joined");
  delete process.env.FOLDRUN_OPEN_SIGNUP;
});

test("an offer is its holder's seat by any door; a waiting-list link works only while its offer is live, on its brand", async () => {
  const { waitlistLinkLive } = await import("../server/waitlist.ts");
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  // w2 waits; one seat goes to w2 and one opens to anyone.
  await seats.setSeats("foldrun", 0, "op");
  const r = await seats.raiseSeats("foldrun", 2, "op");
  assert.deepEqual(r.invited.map((e) => e.email), ["w2@example.test"]);
  assert.equal(r.seatsLeft, 1);
  assert.equal(await waitlistLinkLive({ email: "w2@example.test", from: "waitlist" }, "foldrun"), true);
  assert.equal(await waitlistLinkLive({ email: "w2@example.test", from: "waitlist" }, "cloudagent"), false, "not on the other brand");
  assert.equal(await waitlistLinkLive({ email: "nobody@example.test", from: "waitlist" }, "foldrun"), false);
  assert.equal(await waitlistLinkLive({ email: "nobody@example.test", from: "partner:x" }, "foldrun"), true, "other links unchanged");
  // w2 comes by the ordinary form: the offer is the seat, the public one stays open.
  await createUser("w2@example.test", PW, "team-w2", { request: "free" });
  assert.equal(await seats.seatsLeft("foldrun"), 1);
  assert.equal((await seats.listWaitlist("foldrun")).find((e) => e.email === "w2@example.test")!.status, "joined");
  // A removed offer opens nothing.
  await join("w4@example.test").catch(() => undefined); // open now: 409, so list it by hand
  const { entry } = await seats.joinWaitlist("foldrun", "w5@example.test");
  await seats.inviteEntries("foldrun", [entry.id]);
  assert.equal(await waitlistLinkLive({ email: "w5@example.test", from: "waitlist" }, "foldrun"), true);
  assert.equal((await seats.inviteEntries("foldrun", [entry.id])).length, 1, "an invited entry can be mailed again");
  await seats.removeEntries("foldrun", [entry.id]);
  assert.equal(await waitlistLinkLive({ email: "w5@example.test", from: "waitlist" }, "foldrun"), false);
  delete process.env.FOLDRUN_OPEN_SIGNUP;
});

test("a self-hosted install has no waiting list: closed or full, it says ask whoever runs it", async () => {
  registerPlatform({ edition: () => "self-hosted" as never });
  try {
    await seats.setSeats("foldrun", 0, "op");
    const p = await pub();
    assert.equal(p.waitlist, false);
    assert.equal((await join("sh@example.test")).status, 409);
  } finally {
    registerPlatform({ edition: () => "hosted" });
  }
});
