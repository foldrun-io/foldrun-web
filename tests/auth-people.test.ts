// Sign-in, email change and the second factor (30 Oct 2026 review):
//  - asking to move a login answers the same whether or not the address is
//    taken; the move happens at the link mailed to the new address;
//  - the password counter is not cleared before the whole request went
//    through, and a person may ask five times a day (each asks mails an
//    address they typed, from the platform's sender);
//  - ten wrong six-digit codes in a row pause app codes and mail the owner,
//    a backup code still signs in; every 429 says when to come back;
//  - a closed install refuses a sign-up before the password work;
//  - a field that should be text and is not is a 400, not a 500.
//
//   node --import ./tests/register.mjs --test tests/auth-people.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-auth-people-"));
process.env.FOLDRUN_SECRET_KEY = "auth-people-test-key";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RESEND_API_KEY = "re_test_auth_people";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_TRUST_PROXY;
delete process.env.FOLDRUN_PUBLIC_URL;

// Every mail the platform sends, captured instead of sent.
const mails: { to: string; subject: string; text: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) === "https://api.resend.com/emails") {
    const b = JSON.parse(String(init?.body));
    mails.push({ to: Array.isArray(b.to) ? b.to.join(",") : b.to, subject: b.subject, text: b.text });
    return new Response(JSON.stringify({ id: "m" }), { status: 200 });
  }
  return realFetch(url, init);
}) as typeof fetch;

const { NextRequest } = await import("next/server");
const { createUser, mintSession, findUserById, changePassword, setMfa, verifySession, SESSION_COOKIE } = await import("../server/users.ts");
const { mintToken, CHALLENGE_TTL_MS } = await import("../server/auth-tokens.ts");
const { totp, hashBackup } = await import("../server/totp.ts");
const { rateLimitReset } = await import("@/platform/cache");
const emailRoute = await import("../app/v1/auth/email/route.ts");
const verifyRoute = await import("../app/v1/auth/verify/route.ts");
const mfaVerify = await import("../app/v1/auth/mfa/verify/route.ts");
const login = await import("../app/v1/auth/login/route.ts");
const signup = await import("../app/v1/auth/signup/route.ts");
const nameRoute = await import("../app/v1/auth/name/route.ts");
const { refuseNonText } = await import("../server/auth-input.ts");

const PW = "a long enough password 1";
const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const cookieFor = async (id: string) => `${SESSION_COOKIE}=${(await mintSession((await findUserById(id))!)).value}`;
const askMove = (cookie: string, email: unknown, password: unknown = PW) =>
  emailRoute.POST(new NextRequest("http://x/v1/auth/email", json({ email, password }, { cookie })));
const mailTo = (to: string) => mails.filter((m) => m.to === to);
const linkIn = (text: string) => text.match(/http:\/\/x\/verify\?token=\S+/)?.[0] ?? null;
// Opening the link is the /verify page; pressing its button posts the token (FOL-319).
const click = (url: string) => verifyRoute.POST(new NextRequest("http://x/v1/auth/verify", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: new URL(url).searchParams.get("token") ?? "" }).toString() }));

test("asking to move: the same answer for a taken and a free address, and nothing moves yet", async () => {
  await createUser("taken@people.test", PW, "people-taken", { request: "free" });
  const me = await createUser("mover@people.test", PW, "people-mover", { request: "free" });
  const cookie = await cookieFor(me.id);

  const free = await askMove(cookie, "Fresh@People.test");
  const taken = await askMove(cookie, "taken@people.test");
  assert.equal(free.status, 200);
  assert.equal(taken.status, 200, "a 409 here told anyone which addresses had a login");
  const a = await free.json(), b = await taken.json();
  assert.deepEqual({ ...a, to: "" }, { ...b, to: "" });
  assert.equal(a.pending, true);
  assert.equal(a.to, "fresh@people.test");
  assert.equal((await findUserById(me.id))!.email, "mover@people.test", "the login has not moved");

  // Each address got one mail; only the free one carries a link.
  assert.ok(linkIn(mailTo("fresh@people.test")[0].text), "the free address gets the link");
  assert.equal(mailTo("taken@people.test").length, 1);
  assert.equal(linkIn(mailTo("taken@people.test")[0].text), null, "the taken one is told, with no link");
  assert.equal(mailTo("mover@people.test").length, 0, "the old address hears only when it moves");
});

