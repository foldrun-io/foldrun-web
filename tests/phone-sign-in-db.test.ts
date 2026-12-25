// Mobile numbers: sign-in by SMS code, the passwordless sign-up, and a number
// added in Profile (FOL-531). The codes live in Postgres, so this runs against it.
//
//   FOLDRUN_RUN_ISOLATION=container FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/phone-sign-in-db.test.ts
//
// Melipayamak and Twilio are stand-ins on fetch: every text is captured with the
// provider that carried it. What it holds: CloudAgent's host texts through
// Melipayamak only and foldrun's through Twilio only; a brand with no provider
// offers no number (404, `phone: false`); the D465 limits per number and per
// network address; wrong, expired and replayed codes; a number belongs to one
// person; numbers in E.164 whatever way they were typed; the new sign-up; the
// old password sign-up still works.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-phone-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_CODE_FAIL_FLOOR_MS = "0";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION ??= "container";
process.env.FOLDRUN_RESEND_API_KEY = "re_test_phone";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.test";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.test";
process.env.FOLDRUN_TRUST_PROXY = "1"; // the per-address limits read x-real-ip
const MELIPAYAMAK_KEY = "cloudagent:" + "not-a-real-key";
const TWILIO_SID = "AC" + "0123456789abcdef0123456789abcdef";
const TWILIO_TOKEN = "fedcba98" + "76543210fedcba9876543210";
const configure = (on: { melipayamak?: boolean; twilio?: boolean }) => {
  if (on.melipayamak) {
    process.env.FOLDRUN_CLOUDAGENT_MELIPAYAMAK_KEY = MELIPAYAMAK_KEY;
    process.env.FOLDRUN_CLOUDAGENT_MELIPAYAMAK_TEMPLATE = "4321";
  } else {
    delete process.env.FOLDRUN_CLOUDAGENT_MELIPAYAMAK_KEY;
    delete process.env.FOLDRUN_CLOUDAGENT_MELIPAYAMAK_TEMPLATE;
  }
  if (on.twilio) {
    process.env.FOLDRUN_TWILIO_ACCOUNT_SID = TWILIO_SID;
    process.env.FOLDRUN_TWILIO_AUTH_TOKEN = TWILIO_TOKEN;
    process.env.FOLDRUN_TWILIO_SENDER = "+15005550006";
  } else {
    delete process.env.FOLDRUN_TWILIO_ACCOUNT_SID;
    delete process.env.FOLDRUN_TWILIO_AUTH_TOKEN;
    delete process.env.FOLDRUN_TWILIO_SENDER;
  }
};
configure({ melipayamak: true, twilio: true });
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

