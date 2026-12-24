// Teams carry a home brand (CloudAgent plan, owner LOCK 4 Dec 2026;
// foldrun-infra docs/cloudagent-koder-plan.md): a team made on one of
// CloudAgent's hosts is CloudAgent's, its mail says CloudAgent and its links
// go to CloudAgent's address; /v1/me names the brand for koder. With the
// CloudAgent settings unset nothing of foldrun's changes. File-mode store.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/cloudagent-team.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-cloudagent-team-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RESEND_API_KEY = "re_test_cloudagent";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_SETUP_TOKEN;
delete process.env.FOLDRUN_EMAIL_FROM;
delete process.env.FOLDRUN_CLOUDAGENT_EMAIL_FROM;
delete process.env.FOLDRUN_TRUST_PROXY;

const FOLDRUN = "https://dash.foldrun.test";
const CLOUDAGENT = "https://dash.cloudagent.test";
const on = () => {
  process.env.FOLDRUN_PUBLIC_URL = FOLDRUN;
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test, cloudagent.test";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = CLOUDAGENT;
};
const off = () => {
  process.env.FOLDRUN_PUBLIC_URL = FOLDRUN;
  delete process.env.FOLDRUN_CLOUDAGENT_HOSTS;
  delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
};
on();

/** Resend, captured. */
type Mail = { from: string; to: string[]; subject: string; text: string; html: string };
const mails: Mail[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input).startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}")) as Mail;
    mails.push({ from: b.from, to: [b.to].flat(), subject: b.subject, text: b.text, html: b.html ?? "" });
    return new Response(JSON.stringify({ id: `m_${mails.length}` }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const { NextRequest } = await import("next/server");
const signup = await import("../app/v1/auth/signup/route.ts");
const me = (await import("../app/v1/me/route.ts")) as { GET: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
const forgot = await import("../app/v1/auth/forgot/route.ts");
const { teamBrand, setNewTeamBrand } = await import("../../foldrun-platform/src/team-brand.ts");
const { createApiKey } = await import("../server/auth.ts");
const { findUser, setEmailVerified } = await import("../server/users.ts");
const confirm = async (email: string) => setEmailVerified((await findUser(email))!.id);
const { sendResetEmail, sendSecurityNotice } = await import("../server/email.ts");
const { expiryNotice } = await import("../server/key-expiry.ts");

const PW = "a long and unusual passphrase 42!";
let ip = 0;
const post = (url: string, body: unknown) =>
  new NextRequest(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", host: new URL(url).host, "x-forwarded-for": `10.9.${Math.floor(++ip / 250)}.${ip % 250}` },
  });

/** The mail to `to` whose subject matches, once it has gone (sends are not awaited by the routes). */
async function mailTo(to: string, subject: RegExp): Promise<Mail> {
  for (let i = 0; i < 200; i++) {
    const m = mails.find((x) => x.to.includes(to) && subject.test(x.subject));
    if (m) return m;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no mail to ${to} matching ${subject}`);
}

const brandFile = () => path.join(process.env.FOLDRUN_DATA!, ".team-brands.json");

test("a team made on a CloudAgent host is CloudAgent's: its mail, its links, /v1/me", async () => {
  on();
  const res = await signup.POST(post(`${CLOUDAGENT}/v1/auth/signup`, { email: "ali@example.com", password: PW, organization: "ca-team" }));
  assert.equal(res.status, 200);
  assert.equal(await teamBrand("ca-team"), "cloudagent");
  const m = await mailTo("ali@example.com", /تأیید/);
  assert.equal(m.subject, "ایمیل خود را برای CloudAgent تأیید کنید");
  assert.equal(m.from, "CloudAgent <hello@foldrun.io>", "foldrun's address, named CloudAgent, while CloudAgent has no sender of its own");
  assert.ok(m.text.includes(`${CLOUDAGENT}/verify?token=`), "the link goes to CloudAgent's address");
  assert.doesNotMatch(`${m.subject}\n${m.text}\n${m.html}`, /foldrun\.test|foldrun /i, "no foldrun in a CloudAgent team's mail");

  await confirm("ali@example.com");
  const { key } = await createApiKey("ca-team", "probe", "ali@example.com", undefined, "viewer");
  const who = await (await me.GET(new NextRequest(`${FOLDRUN}/v1/me`, { headers: { authorization: `Bearer ${key}` } }))).json();
  assert.equal(who.brand, "cloudagent", "the team's brand, whatever host the CLI asks");
});

test("a team made on foldrun's host records nothing and reads foldrun", async () => {
  on();
  const before = fs.existsSync(brandFile()) ? fs.readFileSync(brandFile(), "utf8") : null;
  const res = await signup.POST(post(`${FOLDRUN}/v1/auth/signup`, { email: "jane@example.com", password: PW, organization: "fr-team" }));
  assert.equal(res.status, 200);
  assert.equal(await teamBrand("fr-team"), "foldrun");
  assert.equal(fs.existsSync(brandFile()) ? fs.readFileSync(brandFile(), "utf8") : null, before, "no record written for foldrun");
  const m = await mailTo("jane@example.com", /Confirm your email/);
  assert.equal(m.subject, "Confirm your email for foldrun");
  assert.equal(m.from, "foldrun <hello@foldrun.io>");
  assert.ok(m.text.includes(`${FOLDRUN}/verify?token=`));
  await confirm("jane@example.com");
  const { key } = await createApiKey("fr-team", "probe", "jane@example.com", undefined, "viewer");
  const who = await (await me.GET(new NextRequest(`${FOLDRUN}/v1/me`, { headers: { authorization: `Bearer ${key}` } }))).json();
  assert.equal(who.brand, "foldrun");
});

test("a reset for a CloudAgent team is CloudAgent's, even asked on foldrun's host", async () => {
  on();
  const res = await forgot.POST(post(`${FOLDRUN}/v1/auth/forgot`, { email: "ali@example.com" }));
  assert.equal(res.status, 200);
  const m = await mailTo("ali@example.com", /بازنشانی/);
  assert.equal(m.subject, "بازنشانی رمز عبور CloudAgent");
  assert.equal(m.from, "CloudAgent <hello@foldrun.io>");
  assert.ok(m.text.includes(`${CLOUDAGENT}/reset?token=`), m.text);
});

test("a reset asked on CloudAgent's host is CloudAgent's, and ends there, for a foldrun team too", async () => {
  on();
  const res = await forgot.POST(post(`${CLOUDAGENT}/v1/auth/forgot`, { email: "jane@example.com" }));
  assert.equal(res.status, 200);
  const m = await mailTo("jane@example.com", /بازنشانی/);
  assert.equal(m.subject, "بازنشانی رمز عبور CloudAgent");
  assert.ok(m.text.includes(`${CLOUDAGENT}/reset?token=`));
});

test("CloudAgent's own sender, once the install names one; foldrun's stays its own", async () => {
  on();
  process.env.FOLDRUN_CLOUDAGENT_EMAIL_FROM = "CloudAgent <hello@cloudagent.test>";
  try {
    await sendResetEmail("ca-team", "x1@example.com", `${CLOUDAGENT}/reset?token=t`, null);
    assert.equal((await mailTo("x1@example.com", /بازنشانی/)).from, "CloudAgent <hello@cloudagent.test>");
    await sendResetEmail("fr-team", "x2@example.com", `${FOLDRUN}/reset?token=t`, null);
    assert.equal((await mailTo("x2@example.com", /password/)).from, "foldrun <hello@foldrun.io>");
  } finally {
    delete process.env.FOLDRUN_CLOUDAGENT_EMAIL_FROM;
  }
  const said = { en: "your password was changed", fa: "رمز عبور شما تغییر کرد" };
  sendSecurityNotice("ca-team", "x3@example.com", said, null);
  const n = await mailTo("x3@example.com", /رمز عبور شما تغییر کرد/);
  assert.equal(n.subject, "CloudAgent: رمز عبور شما تغییر کرد");
  assert.match(n.text, /در نمایهٔ CloudAgent/);
  assert.doesNotMatch(`${n.subject}\n${n.text}`, /foldrun| was /i);
  const key = { en: (name: string) => `a new API key that may also call ${name}'s models was created`, fa: (name: string) => `یک کلید API جدید ساخته شد که می‌تواند مدل‌های ${name} را هم صدا بزند` };
  sendSecurityNotice("ca-team", "x4@example.com", key, null);
  assert.equal((await mailTo("x4@example.com", /کلید API/)).subject, "CloudAgent: یک کلید API جدید ساخته شد که می‌تواند مدل‌های CloudAgent را هم صدا بزند");
  sendSecurityNotice("fr-team", "x5@example.com", key, null);
  assert.equal((await mailTo("x5@example.com", /new API key/)).subject, "foldrun: a new API key that may also call foldrun's models was created", "foldrun's words as they were");
});

test("a notice on a timer speaks for the team: a CloudAgent key's warning", () => {
  on();
  const k = { label: "ci", prefix: "fr_abc", expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), tenant: "ca-team" };
  const n = expiryNotice(k, CLOUDAGENT, "cloudagent");
  assert.match(n.subject, /کلید API با نام «ci» در CloudAgent/);
  assert.ok(n.text.includes(`${CLOUDAGENT}/dashboard/settings`));
  assert.deepEqual(expiryNotice(k, FOLDRUN), expiryNotice(k, FOLDRUN, "foldrun"), "foldrun's is what it was");
  assert.match(expiryNotice(k, FOLDRUN).subject, /^Your foldrun API key/);
});

test("with the CloudAgent settings unset, every host is foldrun's: no brand recorded, foldrun's mail and links", async () => {
  off();
  const res = await signup.POST(post(`${CLOUDAGENT}/v1/auth/signup`, { email: "sam@example.com", password: PW, organization: "unset-team" }));
  assert.equal(res.status, 200);
  assert.equal(await teamBrand("unset-team"), "foldrun");
  const m = await mailTo("sam@example.com", /Confirm your email/);
  assert.equal(m.subject, "Confirm your email for foldrun");
  assert.equal(m.from, "foldrun <hello@foldrun.io>");
  assert.ok(m.text.includes(`${FOLDRUN}/verify?token=`), "FOLDRUN_PUBLIC_URL, as always");
  // A team recorded as CloudAgent keeps its brand's name, but with no CloudAgent address its links stay on the install's.
  const resets = () => mails.filter((x) => x.to.includes("ali@example.com") && /password|بازنشانی/.test(x.subject));
  const had = resets().length;
  await forgot.POST(post(`${FOLDRUN}/v1/auth/forgot`, { email: "ali@example.com" }));
  for (let i = 0; i < 200 && resets().length === had; i++) await new Promise((r) => setTimeout(r, 10));
  const last = resets().at(-1)!;
  assert.equal(resets().length, had + 1);
  assert.equal(last.subject, "بازنشانی رمز عبور CloudAgent");
  assert.ok(last.text.includes(`${FOLDRUN}/reset?token=`), "no CloudAgent address set: the install's");
  on();
});

test("a team made again under a deleted CloudAgent team's name starts as its new site", async () => {
  on();
  // A leftover record (a delete that could not clear it) for a name nobody holds now.
  await setNewTeamBrand("left-over", "cloudagent");
  const res = await signup.POST(post(`${FOLDRUN}/v1/auth/signup`, { email: "lee@example.com", password: PW, organization: "left-over" }));
  assert.equal(res.status, 200);
  assert.equal(await teamBrand("left-over"), "foldrun");
});

test("an owner made by trusted server code takes its team's brand in the same write (6 Dec 2026)", async () => {
  const { createAccountOwner } = await import("../server/users.ts");
  const { teamBrand } = await import("@/platform/team-brand");
  const ok = () => {};
  await createAccountOwner("owner@made-ca.test", "correct horse battery staple 9", "made-ca", ok, "cloudagent");
  assert.equal(await teamBrand("made-ca"), "cloudagent");
  await createAccountOwner("owner@made-fr.test", "correct horse battery staple 9", "made-fr", ok);
  assert.equal(await teamBrand("made-fr"), "foldrun", "unsaid: foldrun's, as before");
});

test("CloudAgent sign-up paused (rollback): no new team on CloudAgent's hosts; foldrun's sign-up, sign-in and the public answer elsewhere unchanged", async () => {
  on();
  process.env.FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED = "1";
  const { publicSignup, signupModesNow } = await import("../server/signup.ts");
  const pub = await import("../app/v1/signup/route.ts");
  try {
    const r = await signup.POST(post(`${CLOUDAGENT}/v1/auth/signup`, { email: "paused@ca.test", password: PW, organization: "pausedca" }));
    assert.equal(r.status, 400, JSON.stringify(await r.clone().json()));
    assert.match(JSON.stringify(await r.json()), /signups are closed/, "the closed install's own sentence");
    assert.equal(await findUser("paused@ca.test"), null, "nothing made");
    // A mailed sign-up link makes a new team too: refused there while paused.
    const { signupLinkUrl } = await import("../server/signup-links.ts");
    const link = new URL(signupLinkUrl(CLOUDAGENT, { email: "linked@ca.test", from: "test" })).searchParams.get("link")!;
    const viaLink = await signup.POST(post(`${CLOUDAGENT}/v1/auth/signup`, { email: "linked@ca.test", password: PW, organization: "linkedca", link }));
    assert.equal(viaLink.status, 400);
    assert.match(JSON.stringify(await viaLink.json()), /signups are closed/);
    assert.equal(await findUser("linked@ca.test"), null, "no team from a link either");
    // The same person on foldrun's host: a foldrun team, as always.
    const f = await signup.POST(post(`${FOLDRUN}/v1/auth/signup`, { email: "paused@fr.test", password: PW, organization: "pausedfr" }));
    assert.equal(f.status, 200, JSON.stringify(await f.clone().json()));
    assert.equal(await teamBrand("pausedfr"), "foldrun");
    assert.equal(signupModesNow(true, "cloudagent").free, false);
    assert.equal(signupModesNow(true, "foldrun").free, true);
    // An empty install's first account is not made on CloudAgent's host while paused (Codex r1 P1).
    assert.equal(signupModesNow(false, "cloudagent").bootstrap, false);
    assert.equal(signupModesNow(false, "foldrun").bootstrap, true);
    // GET /v1/auth/session tells the pages the same as GET /v1/signup, per host (Codex r1).
    const session = await import("../app/v1/auth/session/route.ts");
    const openOn = async (origin: string) => ((await (await session.GET(new NextRequest(`${origin}/v1/auth/session`, { headers: { host: new URL(origin).host } }))).json()) as { signupOpen: boolean }).signupOpen;
    assert.equal(await openOn(CLOUDAGENT), false);
    assert.equal(await openOn(FOLDRUN), true);
    // Paused while a link sign-up waited for the users lock: the lock's own check refuses it (Codex r1).
    const { createLinkedAccount } = await import("../server/users.ts");
    await assert.rejects(createLinkedAccount("late@ca.test", PW, "lateca", "cloudagent"), /signups are closed/);
    assert.equal(await findUser("late@ca.test"), null);
    assert.equal((await publicSignup()).free, true, "foldrun's answer as it was");
    const askOn = async (origin: string) => (await (await pub.GET(new NextRequest(`${origin}/v1/signup`, { headers: { host: new URL(origin).host } }))).json()) as { free: boolean };
    assert.equal((await askOn(CLOUDAGENT)).free, false);
    assert.equal((await askOn(FOLDRUN)).free, true);
  } finally {
    delete process.env.FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED;
  }
  // Unpaused: CloudAgent's door is open again.
  const again = await signup.POST(post(`${CLOUDAGENT}/v1/auth/signup`, { email: "paused@ca.test", password: PW, organization: "pausedca" }));
  assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
  assert.equal(await teamBrand("pausedca"), "cloudagent");
});
