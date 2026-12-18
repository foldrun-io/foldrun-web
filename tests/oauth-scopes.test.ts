// One saved OAuth app, many connections, any provider. A person in a browser
// gets the provider's URL with the consent bound to that browser (a cookie
// the callback must see again); an API key — the CLI — gets a hand-off page
// a signed-in person accepts first. Scopes ride along either way, and a
// reconnect asks again for the scopes a connection was made with.
//
//   node --import ./tests/register.mjs --test tests/oauth-scopes.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-oauth-scopes-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { NextRequest } = await import("next/server");
const start = await import("../app/v1/oauth/start/route.ts");
const reconnect = await import("../app/v1/oauth/reconnect/route.ts");
const accept = await import("../app/v1/oauth/handoff/[id]/route.ts");
const callback = await import("../app/v1/oauth/callback/route.ts");
const { createApiKey } = await import("../server/auth.ts");
// Fixtures: several accounts, each its own owner — signup stays open for them.
process.env.FOLDRUN_OPEN_SIGNUP = "1";
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { saveOAuthClient } = await import("../../foldrun-platform/src/oauth-clients.ts");
const { rememberConnection } = await import("../../foldrun-platform/src/oauth-connections.ts");
const { peekHandoff } = await import("../../foldrun-platform/src/oauth-connect.ts");
const { setOAuth2Secret } = await import("../../foldrun-core/src/secrets.ts");
const { scopesOf } = await import("../server/oauth-scopes.ts");

const owner = await createUser("o@acme.test", "correct horse battery staple 9", "acme", { request: "free" });
const session = (await mintSession(owner)).value;
fs.mkdirSync(path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk/flows"), { recursive: true });
fs.writeFileSync(path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk/AGENTS.md"), "---\nname: desk\n---\n");
const APP = { authorize_url: "https://auth.example.test/authorize", token_url: "https://auth.example.test/token", client_id: "cid", client_secret: "shh", scopes: "default.scope" };
await saveOAuthClient("acme", "any-app", APP);
const { key } = await createApiKey("acme", "admin", "a@acme.test", undefined, "admin", null);

type Fn = (r: InstanceType<typeof NextRequest>, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;
const asKey = (fn: Fn, url: string, body: object) =>
  fn(new NextRequest(`http://x${url}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
const asPerson = (fn: Fn, url: string, body: object, ctx?: { params: Promise<{ id: string }> }) =>
  fn(new NextRequest(`http://x${url}`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${session}`, origin: "http://x", "content-type": "application/json" }, body: JSON.stringify(body) }), ctx);
const scopeOf = (url: string) => new URL(url).searchParams.get("scope");

test("a person: the app's default without scopes, this connection's own with them; the consent is bound to the browser", async () => {
  const plain = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "A_TOKEN", workspace: "desk" });
  assert.equal(plain.status, 200, await plain.clone().text());
  const p = (await plain.json()) as { url: string };
  assert.equal(scopeOf(p.url), "default.scope");
  assert.equal(new URL(p.url).searchParams.get("code_challenge_method"), "S256");
  const state = new URL(p.url).searchParams.get("state")!;
  const cookie = plain.headers.get("set-cookie") ?? "";
  assert.match(cookie, new RegExp(`foldrun_oauth_${state.slice(0, 16)}=`));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /Path=\/v1\/oauth\/callback/);
  const own = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "B_TOKEN", workspace: "desk", scopes: "  read:things   write:things " });
  assert.equal(scopeOf(((await own.json()) as { url: string }).url), "read:things write:things");
});

test("the callback refuses a consent opened in another browser (no binding cookie)", async () => {
  const r = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "C_TOKEN", workspace: "desk" });
  const state = new URL(((await r.json()) as { url: string }).url).searchParams.get("state")!;
  const back = await callback.GET(new NextRequest(`http://x/v1/oauth/callback?code=c&state=${state}`));
  const to = new URL(back.headers.get("location")!);
  assert.match(to.searchParams.get("connect_error") ?? "", /started in another browser/);
});

test("a provider error shows its words only to the browser that started the consent (30 Oct 2026)", async () => {
  // A crafted link: any text, no consent behind it.
  const spoof = await callback.GET(new NextRequest("http://x/v1/oauth/callback?error=x&error_description=Your+account+is+suspended,+call+us"));
  const shown = new URL(spoof.headers.get("location")!).searchParams.get("connect_error") ?? "";
  assert.doesNotMatch(shown, /suspended/);
  assert.match(shown, /did not complete the connection/);
  // The real browser, refused at the provider, hears the provider.
  const r = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "D_TOKEN", workspace: "desk" });
  const state = new URL(((await r.json()) as { url: string }).url).searchParams.get("state")!;
  const binding = /foldrun_oauth_[^=]+=([^;]+)/.exec(r.headers.get("set-cookie") ?? "")![1];
  const denied = await callback.GET(new NextRequest(`http://x/v1/oauth/callback?error=access_denied&error_description=The+user+said+no&state=${state}`, {
    headers: { cookie: `foldrun_oauth_${state.slice(0, 16)}=${binding}` },
  }));
  assert.equal(new URL(denied.headers.get("location")!).searchParams.get("connect_error"), "The user said no");
});

