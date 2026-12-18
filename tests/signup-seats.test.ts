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
const { createUser, createLinkedAccount, findUser, setEmailVerified } = await import("../server/users.ts");
const { signupPageState, signupModesSeated } = await import("../server/signup.ts");
const { SIGNUP_LINK_TTL_MS } = await import("../server/auth-tokens.ts");
const seats = await import("../../foldrun-platform/src/signup-seats.ts");

const PW = "a long and unusual passphrase 42!";
const ref = (e: { id: string; invitedAt: string | null }) => ({ id: e.id, at: Date.parse(e.invitedAt!) });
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

test("seats: each stranger's confirmed sign-up takes one; full refuses every address alike; the page and GET agree", async () => {
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  await createUser("founder@example.test", PW, "founder", { request: "free" }); // the install's first account: no seat
  await seats.setSeats("foldrun", 2, "op");
  assert.deepEqual(await pub(), { free: true, paid: false, plans: [], seatsLeft: 2, waitlist: false });
  // The form does not prove the address, so its seat is taken when the address is confirmed.
  await createUser("a@example.test", PW, "team-a", { request: "free" });
  assert.equal((await pub()).seatsLeft, 2);
  await setEmailVerified((await findUser("a@example.test"))!.id);
  assert.equal((await pub()).seatsLeft, 1);
  await createUser("b@example.test", PW, "team-b", { request: "free" });
  await setEmailVerified((await findUser("b@example.test"))!.id);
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
  await createLinkedAccount("w1@example.test", PW, "team-w1", "foldrun", { waitlistOffer: ref(r.invited[0]) });
  assert.ok(await findUser("w1@example.test"));
  assert.equal(await seats.seatsLeft("foldrun"), 0);
  const w1 = (await seats.listWaitlist("foldrun")).find((e) => e.email === "w1@example.test")!;
  assert.equal(w1.status, "joined");
  delete process.env.FOLDRUN_OPEN_SIGNUP;
});

