// Sign in and sign up with GitHub or GitLab (FOL-539, FOL-767), against a
// stand-in for both providers: no credentials → nothing offered and every
// route 404; each brand's host uses its own registration; the state must be
// ours; an unverified address is refused; a new address signs up (verified,
// linked); an address with a login is never signed in on the provider's word
// (one emailed code links it); a linked login signs in; a login with an
// authenticator gets that step; the provider's token is revoked and kept
// nowhere; the CLI's device flow, GitLab's through this server with its secret.
//
//   node --import ./tests/register.mjs --test tests/sign-in-providers.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-sign-in-providers-"));
process.env.FOLDRUN_DATA = data;
process.env.FOLDRUN_SECRET_KEY = "sign-in-providers-test-key";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION ??= "container";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.test";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.test";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_SETUP_TOKEN;
for (const k of ["FOLDRUN_GITHUB_CLIENT_ID", "FOLDRUN_GITHUB_CLIENT_SECRET", "FOLDRUN_CLOUDAGENT_GITHUB_CLIENT_ID", "FOLDRUN_CLOUDAGENT_GITHUB_CLIENT_SECRET", "FOLDRUN_GITLAB_CLIENT_ID", "FOLDRUN_GITLAB_CLIENT_SECRET", "FOLDRUN_CLOUDAGENT_GITLAB_CLIENT_ID", "FOLDRUN_CLOUDAGENT_GITLAB_CLIENT_SECRET"]) delete process.env[k];

const { NextRequest } = await import("next/server");
const users = await import("../server/users.ts");
const providers = await import("../server/sign-in-providers.ts");
const flow = await import("../server/provider-sign-in.ts");
const ids = await import("@/platform/sign-in-identities");
const start = await import("../app/auth/[provider]/route.ts");
const { forwardedUrl } = await import("../server/provider-pages.ts");
const callback = await import("../app/auth/[provider]/callback/route.ts");
const list = await import("../app/v1/auth/providers/route.ts");
const deviceStart = await import("../app/v1/auth/providers/[provider]/device/route.ts");
const { RESOLVED_VERSION_HEADER } = await import("../server/api-version.ts");
const deviceToken = await import("../app/v1/auth/providers/[provider]/device/token/route.ts");
const { hashBackup } = await import("../server/totp.ts");
const { readToken, mintToken, hashFingerprint } = await import("../server/auth-tokens.ts");
const reset = await import("../app/v1/auth/reset/route.ts");

// ---------- the stand-in providers ----------

type Person = { id: number; login: string; email: string; verified: boolean; primary?: boolean };
const calls: { url: string; method: string; body: string; auth: string | null }[] = [];
let ghPerson: Person = { id: 1, login: "octo", email: "octo@example.test", verified: true };
let glPerson = { sub: "77", nickname: "tanuki", email: "tanuki@example.test", email_verified: true };
let devicePolls: string[] = []; // what the next device polls answer, in order
const TOKEN = "gho_standin_token_value_0123456789";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = typeof init?.body === "string" ? init.body : "";
  calls.push({ url, method: init?.method ?? "GET", body, auth: new Headers(init?.headers).get("authorization") });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const form = new URLSearchParams(body);
  if (url === "https://github.com/login/oauth/access_token" || url === "https://gitlab.test/oauth/token") {
    if (form.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
      const next = devicePolls.shift() ?? "token";
      return next === "token" ? json({ access_token: TOKEN, token_type: "bearer" }) : json({ error: next, ...(next === "slow_down" ? { interval: 10 } : {}) });
    }
    return form.get("code") === "good" ? json({ access_token: TOKEN, token_type: "bearer" }) : json({ error: "bad_verification_code" });
  }
  if (url === "https://api.github.com/user") return json({ id: ghPerson.id, login: ghPerson.login });
  if (url === "https://api.github.com/user/emails") return json([{ email: "other@example.test", primary: false, verified: true }, { email: ghPerson.email, primary: true, verified: ghPerson.verified }]);
  if (url === "https://gitlab.test/oauth/userinfo") return json(glPerson);
  if (url.startsWith("https://api.github.com/applications/") || url === "https://gitlab.test/oauth/revoke") return new Response(null, { status: 204 });
  if (url === "https://github.com/login/device/code") return json({ device_code: "dc-gh", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
  if (url === "https://gitlab.test/oauth/authorize_device") {
    if (!form.get("client_secret")) return json({ error: "invalid_client" }, 401);
    return json({ device_code: "dc-gl", user_code: "WXYZ", verification_uri: "https://gitlab.test/oauth/device", verification_uri_complete: "https://gitlab.test/oauth/device?user_code=WXYZ", expires_in: 300, interval: 5 });
  }
  return realFetch(input as string, init);
}) as typeof fetch;