test("the link moves the login, verifies it, tells the old address, and works once", async () => {
  const me = await createUser("clicker@people.test", PW, "people-clicker", { request: "free" });
  const cookie = await cookieFor(me.id);
  assert.equal((await askMove(cookie, "clicked@people.test")).status, 200);
  const url = linkIn(mailTo("clicked@people.test").at(-1)!.text)!;

  const r = await click(url);
  assert.match(r.headers.get("location") ?? "", /\/dashboard\?verified=1$/);
  const after = (await findUserById(me.id))!;
  assert.equal(after.email, "clicked@people.test");
  assert.ok(after.emailVerifiedAt, "clicking from the new inbox proves it");
  for (let i = 0; i < 100 && !mailTo("clicker@people.test").length; i++) await new Promise((res) => setTimeout(res, 10));
  assert.match(mailTo("clicker@people.test")[0]?.subject ?? "", /login address was changed/);

  assert.match((await click(url)).headers.get("location") ?? "", /verify=invalid/, "used once");
});

test("a used link stays dead after the login moves back (A → B → A)", async () => {
  // Codex, 30 Oct 2026: "still at the old address" was the single-use mark,
  // so moving back made the first link good again for whoever kept it.
  const me = await createUser("roundtrip@people.test", PW, "people-roundtrip", { request: "free" });
  assert.equal((await askMove(await cookieFor(me.id), "roundtrip-b@people.test")).status, 200);
  const there = linkIn(mailTo("roundtrip-b@people.test").at(-1)!.text)!;
  assert.match((await click(there)).headers.get("location") ?? "", /verified=1/);
  assert.equal((await askMove(await cookieFor(me.id), "roundtrip@people.test")).status, 200);
  const back = linkIn(mailTo("roundtrip@people.test").filter((m) => linkIn(m.text)).at(-1)!.text)!;
  assert.match((await click(back)).headers.get("location") ?? "", /verified=1/);
  assert.equal((await findUserById(me.id))!.email, "roundtrip@people.test");

  assert.match((await click(there)).headers.get("location") ?? "", /verify=invalid/, "the first link is spent");
  assert.equal((await findUserById(me.id))!.email, "roundtrip@people.test", "and did not move it again");
});

test("two links asked for at once: the first click spends the other", async () => {
  const me = await createUser("twolinks@people.test", PW, "people-twolinks", { request: "free" });
  const cookie = await cookieFor(me.id);
  await askMove(cookie, "twolinks-1@people.test");
  await askMove(cookie, "twolinks-2@people.test");
  const one = linkIn(mailTo("twolinks-1@people.test").at(-1)!.text)!;
  const two = linkIn(mailTo("twolinks-2@people.test").at(-1)!.text)!;
  assert.match((await click(one)).headers.get("location") ?? "", /verified=1/);
  assert.match((await click(two)).headers.get("location") ?? "", /verify=invalid/);
  assert.equal((await findUserById(me.id))!.email, "twolinks-1@people.test");
});

test("a password change since the request cancels the move", async () => {
  const me = await createUser("cancel@people.test", PW, "people-cancel", { request: "free" });
  assert.equal((await askMove(await cookieFor(me.id), "cancelled@people.test")).status, 200);
  const url = linkIn(mailTo("cancelled@people.test").at(-1)!.text)!;
  await changePassword(me.id, PW, "another long password 2");
  assert.match((await click(url)).headers.get("location") ?? "", /verify=invalid/);
  assert.equal((await findUserById(me.id))!.email, "cancel@people.test");
});

test("the password counter is not cleared before the request went through", async () => {
  const me = await createUser("counter@people.test", PW, "people-counter", { request: "free" });
  const cookie = await cookieFor(me.id);
  for (let i = 0; i < 5; i++) assert.equal((await askMove(cookie, "x@people.test", "wrong password!!")).status, 400);
  // Right password, but no address: the request did not go through.
  assert.equal((await askMove(cookie, "not an address")).status, 400);
  const r = await askMove(cookie, "y@people.test");
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
});

test("five moves asked for a day, then a 429 that says when", async () => {
  const me = await createUser("daily@people.test", PW, "people-daily", { request: "free" });
  const cookie = await cookieFor(me.id);
  for (let i = 1; i <= 5; i++) assert.equal((await askMove(cookie, `daily${i}@people.test`)).status, 200, `request ${i}`);
  const sixth = await askMove(cookie, "daily6@people.test");
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers.get("retry-after")) > 60 * 60, "the day's window, not the quarter hour's");
  assert.equal(mailTo("daily6@people.test").length, 0, "no mail past the cap");
});