/** Mail and texts, captured. */
const mails: Array<{ to: string; subject: string; text: string }> = [];
const texts: Array<{ provider: "melipayamak" | "twilio"; to: string; code: string; url: string; auth?: string }> = [];
let textAnswer: { status: number; body: unknown } | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = String(input);
  if (u.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}")) as { to: string | string[]; subject: string; text: string };
    mails.push({ to: ([] as string[]).concat(b.to)[0], subject: b.subject, text: b.text });
    return new Response(JSON.stringify({ id: "m_1" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (u.startsWith("https://rest.payamak-panel.com/")) {
    const p = new URLSearchParams(String(init?.body ?? ""));
    texts.push({ provider: "melipayamak", to: p.get("to") ?? "", code: p.get("text") ?? "", url: u, auth: `${p.get("username")}:${p.get("password")} ${p.get("bodyId")}` });
    const a = textAnswer ?? { status: 200, body: { Value: "5890123456789012345", RetStatus: 1, StrRetStatus: "Ok" } };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }
  if (u.startsWith("https://api.twilio.com/")) {
    const p = new URLSearchParams(String(init?.body ?? ""));
    texts.push({ provider: "twilio", to: p.get("To") ?? "", code: (p.get("Body") ?? "").match(/\b(\d{6})\b/)?.[1] ?? "", url: u, auth: new Headers(init?.headers).get("authorization") ?? "" });
    const a = textAnswer ?? { status: 201, body: { sid: "SM1", status: "queued" } };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const CA = "dash.cloudagent.test";
const IO = "dash.foldrun.test";
let ipN = 1;
/** A caller of its own: the limits per network address count by it. */
const freshIp = () => `10.9.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;

async function world() {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  // A throwaway database: numbers from an earlier run of this file are no one's now.
  const { orm, users: usersT, contactCodes, sql } = await import("@/platform/orm");
  await orm()!.update(usersT).set({ phone: null, phoneVerifiedAt: null }).where(sql`${usersT.phone} is not null`);
  await orm()!.delete(contactCodes);
  const { NextRequest } = await import("next/server");
  const users = await import("../server/users.ts");
  const loginCode = await import("../app/v1/auth/login/code/route.ts");
  const loginVerify = await import("../app/v1/auth/login/code/verify/route.ts");
  const signupCode = await import("../app/v1/auth/signup/code/route.ts");
  const signupVerify = await import("../app/v1/auth/signup/code/verify/route.ts");
  const signupOld = await import("../app/v1/auth/signup/route.ts");
  const phoneRoute = await import("../app/v1/auth/phone/route.ts");
  const phoneVerify = await import("../app/v1/auth/phone/verify/route.ts");
  const codes = await import("../server/login-codes.ts");
  const contact = await import("../server/contact-codes.ts");
  const sms = await import("../server/sms.ts");
  const sessions = await import("../server/sessions.ts");

  function req(pathname: string, o: { body?: unknown; cookie?: string; host?: string; ip?: string; method?: string } = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", host: o.host ?? IO };
    if (o.cookie) headers.cookie = o.cookie;
    if (o.ip) headers["x-real-ip"] = o.ip;
    return new NextRequest(`https://${o.host ?? IO}${pathname}`, { method: o.method ?? "POST", headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
  }
  let n = 0;
  async function person(o: { phone?: string } = {}) {
    const tenant = `ph${(n++).toString(36)}${Date.now().toString(36)}`;
    const email = `owner@${tenant}.test`;
    const user = await users.createUser(email, "a long enough password here 1", tenant, { request: "free" });
    await users.setEmailVerified(user.id);
    if (o.phone) assert.equal(await contact.setUserPhone(user.id, o.phone), "ok");
    return { tenant, email, user };
  }
  const browser = () => `${codes.CHALLENGE_COOKIE}=${codes.newChallenge()}`;
  const askLogin = async (body: unknown, cookie: string, host = IO, ip?: string) => {
    const res = await loginCode.POST(req("/v1/auth/login/code", { body, cookie, host, ip }));
    await Promise.all([...loginCode.inflight]);
    return res;
  };
  const answerLogin = (body: unknown, cookie: string, host = IO) => loginVerify.POST(req("/v1/auth/login/code/verify", { body, cookie, host }));
  const sessionOf = async (u: { id: string }) => {
    const fresh = await users.findUserById(u.id);
    const s = await users.mintSession(fresh!, "test", { method: "email-code" });
    return `${users.SESSION_COOKIE}=${s.value}`;
  };
  return { NextRequest, users, loginCode, loginVerify, signupCode, signupVerify, signupOld, phoneRoute, phoneVerify, codes, contact, sms, sessions, req, person, browser, askLogin, answerLogin, sessionOf };
}

const lastText = () => texts[texts.length - 1];

test("CloudAgent's host texts through Melipayamak only, foldrun's through Twilio only; the code signs in once, as an SMS code", opts, async () => {
  const w = await world();
  const ca = await w.person({ phone: "+989121230001" });
  const io = await w.person({ phone: "+14155550101" });
  const before = texts.length;
  const b1 = w.browser();
  // Typed the way people type it, Persian digits and all: one number.
  assert.equal((await w.askLogin({ phone: "۰۹۱۲ ۱۲۳ ۰۰۰۱" }, b1, CA)).status, 200);
  assert.equal(texts.length, before + 1);
  assert.equal(lastText().provider, "melipayamak");
  assert.equal(lastText().to, "09121230001", "Melipayamak gets the number as dialled at home");
  assert.equal(lastText().url, "https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumber", "nothing secret in the address");
  assert.equal(lastText().auth, `${MELIPAYAMAK_KEY} 4321`, "its own account and template");
  const caCode = lastText().code;
  const ok = await w.answerLogin({ phone: "+989121230001", code: caCode }, b1, CA);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie") ?? "", /foldrun_session=/);
  const list = await w.sessions.listSessions(ca.user.id);
  assert.equal(list.at(-1)?.method, "sms-code");
  // Spent: the same code again is refused.
  assert.equal((await w.answerLogin({ phone: "+989121230001", code: caCode }, b1, CA)).status, 401);

  const b2 = w.browser();
  assert.equal((await w.askLogin({ phone: "+1 (415) 555-0101" }, b2, IO)).status, 200);
  assert.equal(lastText().provider, "twilio");
  assert.equal(lastText().to, "+14155550101");
  assert.match(lastText().auth ?? "", /^Basic /);
  assert.equal((await w.answerLogin({ phone: "+14155550101", code: lastText().code }, b2, IO)).status, 200);
  // Never across: an Iranian number on foldrun's host still goes through Twilio, a foreign one on CloudAgent's is refused.
  assert.equal((await w.askLogin({ phone: "+14155550101" }, w.browser(), CA)).status, 400);
  assert.ok(texts.slice(before).every((t) => (t.provider === "melipayamak") === t.to.startsWith("09")), "no text crossed brands");
  void io;
});

test("an unknown number gets the same answer and no text; a texted code is never an emailed one", opts, async () => {
  const w = await world();
  const p = await w.person({ phone: "+989121230002" });
  const before = texts.length;
  const res = await w.askLogin({ phone: "09129999999" }, w.browser(), CA);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.equal(texts.length, before, "nothing texted to a number nobody holds");
  const b = w.browser();
  await w.askLogin({ phone: "09121230002" }, b, CA);
  const code = lastText().code;
  assert.equal((await w.answerLogin({ email: p.email, code }, b, CA)).status, 401, "the texted code is no emailed code");
  assert.equal((await w.answerLogin({ phone: "09121230002", code }, w.browser(), CA)).status, 401, "nor from another browser");
  assert.equal((await w.answerLogin({ phone: "09121230002", code }, b, CA)).status, 200);
});

test("three wrong codes spend it; an expired code is refused; every failure is one answer", opts, async () => {
  const w = await world();
  await w.person({ phone: "+989121230003" });
  const b = w.browser();
  await w.askLogin({ phone: "09121230003" }, b, CA);
  const code = lastText().code;
  const wrong = code === "000000" ? "111111" : "000000";
  const bodies = new Set<string>();
  for (let i = 0; i < 3; i++) {
    const r = await w.answerLogin({ phone: "09121230003", code: wrong }, b, CA);
    assert.equal(r.status, 401);
    bodies.add(JSON.stringify(await r.json()));
  }
  const spent = await w.answerLogin({ phone: "09121230003", code }, b, CA);
  assert.equal(spent.status, 401, "the right one after three wrong");
  bodies.add(JSON.stringify(await spent.json()));
  assert.equal(bodies.size, 1, "one sentence for wrong and spent");
  // Expiry, through the module with a clock.
  const p = await w.person({ phone: "+989121230004" });
  const challenge = w.codes.newChallenge();
  const t0 = Date.now();
  // Stand-in budget: the limits have their own test.
  assert.equal(await w.codes.requestCode("+989121230004", challenge, t0, async () => true, undefined, "cloudagent", "sms"), "sent");
  const c = lastText().code;
  assert.deepEqual(await w.codes.verifyCode("+989121230004", c, challenge, t0 + w.codes.CODE_MS + 1, "sms"), { ok: false, reason: "expired" });
  void p;
});

test("at most 5 texts a day to one number, whoever asks (D465); a refused text leaves no code", opts, async () => {
  const w = await world();
  const p = await w.person({ phone: "+989121230005" });
  const before = texts.length;
  for (let i = 0; i < 7; i++) {
    const res = await w.askLogin({ phone: "09121230005" }, w.browser(), CA, freshIp());
    assert.equal(res.status, 200, "the same answer every time");
  }
  assert.equal(texts.length - before, 5, "five texted, two not");
  // A provider refusal: the code is emptied, never usable.
  textAnswer = { status: 200, body: { Value: "2", RetStatus: 1, StrRetStatus: "Ok" } }; // no credit left, said inside an ordinary answer
  const q = await w.person({ phone: "+989121230006" });
  const b = w.browser();
  await w.askLogin({ phone: "09121230006" }, b, CA, freshIp());
  textAnswer = null;
  assert.equal((await w.answerLogin({ phone: "09121230006", code: lastText().code }, b, CA)).status, 401);
  // Every shape of a refusal, each caught by its own check: a status that is not 1, an HTTP error, a short negative number.
  for (const [i, refusal] of [
    { status: 200, body: { Value: "1234567890123456", RetStatus: 35, StrRetStatus: "InvalidData" } },
    { status: 500, body: { Value: "1234567890123456", RetStatus: 1, StrRetStatus: "Ok" } },
    { status: 200, body: { Value: "-110", RetStatus: 1, StrRetStatus: "Ok" } },
  ].entries()) {
    textAnswer = refusal;
    assert.equal(await w.sms.sendSmsCode("cloudagent", `+98912123007${i}`, "123456"), false, JSON.stringify(refusal));
  }
  textAnswer = null;
  void p;
  void q;
});

test("the per-address limits: 20 an hour and 200 a day from one network address; a refusal by one spends no other", opts, async () => {
  const w = await world();
  const ip = freshIp();
  let allowed = 0;
  for (let i = 0; i < 22; i++) if (await w.sms.smsSendAllowed(`+98912${String(5000000 + i).padStart(7, "0")}`, ip)) allowed++;
  assert.equal(allowed, 20, "twenty an hour from one address");
  // The day's 200 from another address: its counter filled to the brim, the next is refused.
  const ip2 = freshIp();
  const { rateLimit, rateLimitPeek } = await import("@/platform/cache");
  for (let i = 0; i < 200; i++) await rateLimit(`sms:ip-day:${ip2}`, 200, 86_400);
  const number = "+989125555555";
  assert.equal(await w.sms.smsSendAllowed(number, ip2), false, "the 201st of the day");
  // Looked at first, counted only when all allow: the number's own day was not spent by that refusal.
  const crypto = await import("node:crypto");
  const key = crypto.createHash("sha256").update(`foldrun-sms:${number}`).digest("hex").slice(0, 32);
  assert.equal((await rateLimitPeek(`sms:number-day:${key}`, 5, 86_400)).remaining, 5);
});

test("wrong sign-up codes add up per address across requests: past ten a day, even the right pair is refused", opts, async () => {
  const w = await world();
  const email = `guess${Date.now().toString(36)}@signup.test`;
  let last = { cookie: "", emailCode: "", phoneCode: "" };
  for (let round = 0; round < 4; round++) {
    const c = w.contact.newChallenge();
    const cookie = `${w.contact.SIGNUP_COOKIE}=${c}`;
    await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email, phone: `0912123${String(round).padStart(4, "0")}` }, cookie, host: CA, ip: freshIp() }));
    await Promise.all([...w.signupCode.inflight]);
    const emailCode = mails.filter((m) => m.to === email).at(-1)!.text.match(/\b(\d{6})\b/)![1];
    last = { cookie, emailCode, phoneCode: lastText().code };
    const tries = round < 3 ? 3 : 1;
    for (let i = 0; i < tries; i++) {
      const r = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email, emailCode: emailCode === "000000" ? "111111" : "000000", phone: `0912123${String(round).padStart(4, "0")}`, phoneCode: lastText().code }, cookie, host: CA, ip: freshIp() }));
      assert.equal(r.status, 401);
    }
  }
  // Ten wrong now: the right pair of the fourth round is refused too.
  const r = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email, emailCode: last.emailCode, phone: "09121230003", phoneCode: last.phoneCode }, cookie: last.cookie, host: CA, ip: freshIp() }));
  assert.equal(r.status, 401);
  assert.equal(await w.users.findUser(email), null);
});