function configure(brand: "foldrun" | "cloudagent", provider: "github" | "gitlab", on: boolean) {
  const pre = brand === "cloudagent" ? "FOLDRUN_CLOUDAGENT_" : "FOLDRUN_";
  const P = provider.toUpperCase();
  if (on) {
    process.env[`${pre}${P}_CLIENT_ID`] = `${brand}-${provider}-id`;
    process.env[`${pre}${P}_CLIENT_SECRET`] = `${brand}-${provider}-secret`;
    if (provider === "gitlab") process.env[`${pre}GITLAB_URL`] = "https://gitlab.test";
  } else {
    delete process.env[`${pre}${P}_CLIENT_ID`];
    delete process.env[`${pre}${P}_CLIENT_SECRET`];
  }
}

const FOLDRUN = "dash.foldrun.test";
const CLOUDAGENT = "dash.cloudagent.test";
const params = (provider: string) => ({ params: Promise.resolve({ provider }) });

/** Step one, as the page's button posts it; the sealed state cookie and the provider's address. */
async function begin(provider: string, host = FOLDRUN, fields: Record<string, string> = { mode: "login" }) {
  const res = await start.POST(new NextRequest(`https://${host}/auth/${provider}`, { method: "POST", headers: { host, origin: `https://${host}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() }), params(provider));
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("foldrun_signin_state="));
  const to = res.status === 200 ? (forwardedUrl(await res.clone().text()) ?? "") : (res.headers.get("location") ?? "");
  return { res, cookie: cookie?.split(";")[0] ?? "", to };
}

/** Step two, as the provider sends the browser back. */
async function back(provider: string, b: { cookie: string; to: string }, o: { code?: string; state?: string; host?: string; extra?: string } = {}) {
  const host = o.host ?? FOLDRUN;
  const state = o.state ?? new URL(b.to).searchParams.get("state");
  const res = await callback.GET(new NextRequest(`https://${host}/auth/${provider}/callback?code=${o.code ?? "good"}&state=${state}${o.extra ?? ""}`, { headers: { host, cookie: b.cookie } }), params(provider));
  const setCookies = res.headers.getSetCookie();
  return { res, location: res.headers.get("location") ?? "", session: setCookies.find((c) => c.startsWith(`${users.SESSION_COOKIE}=`) && !c.startsWith(`${users.SESSION_COOKIE}=;`)), link: setCookies.find((c) => c.startsWith(`${flow.LINK_COOKIE}=`))?.split(";")[0] };
}

const errorOf = (location: string) => new URL(location).searchParams.get("error");

test("no credentials: nothing offered, every route 404, the list empty", async () => {
  assert.deepEqual(providers.offeredProviders("foldrun"), []);
  assert.equal((await begin("github")).res.status, 404);
  const cb = await callback.GET(new NextRequest(`https://${FOLDRUN}/auth/github/callback?code=x&state=y`, { headers: { host: FOLDRUN } }), params("github"));
  assert.equal(cb.status, 404);
  const d = await deviceStart.POST(new NextRequest(`https://${FOLDRUN}/v1/auth/providers/github/device`, { method: "POST", headers: { host: FOLDRUN, "content-type": "application/json" }, body: "{}" }), params("github"));
  assert.equal(d.status, 404);
  const l = await list.GET(new NextRequest(`https://${FOLDRUN}/v1/auth/providers`, { headers: { host: FOLDRUN } }));
  assert.deepEqual((await l.json()).providers, []);
  // An id without its secret is not a registration either.
  process.env.FOLDRUN_GITHUB_CLIENT_ID = "only-an-id";
  assert.deepEqual(providers.offeredProviders("foldrun"), []);
  delete process.env.FOLDRUN_GITHUB_CLIENT_ID;
  // Not a provider at all.
  assert.equal((await begin("bitbucket")).res.status, 404);
});

test("each brand's host uses its own registration, and only what that brand has", async () => {
  configure("foldrun", "github", true);
  configure("cloudagent", "github", true);
  configure("cloudagent", "gitlab", true);
  try {
    assert.deepEqual(providers.offeredProviders("foldrun"), ["github"]);
    assert.deepEqual(providers.offeredProviders("cloudagent"), ["github", "gitlab"]);
    const f = await begin("github", FOLDRUN);
    // A page that forwards, never a redirect: a browser blocks a form's
    // redirect to another site under the page's form-action 'self'.
    assert.equal(f.res.status, 200);
    assert.equal(f.res.headers.get("location"), null);
    assert.match(f.res.headers.get("content-type") ?? "", /^text\/html/);
    assert.equal(f.res.headers.get("cache-control"), "no-store");
    const fu = new URL(f.to);
    assert.equal(fu.origin + fu.pathname, "https://github.com/login/oauth/authorize");
    assert.equal(fu.searchParams.get("client_id"), "foldrun-github-id");
    assert.equal(fu.searchParams.get("redirect_uri"), "https://dash.foldrun.test/auth/github/callback");
    assert.equal(fu.searchParams.get("code_challenge_method"), "S256");
    const c = await begin("github", CLOUDAGENT);
    const cu = new URL(c.to);
    assert.equal(cu.searchParams.get("client_id"), "cloudagent-github-id");
    assert.equal(cu.searchParams.get("redirect_uri"), "https://dash.cloudagent.test/auth/github/callback");
    const g = await begin("gitlab", CLOUDAGENT);
    const gu = new URL(g.to);
    assert.equal(gu.origin + gu.pathname, "https://gitlab.test/oauth/authorize");
    assert.equal(gu.searchParams.get("scope"), "openid email");
    // foldrun has no GitLab registration: its host offers none.
    assert.equal((await begin("gitlab", FOLDRUN)).res.status, 404);
    // The state cookie only the callback reads, sealed: nothing readable in it.
    assert.match(f.cookie, /^foldrun_signin_state=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.ok(!f.cookie.includes(fu.searchParams.get("state")!));
    // A state started on one brand's host is refused on the other's.
    const cross = await back("github", f, { host: CLOUDAGENT });
    assert.equal(errorOf(cross.location), "state");
    const l = await list.GET(new NextRequest(`https://${CLOUDAGENT}/v1/auth/providers`, { headers: { host: CLOUDAGENT } }));
    assert.deepEqual((await l.json()).providers, [{ id: "github", name: "GitHub" }, { id: "gitlab", name: "GitLab" }]);
  } finally {
    configure("cloudagent", "github", false);
    configure("cloudagent", "gitlab", false);
  }
});

test("a form from another site starts nothing; one from the install's own address behind a proxy does", async () => {
  configure("foldrun", "github", true);
  const form = (headers: Record<string, string>) => start.POST(new NextRequest(`https://${FOLDRUN}/auth/github`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: "mode=login" }), params("github"));
  assert.equal((await form({ host: FOLDRUN, origin: "https://evil.test" })).status, 403);
  assert.equal((await form({ host: FOLDRUN, "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await form({ host: FOLDRUN })).status, 403, "a form that does not say where it came from");
  // The proxy hands the platform an inside Host; the page's Origin is the install's public address.
  assert.equal((await form({ host: "10.0.0.7:3000", origin: "https://dash.foldrun.test" })).status, 200);
});

test("the state must be ours: a wrong one, none, or a missing cookie are refused", async () => {
  configure("foldrun", "github", true);
  const b = await begin("github");
  assert.equal(errorOf((await back("github", b, { state: "not-the-state" })).location), "state");
  assert.equal(errorOf((await back("github", { cookie: "", to: b.to })).location), "state");
  assert.equal(errorOf((await back("github", b, { extra: "&error=access_denied" })).location), "denied");
  assert.equal(errorOf((await back("github", b, { code: "bad" })).location), "refused");
});

test("an address the provider has not verified is refused, and nothing is made", async () => {
  configure("foldrun", "github", true);
  ghPerson = { id: 2, login: "unv", email: "unverified@example.test", verified: false };
  const r = await back("github", await begin("github"));
  assert.equal(errorOf(r.location), "unverified");
  assert.equal(await users.findUser("unverified@example.test"), null);
  assert.equal(r.session, undefined);
});

test("a new address signs up: verified, linked, signed in; the token revoked and kept nowhere", async () => {
  configure("foldrun", "github", true);
  ghPerson = { id: 3, login: "newbie", email: "newbie@example.test", verified: true };
  calls.length = 0;
  const r = await back("github", await begin("github"));
  assert.equal(r.res.status, 303);
  assert.ok(r.session, "a session cookie");
  assert.match(new URL(r.location).pathname, /^\/dashboard/);
  const u = await users.findUser("newbie@example.test");
  assert.ok(u?.emailVerifiedAt, "the provider proved the address");
  assert.equal((await ids.findSignInIdentity("github", "3"))?.userId, u!.id);
  // The exchange sent the PKCE verifier and the secret; the token went back to GitHub at once.
  const exchange = calls.find((c) => c.url === "https://github.com/login/oauth/access_token")!;
  assert.ok(new URLSearchParams(exchange.body).get("code_verifier"));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "https://api.github.com/applications/foldrun-github-id/token" && c.body.includes(TOKEN)));
  // Nowhere in what the platform wrote.
  const seen: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (fs.readFileSync(p, "latin1").includes(TOKEN)) seen.push(p);
    }
  };
  walk(data);
  assert.deepEqual(seen, []);
});

test("an address that already has a login is never signed in on the provider's word: one emailed code links it", async () => {
  configure("foldrun", "github", true);
  const tenant = `pre${Date.now().toString(36)}`;
  const owner = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  await users.setEmailVerified(owner.id);
  ghPerson = { id: 4, login: "pre", email: owner.email, verified: true };
  const bad = await back("github", await begin("github", FOLDRUN, { mode: "login", next: "//other.test/path" }));
  assert.equal(new URL(bad.location).searchParams.get("link"), "github");
  assert.equal(new URL(bad.location).searchParams.has("next"), false);
  const next = `/cli/authorize?code=ABCD-EFGH&request=${"x".repeat(600)}`;
  const r = await back("github", await begin("github", FOLDRUN, { mode: "login", next }));
  assert.equal(r.session, undefined, "no session from the provider alone");
  assert.equal(new URL(r.location).pathname, "/login");
  assert.equal(new URL(r.location).searchParams.get("link"), "github");
  assert.equal(new URL(r.location).searchParams.get("next"), next);
  assert.ok(r.link);
  assert.equal(await ids.findSignInIdentity("github", "4"), null, "not linked yet");
  assert.deepEqual(flow.pendingLinkOf(r.link!.split("=")[1]), { provider: "github", email: owner.email });

  // Someone else's code in this browser links nothing.
  const { NextResponse } = await import("next/server");
  const stranger = await users.createUser(`x@${tenant}x.test`, "a long enough password here 1", `${tenant}x`, { request: "free" });
  const req = new NextRequest(`https://${FOLDRUN}/v1/auth/login/code/verify`, { method: "POST", headers: { host: FOLDRUN, cookie: r.link! } });
  const res1 = NextResponse.json({ ok: true });
  await flow.completePendingLink(req, res1, stranger);
  assert.equal(await ids.findSignInIdentity("github", "4"), null);
  // The person's own code does.
  const res2 = NextResponse.json({ ok: true });
  await flow.completePendingLink(req, res2, owner);
  assert.equal((await ids.findSignInIdentity("github", "4"))?.userId, owner.id);
  assert.ok(res2.headers.getSetCookie().some((c) => c.startsWith(`${flow.LINK_COOKIE}=;`)), "the cookie is spent");

  // Linked: GitHub alone signs in now, even after the address changed at GitHub.
  ghPerson = { id: 4, login: "pre-renamed", email: "moved@example.test", verified: true };
  const again = await back("github", await begin("github"));
  assert.ok(again.session);
  assert.equal((await ids.findSignInIdentity("github", "4"))?.login, "pre-renamed");
});

test("a login with an authenticator gets that step after the provider, never a session first", async () => {
  configure("foldrun", "github", true);
  const tenant = `mfa${Date.now().toString(36)}`;
  const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  await users.setEmailVerified(u.id);
  await users.setMfa(u.id, { secret: "JBSWY3DPEHPK3PXP", backupHashes: [hashBackup("backup-code-1")] });
  await ids.linkSignInIdentity("github", "5", u.id, "mfaperson");
  ghPerson = { id: 5, login: "mfaperson", email: "whatever@example.test", verified: true };
  const r = await back("github", await begin("github", FOLDRUN, { mode: "login", next: "/dashboard/settings" }));
  assert.equal(r.session, undefined);
  const to = new URL(r.location);
  assert.equal(to.pathname, "/login");
  assert.equal(to.searchParams.get("next"), "/dashboard/settings");
  const challenge = /^#mfa=(.+)$/.exec(to.hash)?.[1];
  assert.ok(challenge);
  const claims = readToken("mfa-challenge", challenge!);
  assert.equal(claims?.u, u.id);
  assert.equal(claims?.m, "github");
  // The browser's second step takes it, and records how the person came in.
  const verify = await import("../app/v1/auth/mfa/verify/route.ts");
  const done = await verify.POST(new NextRequest(`https://${FOLDRUN}/v1/auth/mfa/verify`, { method: "POST", headers: { host: FOLDRUN, "content-type": "application/json" }, body: JSON.stringify({ challenge, code: "backup-code-1" }) }));
  assert.equal(done.status, 200);
  assert.ok(done.headers.getSetCookie().some((c) => c.startsWith(`${users.SESSION_COOKIE}=`)));
});

test("sign-up closed: a new address is refused, and nothing is made", async () => {
  configure("foldrun", "github", true);
  process.env.FOLDRUN_OPEN_SIGNUP = "0";
  try {
    ghPerson = { id: 6, login: "late", email: "late@example.test", verified: true };
    const r = await back("github", await begin("github"));
    assert.equal(errorOf(r.location), "closed");
    assert.equal(await users.findUser("late@example.test"), null);
  } finally {
    process.env.FOLDRUN_OPEN_SIGNUP = "1";
  }
});

// ---------- the CLI ----------

const post = (host: string, p: string, body: unknown, provider: string, version?: string) =>
  (p.endsWith("/token") ? deviceToken : deviceStart).POST(new NextRequest(`https://${host}${p}`, { method: "POST", headers: { host, "content-type": "application/json", ...(version ? { [RESOLVED_VERSION_HEADER]: version } : {}) }, body: JSON.stringify(body) }), params(provider));

test("CLI: GitHub's device flow ends in a foldrun login key; pending, slow down and refusals are said", async () => {
  configure("foldrun", "github", true);
  const tenant = `cli${Date.now().toString(36)}`;
  const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  await users.setEmailVerified(u.id);
  await ids.linkSignInIdentity("github", "8", u.id, "clier");
  ghPerson = { id: 8, login: "clier", email: u.email, verified: true };
  const s = await post(FOLDRUN, "/v1/auth/providers/github/device", { hostname: "laptop" }, "github");
  assert.equal(s.status, 200);
  const started = await s.json();
  assert.equal(started.user_code, "ABCD-1234");
  assert.ok(!JSON.stringify(started).includes("dc-gh"), "the provider's device code stays sealed");
  devicePolls = ["authorization_pending", "slow_down", "token"];
  assert.deepEqual(await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).json(), { status: "pending" });
  assert.deepEqual(await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).json(), { status: "pending", interval: 10 });
  const ok = await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).json();
  assert.equal(ok.status, "approved");
  assert.equal(ok.organization, tenant);
  assert.equal(ok.account, undefined);
  assert.equal(ok.email, u.email);
  assert.match(ok.token, /^fr_/);
  // A device request from one brand's host is refused on the other's, and one not ours is refused.
  configure("cloudagent", "github", true);
  try {
    const crossed = await post(CLOUDAGENT, "/v1/auth/providers/github/device/token", { device: started.device }, "github");
    assert.equal(crossed.status, 400);
  } finally {
    configure("cloudagent", "github", false);
  }
  assert.equal((await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: "forged" }, "github")).status, 400);
  devicePolls = ["access_denied"];
  assert.equal((await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).status, 403);
  devicePolls = ["expired_token"];
  assert.equal((await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).json()).code, "expired");
});