test("an install that sends no mail refuses the move and says how to set mail up (30 Oct 2026)", async () => {
  const me = await createUser("nomail@people.test", PW, "people-nomail", { request: "free" });
  const cookie = await cookieFor(me.id);
  delete process.env.FOLDRUN_RESEND_API_KEY;
  try {
    const r = await askMove(cookie, "nomail-new@people.test");
    assert.equal(r.status, 409);
    const body = (await r.json()) as { error: string; code: string };
    assert.equal(body.code, "mail_not_configured");
    assert.match(body.error, /RESEND_API_KEY/);
    assert.match(body.error, /FOLDRUN_RESEND_API_KEY/);
    assert.equal((await findUserById(me.id))!.email, "nomail@people.test", "the login has not moved");
    // A taken address gets the same refusal: no oracle on this path either.
    await createUser("nomail-taken@people.test", PW, "people-nomail-taken", { request: "free" });
    assert.equal((await askMove(cookie, "nomail-taken@people.test")).status, 409);
  } finally {
    process.env.FOLDRUN_RESEND_API_KEY = "re_test_auth_people";
  }
});

// ------------------------------------------------------------------ MFA

const SECRET = "JBSWY3DPEHPK3PXP";
/** A challenge as the password sign-in mints it: bound to the password as it is now (FOL-316). */
const verifyCode = async (userId: string, code: string) => {
  const { findUserById: byId } = await import("../server/users.ts");
  const { hashFingerprint: fp } = await import("../server/auth-tokens.ts");
  const h = fp((await byId(userId))!.hash);
  return mfaVerify.POST(new NextRequest("http://x/v1/auth/mfa/verify", json({ challenge: mintToken("mfa-challenge", { u: userId, h }, CHALLENGE_TTL_MS), code })));
};
/** A six-digit code the app would not show now or either side of now. */
const wrongCode = (i: number) => {
  const near = new Set([-1, 0, 1].map((w) => totp(SECRET, Date.now() + w * 30_000)));
  for (let n = i; ; n++) {
    const c = String(100000 + ((n * 7919) % 900000));
    if (!near.has(c)) return c;
  }
};

test("ten wrong app codes in a row pause app codes, mail the owner, and a backup code still signs in", async () => {
  const me = await createUser("mfa-lock@people.test", PW, "people-mfa-lock", { request: "free" });
  await setMfa(me.id, { secret: SECRET, backupHashes: [hashBackup("abcde-fghjk")] });
  for (let i = 0; i < 10; i++) {
    await rateLimitReset(`mfa:${me.id}`); // past the five-minute throttle, which is tested below
    assert.equal((await verifyCode(me.id, wrongCode(i))).status, 401, `wrong code ${i + 1}`);
  }
  await rateLimitReset(`mfa:${me.id}`);
  const paused = await verifyCode(me.id, totp(SECRET));
  assert.equal(paused.status, 429, "even the right app code waits");
  assert.ok(Number(paused.headers.get("retry-after")) > 60 * 60);

  for (let i = 0; i < 100 && !mailTo("mfa-lock@people.test").length; i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(mailTo("mfa-lock@people.test").length, 1, "the owner is told, once");

  const backup = await verifyCode(me.id, "ABCDE FGHJK");
  assert.equal(backup.status, 200, "a backup code is the way back in");
  assert.equal((await backup.json()).backupUsed, true);
  // And the sign-in that worked starts the count over.
  assert.equal((await verifyCode(me.id, totp(SECRET))).status, 200);
});

test("the five-minute throttle's 429 says when to come back", async () => {
  const me = await createUser("mfa-throttle@people.test", PW, "people-mfa-throttle", { request: "free" });
  await setMfa(me.id, { secret: SECRET, backupHashes: [] });
  for (let i = 0; i < 6; i++) await verifyCode(me.id, wrongCode(100 + i));
  const r = await verifyCode(me.id, wrongCode(200));
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
});

// --------------------------------------------------------- sign-up, input

test("a closed install refuses a sign-up before it looks at the password", async () => {
  process.env.FOLDRUN_OPEN_SIGNUP = "0";
  try {
    // "short" would fail the password policy first if that still ran first.
    const r = await signup.POST(new NextRequest("http://x/v1/auth/signup", json({ email: "stranger@people.test", password: "short", organization: "stranger" })));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, "signups are closed on this install");
  } finally {
    process.env.FOLDRUN_OPEN_SIGNUP = "1";
  }
});

test("a field that should be text and is not is a 400, not a 500", async () => {
  const l = await login.POST(new NextRequest("http://x/v1/auth/login", json({ email: 1, password: "x" })));
  assert.equal(l.status, 400);
  assert.equal((await l.json()).error, "email must be text");
  const s = await signup.POST(new NextRequest("http://x/v1/auth/signup", json({ email: ["a@b.c"], password: PW })));
  assert.equal(s.status, 400);
  const me = await createUser("typed@people.test", PW, "people-typed", { request: "free" });
  const n = await nameRoute.POST(new NextRequest("http://x/v1/auth/name", json({ firstName: 5 }, { cookie: await cookieFor(me.id) })));
  assert.equal(n.status, 400);
  assert.equal((await askMove(await cookieFor(me.id), { a: 1 })).status, 400);
  // The guard itself: absent and null are left to the route.
  assert.equal(refuseNonText({ id: null }, "id"), null);
  assert.equal(refuseNonText({}, "id"), null);
  assert.equal(refuseNonText({ id: 5 }, "id")?.status, 400);
});