test("a key gets a hand-off page; a signed-in person accepts it into a bound consent with the asked scopes", async () => {
  const r = await asKey(start.POST, "/v1/oauth/start", { client: "any-app", secret: "CLI_TOKEN", workspace: "desk", scopes: "read:cli" });
  assert.equal(r.status, 200);
  const body = (await r.json()) as { url: string; handoff?: boolean };
  assert.equal(body.handoff, true);
  const id = new URL(body.url).pathname.split("/").pop()!;
  assert.match(new URL(body.url).pathname, /^\/dashboard\/connect\/[a-f0-9]{48}$/);
  assert.equal((await peekHandoff(id))?.scopes, "read:cli");
  // A key cannot accept it.
  const byKey = await accept.POST(new NextRequest(`http://x/v1/oauth/handoff/${id}`, { method: "POST", headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ id }) });
  assert.equal(byKey.status, 401);
  const ok = await asPerson(accept.POST as Fn, `/v1/oauth/handoff/${id}`, {}, { params: Promise.resolve({ id }) });
  assert.equal(ok.status, 200, await ok.clone().text());
  const url = ((await ok.json()) as { url: string }).url;
  assert.equal(scopeOf(url), "read:cli");
  assert.match(ok.headers.get("set-cookie") ?? "", /foldrun_oauth_/);
  // A lost answer can be retried: the hand-off stays until a consent from it completes.
  const again = await asPerson(accept.POST as Fn, `/v1/oauth/handoff/${id}`, {}, { params: Promise.resolve({ id }) });
  assert.equal(again.status, 200, "a retried Accept gets a fresh bound consent");
});

test("start refuses scopes of the wrong shape", async () => {
  for (const scopes of [42, "", "a\u0000b", "x".repeat(2001)]) {
    const r = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "B_TOKEN", scopes });
    assert.equal(r.status, 400, String(scopes).slice(0, 20));
  }
  assert.equal(scopesOf(undefined), null);
});

test("reconnect asks for the scopes the connection was made with, not the app's default", async () => {
  setOAuth2Secret("acme", "B_TOKEN", { token_url: APP.token_url, client_id: "cid", client_secret: "shh", refresh_token: "rt" }, "desk");
  await rememberConnection("acme", "B_TOKEN", "desk", { ...APP, scopes: "read:things" });
  const r = await asPerson(reconnect.POST, "/v1/oauth/reconnect", { secret: "B_TOKEN", workspace: "desk" });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(scopeOf(((await r.json()) as { url: string }).url), "read:things");
});