test("an offer is its holder's seat by any door; a waiting-list link redeems its own offer, live, on its brand", async () => {
  const { waitlistLinkCheck, offerFrom } = await import("../server/waitlist.ts");
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  // w2 waits; one seat goes to w2 and one opens to anyone.
  await seats.setSeats("foldrun", 0, "op");
  const r = await seats.raiseSeats("foldrun", 2, "op");
  assert.deepEqual(r.invited.map((e) => e.email), ["w2@example.test"]);
  assert.equal(r.seatsLeft, 1);
  const w2 = r.invited[0];
  // The same address holds an offer on CloudAgent too: neither brand's link opens the other's.
  await seats.setSeats("cloudagent", 0, "op");
  await seats.joinWaitlist("cloudagent", "w2@example.test");
  const [ca] = (await seats.raiseSeats("cloudagent", 1, "op")).invited;
  assert.deepEqual(await waitlistLinkCheck({ email: "w2@example.test", from: offerFrom("foldrun", w2.id, ref(w2).at) }, "foldrun"), { ok: true, offer: ref(w2) });
  assert.equal((await waitlistLinkCheck({ email: "w2@example.test", from: offerFrom("foldrun", w2.id, ref(w2).at) }, "cloudagent")).ok, false, "a foldrun link on CloudAgent's host");
  assert.equal((await waitlistLinkCheck({ email: "w2@example.test", from: offerFrom("cloudagent", w2.id, ref(w2).at) }, "cloudagent")).ok, false, "another entry's id");
  assert.equal((await waitlistLinkCheck({ email: "w2@example.test", from: offerFrom("cloudagent", ca.id, ref(ca).at) }, "cloudagent")).ok, true);
  assert.equal((await waitlistLinkCheck({ email: "w2@example.test", from: "waitlist" }, "foldrun")).ok, false, "a link naming no offer");
  assert.deepEqual(await waitlistLinkCheck({ email: "nobody@example.test", from: "partner:x" }, "foldrun"), { ok: true }, "other links unchanged");
  // w2 comes by the ordinary form: the offer is the seat, the public one stays open; and CloudAgent's
  // offer, now unusable (the address has a login), gives its seat back.
  await createUser("w2@example.test", PW, "team-w2", { request: "free" });
  assert.equal(await seats.seatsLeft("foldrun"), 1);
  assert.equal(await seats.seatsLeft("cloudagent"), 1, "the CloudAgent offer's seat came back");
  assert.equal((await seats.listWaitlist("foldrun")).find((e) => e.email === "w2@example.test")!.status, "joined");
  assert.equal((await seats.listWaitlist("cloudagent")).find((e) => e.email === "w2@example.test")!.status, "joined");
  // An offer removed after its link was checked opens nothing: the users write checks it again.
  const { entry } = await seats.joinWaitlist("foldrun", "w5@example.test");
  const [w5] = await seats.inviteEntries("foldrun", [entry.id]);
  assert.equal((await seats.inviteEntries("foldrun", [entry.id])).length, 1, "an invited entry can be mailed again");
  await seats.removeEntries("foldrun", [entry.id]);
  await assert.rejects(createLinkedAccount("w5@example.test", PW, "team-w5", "foldrun", { waitlistOffer: ref(w5) }), /no longer valid/);
  assert.equal(await findUser("w5@example.test"), null);
  // A hold that ran out before any raise: its holder takes a public seat, and the held one comes back.
  const { entry: w6 } = await seats.joinWaitlist("foldrun", "w6@example.test");
  await seats.inviteEntries("foldrun", [w6.id], new Date(Date.now() - seats.INVITE_HOLD_MS - 1000));
  assert.deepEqual(await seats.inviteEntries("foldrun", [w6.id]), [], "past its hold: not mailed again");
  const before = (await seats.seatsLeft("foldrun"))!;
  await createUser("w6@example.test", PW, "team-w6", { request: "free" });
  assert.equal(await seats.seatsLeft("foldrun"), before + 1, "the lapsed one is given back now; the public seat waits for the address's confirmation");
  await setEmailVerified((await findUser("w6@example.test"))!.id);
  assert.equal(await seats.seatsLeft("foldrun"), before, "one public seat taken, the lapsed one given back");
  delete process.env.FOLDRUN_OPEN_SIGNUP;
});

test("the waiting-list mail is in the reader's language, with the day the offer ends", async () => {
  const { joinedMail, inviteMail } = await import("../server/waitlist.ts");
  const until = new Date("2026-12-15T12:00:00Z");
  assert.match(inviteMail("foldrun", "https://x/signup?link=t", until, "en").text, /until 15 December 2026/);
  const fa = inviteMail("cloudagent", "https://x/signup?link=t", until, "fa");
  assert.match(fa.subject, /CloudAgent/);
  assert.match(fa.text, /https:\/\/x\/signup\?link=t/);
  assert.match(fa.text, /آذر/, "a Jalali date");
  assert.match(joinedMail("foldrun", 12, "fa").text, /فهرست انتظار.*۱۲/s);
  assert.match(joinedMail("foldrun", 12).text, /number 12 in line/);
});

test("a self-hosted install has no waiting list: closed or full, it says ask whoever runs it", async () => {
  registerPlatform({ edition: () => "self-hosted" as never });
  try {
    await seats.setSeats("foldrun", 0, "op");
    const p = await pub();
    assert.equal(p.waitlist, false);
    assert.equal((await join("sh@example.test")).status, 404, "no waiting list here: not 'sign-up is open'");
  } finally {
    registerPlatform({ edition: () => "hosted" });
  }
});