test("opening a confirmation link changes nothing: a mail scanner's GET is sent to the page that asks (FOL-319)", async () => {
  const { verifyLink } = await import("../server/auth-flows.ts");
  const u = await createUser(`scan${Date.now().toString(36)}@example.test`, "a password nobody guesses 4", `scan${Date.now().toString(36)}`, { request: "free" });
  const link = verifyLink("http://x", u);
  assert.match(link, /^http:\/\/x\/verify\?token=/, "the mail links the page, not the route");
  const old = await verifyRoute.GET(new NextRequest(`http://x/v1/auth/verify?token=${encodeURIComponent(new URL(link).searchParams.get("token")!)}`));
  assert.equal(old.status, 303);
  assert.match(old.headers.get("location") ?? "", /\/verify\?token=/);
  assert.equal((await findUserById(u.id))!.emailVerifiedAt ?? null, null, "still unconfirmed after the GET");
  const pressed = await click(link);
  assert.match(pressed.headers.get("location") ?? "", /verified=1/);
  assert.ok((await findUserById(u.id))!.emailVerifiedAt);
});

test("the /verify page's messages show the address it confirms, or both addresses of a move (FOL-319)", async () => {
  // A plain {email} value with $el() rendered blank ("Confirm that  is yours", Codex): the messages use tags.
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { $rich, $el } = await import("@/i18n");
  const html = (n: unknown) => renderToStaticMarkup(React.createElement(React.Fragment, null, n as never)).replace(/<[^>]+>/g, "");
  assert.equal(html($rich("auth.verify-page.confirmThatIsYours", { email: $el(React.createElement("span", null, "ana@example.test")) })), "Confirm that ana@example.test is yours to activate your profile.");
  assert.equal(html($rich("auth.verify-page.moveFromTo", { from: $el(React.createElement("span", null, "a@x.test")), to: $el(React.createElement("span", null, "b@x.test")) })), "Move your foldrun login from a@x.test to b@x.test.");
  const src = fs.readFileSync(path.join(import.meta.dirname, "../app/(auth)/verify/page.tsx"), "utf8");
  assert.match(src, /referrer: "strict-origin"/, "the token in the URL goes in no Referer, and the POST keeps its Origin");
  assert.match(src, /typeof raw === "string"/, "a repeated ?token= is no link, not a 500");
});

test("a malformed confirm (a null JSON body) is an invalid link, not a 500", async () => {
  const r = await verifyRoute.POST(new NextRequest("http://x/v1/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: "null" }));
  assert.equal(r.status, 303);
  assert.match(r.headers.get("location") ?? "", /verify=invalid/);
});

test("a signed-in browser pressing the button passes the proxy's cross-site check and keeps its session (FOL-319)", async () => {
  const { crossSiteWrite } = await import("../server/csrf.ts");
  const stamp = Date.now().toString(36);
  const u = await createUser(`btn${stamp}@example.test`, "a password nobody guesses 6", `btn${stamp}`, { request: "free" });
  const cookie = await cookieFor(u.id);
  const press = (origin: string) => new NextRequest("https://app.example.test/v1/auth/verify", { method: "POST", headers: { host: "app.example.test", origin, "sec-fetch-site": origin === "null" ? "cross-site" : "same-origin", cookie, "content-type": "application/x-www-form-urlencoded" }, body: "token=x" });
  assert.equal(crossSiteWrite(press("https://app.example.test")), null, "strict-origin: the POST carries our origin and passes");
  assert.ok(crossSiteWrite(press("null")), "why not no-referrer: Origin null with a cookie is refused");
  const { emailChangeLink } = await import("../server/auth-flows.ts");
  const link = emailChangeLink("http://x", (await findUserById(u.id))!, `moved${stamp}@example.test`);
  const r = await verifyRoute.POST(new NextRequest("http://x/v1/auth/verify", { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: new URL(link).searchParams.get("token")! }).toString() }));
  assert.match(r.headers.get("location") ?? "", /verified=1/);
  assert.equal((await findUserById(u.id))!.email, `moved${stamp}@example.test`);
  assert.ok(await verifySession(cookie.split("=")[1]), "the browser that pressed Move keeps its session");
});