test("an Idempotency-Key retry of a browser-bound start gets its own consent and cookie, not a cookieless replay", async () => {
  const send = () => start.POST(new NextRequest("http://x/v1/oauth/start", {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${session}`, origin: "http://x", "content-type": "application/json", "idempotency-key": "retry-me" },
    body: JSON.stringify({ client: "any-app", secret: "RETRY_TOKEN", workspace: "desk" }),
  }));
  const first = await send();
  const second = await send();
  for (const r of [first, second]) {
    assert.equal(r.status, 200);
    assert.notEqual(r.headers.get("idempotent-replayed"), "true");
    assert.match(r.headers.get("set-cookie") ?? "", /foldrun_oauth_/);
    assert.equal(r.headers.get("x-foldrun-no-replay"), null, "the marker never leaves");
  }
});

test("a hand-off someone may not accept is refused without being used up", async () => {
  const other = await createUser("x@other.test", "correct horse battery staple 9", "other", { request: "free" });
  const otherSession = (await mintSession(other)).value;
  const r = await asKey(start.POST, "/v1/oauth/start", { client: "any-app", secret: "KEEP_TOKEN", workspace: "desk" });
  const id = new URL(((await r.json()) as { url: string }).url).pathname.split("/").pop()!;
  const wrong = await accept.POST(new NextRequest(`http://x/v1/oauth/handoff/${id}`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${otherSession}`, origin: "http://x" } }), { params: Promise.resolve({ id }) });
  assert.equal(wrong.status, 404);
  assert.equal((await peekHandoff(id))?.name, "KEEP_TOKEN", "still there for the right person");
  const ok = await asPerson(accept.POST as Fn, `/v1/oauth/handoff/${id}`, {}, { params: Promise.resolve({ id }) });
  assert.equal(ok.status, 200, await ok.clone().text());
});

test("a callback pinned to another host than the dashboard's refuses to start, naming where to go", async () => {
  process.env.FOLDRUN_OAUTH_CALLBACK_URL = "https://public.example.test/v1/oauth/callback";
  try {
    const r = await asPerson(start.POST, "/v1/oauth/start", { client: "any-app", secret: "HOST_TOKEN", workspace: "desk" });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /open the dashboard at https:\/\/public\.example\.test/);
  } finally {
    delete process.env.FOLDRUN_OAUTH_CALLBACK_URL;
  }
});

test("the public presets endpoint serves the shared catalogue without credentials", async () => {
  const { GET } = await import("../app/v1/oauth/presets/route.ts");
  const { OAUTH_PROVIDER_PRESETS } = await import("../../foldrun-core/src/oauth-presets.ts");
  const res = GET();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /public/);
  assert.deepEqual(await res.json(), { providers: OAUTH_PROVIDER_PRESETS });
});

test("tool OAuth consent returns to the same organization, project and draft", async () => {
  const flow = "44fd3a9b-b061-4722-a312-6bd09f295e2d";
  const body = { client: "any-app", secret: "TOOL_OAUTH", workspace: "desk" };
  const invalid = await asPerson(start.POST, "/v1/oauth/start", { ...body, connection_flow: "https://elsewhere.test" });
  assert.equal(invalid.status, 400);
  const started = await asPerson(start.POST, "/v1/oauth/start", { ...body, connection_flow: flow });
  assert.equal(started.status, 200, await started.clone().text());
  const state = new URL(((await started.json()) as { url: string }).url).searchParams.get("state")!;
  const cookie = started.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const url = `http://x/v1/oauth/callback?state=${state}&error=access_denied`;
  const response = await callback.GET(new NextRequest(url, { headers: { cookie } }));
  const returned = new URL(response.headers.get("location")!);
  assert.equal(returned.pathname, "/dashboard/library/oauth");
  assert.equal(returned.searchParams.get("tenant"), "acme");
  assert.equal(returned.searchParams.get("project"), "desk");
  assert.equal(returned.searchParams.get("flow"), flow);
  assert.equal(returned.searchParams.get("connect_error"), "access_denied");
  assert.equal(response.headers.getSetCookie().length, 2);
  const unbound = await callback.GET(new NextRequest(url));
  assert.equal(new URL(unbound.headers.get("location")!).pathname, "/dashboard/settings");
});

test("new dashboard apps atomically reserve an organization-wide name", async () => {
  const { POST } = await import("../app/v1/oauth/clients/route.ts");
  const { getOAuthClient } = await import("../../foldrun-platform/src/oauth-clients.ts");
  const save = (client_id: string, create_only: boolean) => asPerson(POST, "/v1/oauth/clients", {
    name: "shared-app", config: { ...APP, client_id }, create_only,
  });
  const attempts = await Promise.all([save("project-one", true), save("project-two", true)]);
  assert.deepEqual(attempts.map((res) => res.status).sort(), [200, 409]);
  const winner = attempts[0].ok ? "project-one" : "project-two";
  assert.equal((await getOAuthClient("acme", "shared-app"))?.client_id, winner);
  assert.equal((await save("replacement", true)).status, 409);
  assert.equal((await getOAuthClient("acme", "shared-app"))?.client_id, winner);
  assert.equal((await save("replacement", false)).status, 200);
});

test("a standalone reconnect returns to the project Connections page", async (t) => {
  const { hop_ } = await import("../../foldrun-platform/src/ssrf.ts");
  t.mock.method(hop_, "fetch", async (url: string) => {
    assert.equal(url, APP.token_url);
    return Response.json({ access_token: "fresh-access", refresh_token: "fresh-refresh" });
  });
  const body = { secret: "RECONNECT_TOKEN", workspace: "desk", connection_flow: "dashboard" };
  setOAuth2Secret("acme", body.secret, { token_url: APP.token_url, client_id: "cid", client_secret: "shh", refresh_token: "old-refresh" }, body.workspace);
  await rememberConnection("acme", body.secret, body.workspace, APP);

  for (const result of ["error=access_denied", "code=approved"]) {
    const r = await asPerson(reconnect.POST, "/v1/oauth/reconnect", body);
    assert.equal(r.status, 200, await r.clone().text());
    const state = new URL(((await r.json()) as { url: string }).url).searchParams.get("state")!;
    const cookie = r.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
    const response = await callback.GET(new NextRequest(`http://x/v1/oauth/callback?state=${state}&${result}`, { headers: { cookie } }));
    const returned = new URL(response.headers.get("location")!);
    assert.equal(returned.pathname, "/dashboard/library/oauth");
    assert.equal(returned.searchParams.get("tenant"), "acme");
    assert.equal(returned.searchParams.get("project"), "desk");
    if (result.startsWith("error=")) assert.equal(returned.searchParams.get("connect_error"), "access_denied");
    else assert.equal(returned.searchParams.get("connected"), body.secret);
  }
});

test("draft consent refuses a secret created after approval starts", async (t) => {
  const { hop_ } = await import("../../foldrun-platform/src/ssrf.ts");
  const { oauth2ValueAt } = await import("../../foldrun-core/src/secrets.ts");
  const exchange = t.mock.method(hop_, "fetch", async (_url: string, init?: RequestInit) => {
    assert.equal(new URLSearchParams(String(init?.body)).get("grant_type"), "authorization_code");
    return Response.json({ access_token: "fresh-access", refresh_token: "fresh-refresh" });
  });
  const secret = "DRAFT_RACE_TOKEN";
  const request = { client: "any-app", secret, workspace: "desk", create_only: true, connection_flow: "e5ed4a36-3f5e-4eca-9ba1-1e4accc06876" };
  const result = await asPerson(start.POST, "/v1/oauth/start", request);
  assert.equal(result.status, 200, await result.clone().text());
  setOAuth2Secret("acme", secret, { token_url: APP.token_url, client_id: "other-app", refresh_token: "existing-refresh" }, "desk");

  const state = new URL((await result.json()).url).searchParams.get("state")!;
  const cookie = result.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const response = await callback.GET(new NextRequest(`http://x/v1/oauth/callback?state=${state}&code=approved`, { headers: { cookie } }));
  const returned = new URL(response.headers.get("location")!);
  assert.equal(returned.searchParams.get("connected"), null);
  assert.match(returned.searchParams.get("connect_error") ?? "", /already exists/);
  assert.equal(JSON.parse(oauth2ValueAt("acme", secret, "desk")!.slice("@oauth2 ".length)).refresh_token, "existing-refresh");
  assert.equal(exchange.mock.callCount(), 1);
});

test("draft client credentials are claimed atomically in the destination vault", async () => {
  const { PUT } = await import("../app/v1/secrets/route.ts");
  const { oauth2ValueAt } = await import("../../foldrun-core/src/secrets.ts");
  const name = "DRAFT_SERVICE_TOKEN";
  const save = (client_id: string) => PUT(new NextRequest("http://x/v1/secrets", {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name, create_only: true, oauth2: { token_url: APP.token_url, client_id, client_secret: "shh", grant_type: "client_credentials" } }),
  }));
  const results = await Promise.all([save("one"), save("two")]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.equal(JSON.parse(oauth2ValueAt("acme", name)!.slice("@oauth2 ".length)).client_id, results[0].ok ? "one" : "two");
});