test("foldrun's Twilio texts: at most 30 a day to one number range, whoever asks; CloudAgent's Melipayamak has no range cap", opts, async () => {
  const w = await world();
  let io = 0, ca = 0;
  for (let i = 0; i < 32; i++) if (await w.sms.smsSendAllowed(`+1900555${String(1000 + i)}`, freshIp(), "foldrun")) io++;
  for (let i = 0; i < 32; i++) if (await w.sms.smsSendAllowed(`+98935${String(1000000 + i)}`, freshIp(), "cloudagent")) ca++;
  assert.equal(io, 30);
  assert.equal(ca, 32);
  // Sign-up's texts are on an install budget of their own: strangers asking at sign-up do not spend sign-in's.
  const { rateLimitPeek } = await import("@/platform/cache");
  const before = (await rateLimitPeek("sms:install", 300, 3600)).remaining;
  await w.sms.smsSendAllowed("+989359999999", freshIp(), "cloudagent", "sign-up");
  assert.equal((await rateLimitPeek("sms:install", 300, 3600)).remaining, before);
});

test("a brand with no provider offers no number: 404 on the doors, phone: false at sign-up, GET says unavailable", opts, async () => {
  const w = await world();
  configure({ melipayamak: false, twilio: true });
  try {
    assert.equal(w.sms.smsAvailable("cloudagent"), false);
    assert.equal(w.sms.smsAvailable("foldrun"), true);
    assert.equal((await w.askLogin({ phone: "09121230007" }, w.browser(), CA)).status, 404);
    const p = await w.person();
    const res = await w.phoneRoute.GET(w.req("/v1/auth/phone", { method: "GET", cookie: await w.sessionOf(p.user), host: CA }));
    assert.equal((await res.json()).available, false);
    const s = await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email: `x${Date.now()}@noph.test`, phone: "09121230007" }, host: CA, ip: freshIp() }));
    await Promise.all([...w.signupCode.inflight]);
    assert.deepEqual(await s.json(), { ok: true, phone: false });
  } finally {
    configure({ melipayamak: true, twilio: true });
  }
  configure({ melipayamak: true, twilio: false });
  try {
    assert.equal(w.sms.smsAvailable("foldrun"), false, "foldrun never falls back to Melipayamak");
    assert.equal((await w.askLogin({ phone: "+14155550199" }, w.browser(), IO)).status, 404);
  } finally {
    configure({ melipayamak: true, twilio: true });
  }
});