test("full: the password sign-up says closed for every address, before any per-address limit or code", async () => {
  const signupRoute = await import("../app/v1/auth/signup/route.ts");
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  await seats.setSeats("foldrun", 0, "op");
  const post = (mod: { POST: (r: InstanceType<typeof NextRequest>) => Promise<Response> }, path: string, body: unknown, n: number) =>
    mod.POST(new NextRequest(`http://x${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": `10.8.${n}.1` } }));
  // Past the per-address budget (5): still the closed sentence, never "too many tries".
  const answers = new Set<string>();
  for (let n = 0; n < 8; n++) {
    const res = await post(signupRoute, "/v1/auth/signup", { email: "busy@example.test", password: PW, organization: "busy" }, n);
    answers.add(`${res.status} ${(await res.json()).error}`);
  }
  const fresh = await post(signupRoute, "/v1/auth/signup", { email: "fresh@example.test", password: PW, organization: "fresh" }, 99);
  answers.add(`${fresh.status} ${(await fresh.json()).error}`);
  assert.equal(answers.size, 1, [...answers].join(" | "));
  assert.match([...answers][0], /closed/);
  // A made-up invite or link is no exemption: still the closed sentence, and the address's budget untouched.
  const fake = await post(signupRoute, "/v1/auth/signup", { email: "fresh@example.test", password: PW, invite: "not-a-real-invite" }, 98);
  assert.match((await fake.json()).error, /closed/);
  const fakeLink = await post(signupRoute, "/v1/auth/signup", { email: "fresh@example.test", password: PW, link: "not-a-real-link" }, 97);
  assert.match((await fakeLink.json()).error, /closed/);
  // A real link, sent with another address: says whose it is, and spends no budget.
  const { signupLinkUrl } = await import("../server/signup-links.ts");
  const token = new URL(signupLinkUrl("https://dash.example.test", { email: "someone@example.test", from: "partner:x" })).searchParams.get("link")!;
  const borrowed = await post(signupRoute, "/v1/auth/signup", { email: "fresh@example.test", password: PW, link: token }, 96);
  assert.match((await borrowed.json()).error, /this link is for someone@example\.test/);
  delete process.env.FOLDRUN_OPEN_SIGNUP;
});

test("joining from a Persian page keeps Persian for the mail; the person's own choice of English wins", async () => {
  process.env.FOLDRUN_FA_HOSTS = "dash.example.ir";
  try {
    await seats.setSeats("foldrun", 0, "op");
    const ask = async (email: string, cookie?: string) => {
      const res = await waitlistApi.POST(new NextRequest("http://dash.example.ir/v1/signup/waitlist", { method: "POST", body: JSON.stringify({ email }), headers: { host: "dash.example.ir", "content-type": "application/json", "x-forwarded-for": `10.7.0.${++ip}`, ...(cookie ? { cookie } : {}) } }));
      await Promise.all([...waitlistApi.inflight]);
      return res.status;
    };
    assert.equal(await ask("fa1@example.test"), 200);
    assert.equal(await ask("en1@example.test", "foldrun_locale=en"), 200);
    const list = await seats.listWaitlist("foldrun");
    assert.equal(list.find((e) => e.email === "fa1@example.test")!.locale, "fa");
    assert.equal(list.find((e) => e.email === "en1@example.test")!.locale, "en");
  } finally {
    delete process.env.FOLDRUN_FA_HOSTS;
  }
});

test("mailing offers: an address with a login is skipped (a seat back only under a limit); past the time budget the rest wait to be sent again", async () => {
  const { mailInvites } = await import("../server/waitlist.ts");
  await seats.setSeats("foldrun", null, "op"); // no limit: nothing to give back
  const { entry: had } = await seats.joinWaitlist("foldrun", "a@example.test"); // a@ has a login (above)
  const offered = await seats.inviteEntries("foldrun", [had.id]);
  const r = await mailInvites("foldrun", offered);
  assert.deepEqual([r.skipped, r.returned, r.sent], [1, 0, 0]);
  const { entry: late } = await seats.joinWaitlist("foldrun", "late@example.test");
  const lateOffer = await seats.inviteEntries("foldrun", [late.id]);
  const timed = await mailInvites("foldrun", lateOffer, { budgetMs: -1 });
  assert.deepEqual([timed.sent, timed.failed], [0, [late.id]]);
});