test("CLI: an unlinked login is told to link in the browser; an unknown address to sign up there; an authenticator is asked for", async () => {
  configure("foldrun", "github", true);
  const tenant = `cl2${Date.now().toString(36)}`;
  const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  await users.setEmailVerified(u.id);
  const started = await (await post(FOLDRUN, "/v1/auth/providers/github/device", {}, "github")).json();

  ghPerson = { id: 9, login: "unlinked", email: u.email, verified: true };
  devicePolls = ["token"];
  const link = await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github");
  assert.equal(link.status, 409);
  assert.equal((await link.json()).code, "link_required");
  assert.equal(await ids.findSignInIdentity("github", "9"), null);

  ghPerson = { id: 10, login: "nobody", email: "nobody@example.test", verified: true };
  devicePolls = ["token"];
  const none = await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github");
  assert.equal(none.status, 404);
  assert.equal((await none.json()).code, "no_account");
  assert.equal(await users.findUser("nobody@example.test"), null, "the CLI signs nobody up");

  await ids.linkSignInIdentity("github", "11", u.id, "withmfa");
  await users.setMfa(u.id, { secret: "JBSWY3DPEHPK3PXP", backupHashes: [hashBackup("backup-code-2")] });
  ghPerson = { id: 11, login: "withmfa", email: u.email, verified: true };
  devicePolls = ["token"];
  const m = await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { device: started.device }, "github")).json();
  assert.equal(m.status, "mfa_required");
  // The device challenge is not a browser challenge.
  assert.equal(readToken("mfa-challenge", m.challenge), null);
  assert.equal((await post(FOLDRUN, "/v1/auth/providers/github/device/token", { challenge: m.challenge, code: "wrong-code-x" }, "github")).status, 401);
  const ok = await (await post(FOLDRUN, "/v1/auth/providers/github/device/token", { challenge: m.challenge, code: "backup-code-2" }, "github")).json();
  assert.equal(ok.status, "approved");
  assert.equal(ok.organization, tenant);
  assert.equal(ok.account, undefined);
});