test("sign-up without a password: email and mobile codes together, the person made with both proved; a taken number gets no code; the old sign-up still works", opts, async () => {
  const w = await world();
  const email = `new${Date.now().toString(36)}@signup.test`;
  const challenge = w.contact.newChallenge();
  const cookie = `${w.contact.SIGNUP_COOKIE}=${challenge}`;
  const ip = freshIp();
  const start = await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email, phone: "0912 123 0010" }, cookie, host: CA, ip }));
  await Promise.all([...w.signupCode.inflight]);
  assert.deepEqual(await start.json(), { ok: true, phone: true });
  const mail = mails.filter((m) => m.to === email).at(-1)!;
  assert.match(mail.subject, /^کد تایید$/);
  assert.doesNotMatch(mail.subject, /\d{6}/);
  const emailCode = mail.text.match(/\b(\d{6})\b/)![1];
  assert.equal(lastText().provider, "melipayamak");
  const phoneCode = lastText().code;
  // A typo in one: refused, the other not spent.
  const bad = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email, emailCode, phone: "09121230010", phoneCode: phoneCode === "000000" ? "111111" : "000000" }, cookie, host: CA, ip }));
  assert.equal(bad.status, 401);
  const done = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email, emailCode, phone: "09121230010", phoneCode }, cookie, host: CA, ip }));
  assert.equal(done.status, 200, await done.clone().text());
  const made = await w.users.findUser(email);
  assert.ok(made?.emailVerifiedAt, "the address is proved");
  assert.equal(await w.contact.phoneOf(made!.id), "+989121230010");
  assert.match(done.headers.get("set-cookie") ?? "", /foldrun_session=/);
  // Replayed: the pair is spent.
  assert.equal((await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email, emailCode, phone: "09121230010", phoneCode }, cookie, host: CA, ip }))).status, 401);

  // The same number for someone else: no text to it, the same answer, and the
  // address's mail still goes (its arriving says nothing about the number).
  const before = texts.length;
  const otherChallenge = w.contact.newChallenge();
  const other = await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email: `b${email}`, phone: "09121230010" }, cookie: `${w.contact.SIGNUP_COOKIE}=${otherChallenge}`, host: CA, ip: freshIp() }));
  await Promise.all([...w.signupCode.inflight]);
  assert.deepEqual(await other.json(), { ok: true, phone: true });
  assert.equal(texts.length, before);
  const otherMail = mails.filter((m) => m.to === `b${email}`).at(-1);
  assert.ok(otherMail, "the address's code is mailed even though the number is taken");
  // …and without the texted code the pair never verifies.
  const guessed = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email: `b${email}`, emailCode: otherMail!.text.match(/\b(\d{6})\b/)![1], phone: "09121230010", phoneCode: "123456" }, cookie: `${w.contact.SIGNUP_COOKIE}=${otherChallenge}`, host: CA, ip: freshIp() }));
  assert.equal(guessed.status, 401);

  // Codes asked on one brand's host make no account on the other's.
  const cross = w.contact.newChallenge();
  const crossEmail = `x${email}`;
  await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email: crossEmail, phone: "+14155550190" }, cookie: `${w.contact.SIGNUP_COOKIE}=${cross}`, host: IO, ip: freshIp() }));
  await Promise.all([...w.signupCode.inflight]);
  const crossCode = mails.filter((m) => m.to === crossEmail).at(-1)!.text.match(/\b(\d{6})\b/)![1];
  const crossText = lastText().code;
  const onCa = await w.signupVerify.POST(w.req("/v1/auth/signup/code/verify", { body: { email: crossEmail, emailCode: crossCode, phone: "+14155550190", phoneCode: crossText }, cookie: `${w.contact.SIGNUP_COOKIE}=${cross}`, host: CA, ip: freshIp() }));
  assert.equal(onCa.status, 401, "a foldrun-host pair is refused on CloudAgent's host");
  // Where mobile is offered, it must be given.
  assert.equal((await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email: `c${email}` }, host: CA, ip: freshIp() }))).status, 400);

  // The one-POST sign-up with a password is unchanged.
  const old = await w.signupOld.POST(w.req("/v1/auth/signup", { body: { email: `old${email}`, password: "a long enough password here 1", organization: `old${Date.now().toString(36)}` }, host: IO, ip: freshIp() }));
  assert.equal(old.status, 200, await old.clone().text());
});