test("draft device consent refuses a secret created before the approving poll", async (t) => {
  const device = await import("../app/v1/oauth/device/route.ts");
  const poll = await import("../app/v1/oauth/device/[id]/route.ts");
  const { hop_ } = await import("../../foldrun-platform/src/ssrf.ts");
  const { oauth2ValueAt } = await import("../../foldrun-core/src/secrets.ts");
  const deviceUrl = "https://auth.example.test/device";
  await saveOAuthClient("acme", "device-app", { ...APP, device_url: deviceUrl });
  t.mock.method(hop_, "fetch", async (url: string) => url === deviceUrl
    ? Response.json({ device_code: "private-code", user_code: "PUBLIC-CODE", verification_uri: deviceUrl, expires_in: 600, interval: 5 })
    : Response.json({ access_token: "new-access", refresh_token: "new-refresh" }));

  const secret = "DRAFT_DEVICE_TOKEN";
  const result = await asPerson(device.POST, "/v1/oauth/device", { client: "device-app", secret, workspace: "desk", create_only: true });
  assert.equal(result.status, 200, await result.clone().text());
  const { id } = await result.json();
  setOAuth2Secret("acme", secret, { token_url: APP.token_url, client_id: "other-app", refresh_token: "existing-refresh" }, "desk");

  const response = await asPerson(poll.POST as Fn, `/v1/oauth/device/${id}`, {}, { params: Promise.resolve({ id }) });
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal(JSON.parse(oauth2ValueAt("acme", secret, "desk")!.slice("@oauth2 ".length)).refresh_token, "existing-refresh");
});