test("CLI: GitLab's device flow starts and polls through this server with the secret, which never leaves it", async () => {
  configure("foldrun", "gitlab", true);
  try {
    const tenant = `gl${Date.now().toString(36)}`;
    const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
    await users.setEmailVerified(u.id);
    await ids.linkSignInIdentity("gitlab:gitlab.test", "77", u.id, "tanuki");
    calls.length = 0;
    const s = await post(FOLDRUN, "/v1/auth/providers/gitlab/device", { hostname: "box" }, "gitlab");
    const started = await s.json();
    assert.equal(started.verification_uri_complete, "https://gitlab.test/oauth/device?user_code=WXYZ");
    assert.ok(!JSON.stringify(started).includes("foldrun-gitlab-secret"));
    assert.equal(new URLSearchParams(calls.find((c) => c.url === "https://gitlab.test/oauth/authorize_device")!.body).get("client_secret"), "foldrun-gitlab-secret");
    glPerson = { sub: "77", nickname: "tanuki", email: u.email, email_verified: true };
    devicePolls = ["token"];
    const ok = await (await post(FOLDRUN, "/v1/auth/providers/gitlab/device/token", { device: started.device }, "gitlab", "2026-12-23")).json();
    assert.equal(ok.status, "approved");
    assert.equal(ok.account, tenant);
    assert.equal(ok.organization, undefined);
    assert.equal(new URLSearchParams(calls.find((c) => c.url === "https://gitlab.test/oauth/token")!.body).get("client_secret"), "foldrun-gitlab-secret");
    assert.ok(calls.some((c) => c.url === "https://gitlab.test/oauth/revoke"), "the token went back at once");
    // An address GitLab has not verified is refused.
    glPerson = { ...glPerson, email_verified: false };
    devicePolls = ["token"];
    const r = await post(FOLDRUN, "/v1/auth/providers/gitlab/device/token", { device: started.device }, "gitlab");
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "unverified");
  } finally {
    configure("foldrun", "gitlab", false);
  }
});