test("Profile: a number is added by its texted code, is one person's only, needs a confirmed address and a fresh sign-in, and a reset forgets it", opts, async () => {
  const w = await world();
  const a = await w.person();
  const b = await w.person({ phone: "+14155550120" });
  const cookie = await w.sessionOf(a.user);
  const post = (body: unknown) => w.phoneRoute.POST(w.req("/v1/auth/phone", { body, cookie, host: IO, ip: freshIp() }));
  const taken = await post({ phone: "+1 415 555 0120" });
  assert.equal(taken.status, 409, "someone else's number");
  assert.equal((await post({ phone: "0912 123 4567" })).status, 400, "foldrun wants the country code");
  assert.equal((await post({ phone: "+14155550121" })).status, 200);
  const code = lastText().code;
  assert.equal(lastText().provider, "twilio");
  const wrong = await w.phoneVerify.POST(w.req("/v1/auth/phone/verify", { body: { code: code === "000000" ? "111111" : "000000" }, cookie, host: IO }));
  assert.equal(wrong.status, 401);
  const ok = await w.phoneVerify.POST(w.req("/v1/auth/phone/verify", { body: { code }, cookie, host: IO }));
  assert.equal(ok.status, 200);
  assert.equal(await w.contact.phoneOf(a.user.id), "+14155550121");
  // The unique number, at the store too.
  assert.equal(await w.contact.setUserPhone(b.user.id, "+14155550121"), "taken");
  // It signs in now.
  const br = w.browser();
  await w.askLogin({ phone: "+14155550121" }, br, IO);
  assert.equal((await w.answerLogin({ phone: "+14155550121", code: lastText().code }, br, IO)).status, 200);
  // An unconfirmed login adds none.
  const u = await w.users.createUser(`unc${Date.now()}@x.test`, "a long enough password here 1", `unc${Date.now().toString(36)}`, { request: "free" });
  const uc = await w.sessionOf(u);
  assert.equal((await w.phoneRoute.POST(w.req("/v1/auth/phone", { body: { phone: "+14155550122" }, cookie: uc, host: IO }))).status, 403);
  // Remove.
  const del = await w.phoneRoute.DELETE(w.req("/v1/auth/phone", { method: "DELETE", cookie, host: IO }));
  assert.equal(del.status, 200);
  assert.equal(await w.contact.phoneOf(a.user.id), null);
  // A password reset forgets it (a lasting way in, as passkeys): the reset route clears it beside them.
  const src = fs.readFileSync(new URL("../app/v1/auth/reset/route.ts", import.meta.url), "utf8");
  assert.match(src, /clearUserPhone\(user\.id\)/);
});

test("a full install budget of texts or mails is said to the caller with when to retry, logged, and counts nothing (FOL-781)", opts, async () => {
  const w = await world();
  const { rateLimit, rateLimitPeek } = await import("@/platform/cache");
  const lines: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    // Sign-up texts full: the answer is a 429 with Retry-After and the minutes, not "sent".
    for (let i = 0; i < 300; i++) await rateLimit("sms:install:sign-up", 300, 3600);
    const email = `full${Date.now().toString(36)}@signup.test`;
    const res = await w.signupCode.POST(w.req("/v1/auth/signup/code", { body: { email, phone: "0912 123 0077" }, host: CA, ip: freshIp() }));
    await Promise.all([...w.signupCode.inflight]);
    assert.equal(res.status, 429);
    const body = (await res.json()) as { code: string; retry_after: number; minutes: number; error: string };
    assert.equal(body.code, "send_budget_full");
    assert.equal(Number(res.headers.get("retry-after")), body.retry_after);
    assert.ok(body.retry_after > 0 && body.retry_after <= 3600);
    assert.equal(body.minutes, Math.ceil(body.retry_after / 60));
    assert.match(body.error, /try again in \d+ minutes?/);
    assert.equal(mails.filter((m) => m.to === email).length, 0, "nothing was sent");
    assert.ok(lines.some((l) => l.includes("auth.send_budget_full") && l.includes("flow=sign-up") && l.includes("kind=sms") && l.includes("secs=")), `logged: ${lines.join(" | ")}`);
    // The peek counted nothing: the bucket still reads full, not over.
    assert.equal((await rateLimitPeek("sms:install:sign-up", 300, 3600)).remaining, 0);
    // The sign-in bucket is its own: a sign-in text still goes.
    const p = await w.person({ phone: "+989121230078" });
    const ok = await w.askLogin({ phone: "09121230078" }, w.browser(), CA, freshIp());
    assert.equal(ok.status, 200);
    assert.equal(lastText().to.endsWith("9121230078"), true);
    void p;
    // Mail full on sign-in: said, not "sent".
    for (let i = 0; i < 300; i++) await rateLimit("login-code:sends", 300, 3600);
    const mailFull = await w.askLogin({ email: "someone@nowhere.test" }, w.browser(), IO, freshIp());
    assert.equal(mailFull.status, 429);
    assert.equal(((await mailFull.json()) as { code: string }).code, "send_budget_full");
    assert.ok(lines.some((l) => l.includes("flow=sign-in") && l.includes("kind=mail")));
    // And with room, the answer stays the one for every address.
  } finally {
    console.warn = realWarn;
  }
});