test("a password reset ends every GitHub / GitLab link the login had", async () => {
  const tenant = `rst${Date.now().toString(36)}`;
  const u = await users.createUser(`owner@${tenant}.test`, "a long enough password here 1", tenant, { request: "free" });
  await users.setEmailVerified(u.id);
  await ids.linkSignInIdentity("github", "12", u.id, "someone");
  await ids.linkSignInIdentity("gitlab:gitlab.test", "13", u.id, "someone");
  const fresh = (await users.findUserById(u.id))!;
  const token = mintToken("reset", { u: fresh.id, h: hashFingerprint(fresh.hash), e: fresh.email, g: String(fresh.recoveryGen ?? 0) }, 60_000);
  const r = await reset.POST(new NextRequest(`https://${FOLDRUN}/v1/auth/reset`, { method: "POST", headers: { host: FOLDRUN, "content-type": "application/json" }, body: JSON.stringify({ token, password: "another long password here 2" }) }));
  assert.equal(r.status, 200);
  assert.equal(await ids.findSignInIdentity("github", "12"), null);
  assert.equal(await ids.findSignInIdentity("gitlab:gitlab.test", "13"), null);
});

test("sealed values: tampered, expired or of another kind are refused", () => {
  const t = providers.seal("a-kind", { x: 1 }, 60_000);
  assert.equal(providers.unseal("a-kind", t)?.x, 1);
  assert.equal(providers.unseal("another-kind", t), null);
  assert.equal(providers.unseal("a-kind", t.slice(0, -2) + (t.endsWith("A") ? "B" : "A")), null);
  assert.equal(providers.unseal("a-kind", providers.seal("a-kind", { x: 1 }, -1)), null);
});

test("the forwarding page escapes the provider's address, and reads back to the same address", async () => {
  const { forwardToProvider } = await import("../server/provider-pages.ts");
  const url = `https://gitlab.test/oauth/authorize?a=1&b="x"&c='y'&d=<z>`;
  const html = await forwardToProvider(url, "GitLab").text();
  assert.ok(!html.includes(`"x"`) && !html.includes("<z>"), html);
  assert.equal(forwardedUrl(html), url);
});
