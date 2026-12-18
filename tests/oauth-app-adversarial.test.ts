// Adversarial pass (C, 16 Dec 2026) over OAuth apps for the REST API: A
// third-party app registers, a person approves the scopes it asks for (never
// more than their role and projects), and the app calls /v1 with a scoped,
// revocable token — never the person's key. End to end through the routes:
// discovery, registration, the approval page, PKCE, the code exchange, calls
// to /v1 inside and outside the token's scopes, refresh rotation and reuse,
// revocation (RFC 7009, Settings, a removed project), and the routes that
// stay a person's own.
//
//   FOLDRUN_RUN_ISOLATION=container node --import ./tests/register.mjs --test tests/oauth-app.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-oauth-adv-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
// tests/oauth-app-db.test.ts runs this same file against Postgres.
if (process.env.FOLDRUN_OAUTH_APP_ON_DB !== "1") delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://app.example.test";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.example.test";
process.env.FOLDRUN_API_RATE_LIMIT = "off";
process.env.ANTHROPIC_API_KEY = "sk-ant-test-invalid-oauth-app";

const ORIGIN = "https://app.example.test";
const API = `${ORIGIN}/v1`;
const CALLBACK = "https://app.thirdparty.example/oauth/callback";
const PW = "Correct-Horse-Battery-77";

if (process.env.FOLDRUN_OAUTH_APP_ON_DB === "1") await (await import("@/platform/db.ts")).migrate();
const { NextRequest } = await import("next/server");
const { createUser, mintSession, findUserById, SESSION_COOKIE } = await import("../server/users.ts");
type Req = InstanceType<typeof NextRequest>;
type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: Req, ctx: Ctx) => Promise<Response> | Response;
const mod = async (p: string) => (await import(p)) as Record<string, Handler>;
const register = await mod("../app/v1/mcp/oauth/register/route.ts");
const authorize = await mod("../app/v1/mcp/oauth/authorize/route.ts");
const token = await mod("../app/v1/mcp/oauth/token/route.ts");
const revoke = await mod("../app/v1/mcp/oauth/revoke/route.ts");
const connections = await mod("../app/v1/mcp/connections/route.ts");
const connection = await mod("../app/v1/mcp/connections/[id]/route.ts");
const workspacesRoute = await mod("../app/v1/projects/route.ts");
const workspaceRoute = await mod("../app/v1/projects/[workspace]/route.ts");
const storageRoute = await mod("../app/v1/projects/[workspace]/storage/route.ts");


function workspace(tenant: string, name: string) {
  const ws = path.join(DATA, tenant, "workspaces", name);
  fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
  fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${name}\n---\n`);
  fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
  fs.writeFileSync(path.join(ws, "flows/weekly.md"), "---\nname: weekly\ntrigger: manual\n---\n\n1. [[writer]] — write the weekly note\n");
}

const owner = await createUser("ana@acme.test", PW, "acme", { request: "free" });
const beta = await createUser("bob@beta.test", PW, "beta", { request: "free" });
workspace("acme", "desk");
workspace("beta", "desk");
const cookieFor = async (id: string) => `${SESSION_COOKIE}=${(await mintSession((await findUserById(id))!)).value}`;
const ownerCookie = await cookieFor(owner.id);
const betaCookie = await cookieFor(beta.id);

const ctx = (params: Record<string, string> = {}): Ctx => ({ params: Promise.resolve(params) });
const bearer = (t: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${t}`, ...extra });
const getAs = (h: Handler, url: string, headers: Record<string, string>, params: Record<string, string> = {}) => h(new NextRequest(url, { headers }), ctx(params));
const postJson = (h: Handler, url: string, body: unknown, headers: Record<string, string> = {}, params: Record<string, string> = {}) =>
  h(new NextRequest(url, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: JSON.stringify(body) }), ctx(params));
const form = (h: Handler, url: string, body: Record<string, string>) =>
  h(new NextRequest(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() }), ctx());
const tokenForm = (body: Record<string, string>) => form(token.POST, `${ORIGIN}/v1/mcp/oauth/token`, body);

function pkce() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}

async function newClient(redirects: string[] = [CALLBACK], name = "Reports Inc") {
  const res = await postJson(register.POST, `${ORIGIN}/v1/mcp/oauth/register`, { client_name: name, redirect_uris: redirects, token_endpoint_auth_method: "none" });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()) as { client_id: string };
}

function requestQuery(clientId: string, challenge: string | null, extra: Record<string, string | null> = {}) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge ?? "", code_challenge_method: "S256", state: "st-9", scope: "project:read runs:read flows:run" });
  if (challenge === null) q.delete("code_challenge");
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  return q.toString();
}

const ask = (request: string, cookie = ownerCookie) => getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(request)}`, { cookie });
const approve = (request: string, extra: Record<string, unknown> = {}, cookie = ownerCookie) => postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", ...extra }, { cookie });

async function connect(opts: { cookie?: string; redirects?: string[]; redirect?: string; scope?: string; workspaces?: string[] } = {}) {
  const redirect = opts.redirect ?? CALLBACK;
  const client = await newClient(opts.redirects ?? [redirect]);
  const { verifier, challenge } = pkce();
  const ok = await approve(requestQuery(client.client_id, challenge, { redirect_uri: redirect, ...(opts.scope ? { scope: opts.scope } : {}) }), opts.workspaces ? { workspaces: opts.workspaces } : {}, opts.cookie);
  const body = (await ok.json()) as { redirect?: string; error?: string };
  assert.ok(body.redirect, body.error);
  const code = new URL(body.redirect!).searchParams.get("code")!;
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier, resource: API });
  assert.equal(res.status, 200, await res.clone().text());
  return { client, code, verifier, ...((await res.json()) as { access_token: string; refresh_token: string; scope: string }) };
}

const listWs = (t: string) => getAs(workspacesRoute.GET, `${API}/projects`, bearer(t));
const getWs = (t: string, ws = "desk") => getAs(workspaceRoute.GET, `${API}/projects/${ws}`, bearer(t), { workspace: ws });

test("redirect URIs are matched exactly, at the approval page and again at the token request", async () => {
  const client = await newClient();
  const { challenge } = pkce();
  const near = [
    `${CALLBACK}/`, `${CALLBACK}/x`, `${CALLBACK}?a=1`, `${CALLBACK}#f`, `${CALLBACK}.evil.test`,
    "https://APP.thirdparty.example/oauth/callback/", "https://app.thirdparty.example.evil.test/oauth/callback",
    "https://app.thirdparty.example:444/oauth/callback", "http://app.thirdparty.example/oauth/callback",
    "https://evil.test/oauth/callback", "https://app.thirdparty.example@evil.test/oauth/callback",
    "http://localhost:9/oauth/callback", "javascript:alert(1)", "https://app.thirdparty.example/oauth/%63allback",
  ];
  for (const uri of near) {
    const q = requestQuery(client.client_id, challenge, { redirect_uri: uri });
    const g = await ask(q);
    assert.equal(g.status, 400, `GET ${uri} must be refused, not redirected: ${g.status}`);
    assert.ok(!(await g.clone().text()).includes('"redirect"'), `GET ${uri} must not carry a redirect`);
    const p = await approve(q);
    assert.equal(p.status, 400, `POST ${uri}`);
  }
  // Two registered and none named: no guessing.
  const two = await newClient([CALLBACK, "https://app.thirdparty.example/other"]);
  assert.equal((await ask(requestQuery(two.client_id, challenge, { redirect_uri: null }))).status, 400);

  // At the token request the code goes with the very redirect it was sent to.
  const c = await newClient([CALLBACK, "https://app.thirdparty.example/other"]);
  const v = pkce();
  const ok = (await (await approve(requestQuery(c.client_id, v.challenge))).json()) as { redirect: string };
  const code = new URL(ok.redirect).searchParams.get("code")!;
  const swapped = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: "https://app.thirdparty.example/other", client_id: c.client_id, code_verifier: v.verifier });
  assert.equal(swapped.status, 400, "a registered but different redirect_uri is not the one the code went to");
  const retry = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: c.client_id, code_verifier: v.verifier });
  assert.equal(retry.status, 400, "and the code was spent by that try");
});

test("registration refuses redirects an app could use to take a code", async () => {
  for (const uri of ["http://evil.test/cb", "http://localhost.evil.test/cb", "http://127.0.0.1.evil.test/cb", "http://0.0.0.0/cb", "http://localhost@evil.test/cb", "https://u:p@app.example/cb", "https://app.example/cb#x", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://app.example/cb", "app.example/cb", ""]) {
    const res = await postJson(register.POST, `${ORIGIN}/v1/mcp/oauth/register`, { client_name: "x", redirect_uris: [uri] });
    assert.equal(res.status, 400, uri);
  }
});

test("a loopback app may move its port and nothing else", async () => {
  const reg = "http://127.0.0.1/cb";
  const client = await newClient([reg]);
  const { challenge } = pkce();
  assert.equal((await ask(requestQuery(client.client_id, challenge, { redirect_uri: "http://127.0.0.1:53124/cb" }))).status, 200);
  for (const uri of ["http://127.0.0.1:53124/cb2", "http://127.0.0.1:53124/cb?x=1", "http://localhost:53124/cb", "http://[::1]:53124/cb", "https://127.0.0.1:53124/cb", "http://127.0.0.1.evil.test:53124/cb", "http://127.0.0.1:53124/cb#x"]) {
    assert.equal((await ask(requestQuery(client.client_id, challenge, { redirect_uri: uri }))).status, 400, uri);
  }
});

test("PKCE is required: no challenge, a weak one, plain, a bad verifier — each is refused, and a bad try spends the code", async () => {
  const client = await newClient();
  const v = pkce();
  const redirectError = async (q: string) => new URL(((await (await ask(q)).json()) as { redirect: string }).redirect).searchParams.get("error");
  assert.equal(await redirectError(requestQuery(client.client_id, null)), "invalid_request", "no code_challenge");
  assert.equal(await redirectError(requestQuery(client.client_id, v.challenge, { code_challenge_method: "plain" })), "invalid_request", "plain");
  assert.equal(await redirectError(requestQuery(client.client_id, v.challenge, { code_challenge_method: null })), "invalid_request", "method unsaid is plain");
  assert.equal(await redirectError(requestQuery(client.client_id, "short")), "invalid_request", "a challenge too short");
  const noChallenge = (await (await approve(requestQuery(client.client_id, null))).json()) as { redirect?: string };
  assert.ok(noChallenge.redirect && !new URL(noChallenge.redirect).searchParams.get("code"), "a hand-made POST without a challenge gets an error, never a code");

  const getCode = async () => {
    const w = pkce();
    const ok = (await (await approve(requestQuery(client.client_id, w.challenge))).json()) as { redirect: string };
    return { ...w, code: new URL(ok.redirect).searchParams.get("code")! };
  };
  const base = (c: { code: string }) => ({ grant_type: "authorization_code", code: c.code, redirect_uri: CALLBACK, client_id: client.client_id });
  const a = await getCode();
  assert.equal((await tokenForm(base(a))).status, 400, "no verifier at all");
  assert.equal((await tokenForm({ ...base(a), code_verifier: a.verifier })).status, 400, "the first bad try spent the code");
  const b = await getCode();
  assert.equal((await tokenForm({ ...base(b), code_verifier: b.challenge })).status, 400, "the challenge sent as the verifier (plain)");
  const c = await getCode();
  assert.equal((await tokenForm({ ...base(c), code_verifier: "x".repeat(43) })).status, 400, "a wrong verifier");
  const d = await getCode();
  assert.equal((await tokenForm({ ...base(d), code_verifier: d.verifier })).status, 200, "control: the right verifier");
});

test("a code and a token belong to the app they were issued to", async () => {
  const a = await connect();
  const other = await newClient();
  // Another app's client_id with this app's code or refresh token.
  const w = pkce();
  const ok = (await (await approve(requestQuery(a.client.client_id, w.challenge))).json()) as { redirect: string };
  const code = new URL(ok.redirect).searchParams.get("code")!;
  assert.equal((await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: other.client_id, code_verifier: w.verifier })).status, 400);
  assert.equal((await tokenForm({ grant_type: "refresh_token", refresh_token: a.refresh_token, client_id: other.client_id })).status, 400, "another app's refresh");
  // Another app may not revoke it (RFC 7009 §2.1) and the token still stands.
  const rv = await form(revoke.POST, `${ORIGIN}/v1/mcp/oauth/revoke`, { token: a.access_token, client_id: other.client_id });
  assert.equal(rv.status, 400);
  assert.equal((await listWs(a.access_token)).status, 200);
  // A refresh token as a code, a code as a refresh token, an access token as a refresh token: nothing.
  assert.equal((await tokenForm({ grant_type: "authorization_code", code: a.refresh_token, redirect_uri: CALLBACK, client_id: a.client.client_id, code_verifier: a.verifier })).status, 400);
  assert.equal((await tokenForm({ grant_type: "refresh_token", refresh_token: a.access_token, client_id: a.client.client_id })).status, 400);
  assert.equal((await tokenForm({ grant_type: "refresh_token", refresh_token: code, client_id: a.client.client_id })).status, 400);
  assert.equal((await listWs(a.access_token)).status, 200, "none of that touched the connection");
  // The token request may not name a scope at the code exchange to widen it.
  const w2 = pkce();
  const ok2 = (await (await approve(requestQuery(a.client.client_id, w2.challenge, { scope: "runs:read" }))).json()) as { redirect: string };
  const code2 = new URL(ok2.redirect).searchParams.get("code")!;
  const got = (await (await tokenForm({ grant_type: "authorization_code", code: code2, redirect_uri: CALLBACK, client_id: a.client.client_id, code_verifier: w2.verifier, scope: "runs:read storage:write organization:read" })).json()) as { scope: string; access_token: string };
  assert.equal(got.scope, "runs:read");
  assert.equal((await listWs(got.access_token)).status, 403);
});

test("a token never leaves its account: another account's person cannot see, revoke or borrow it", async () => {
  const a = await connect();
  const listed = (await (await getAs(connections.GET, `${API}/mcp/connections`, { cookie: ownerCookie })).json()) as { connections: { id: string }[] };
  const id = listed.connections.find((c) => c)!.id;
  assert.equal((await getAs(connection.GET, `${API}/mcp/connections/${id}`, { cookie: betaCookie }, { id })).status, 404);
  const del = await connection.DELETE(new NextRequest(`${API}/mcp/connections/${id}`, { method: "DELETE", headers: { cookie: betaCookie, origin: ORIGIN } }), ctx({ id }));
  assert.equal(del.status, 404);
  const betaList = (await (await getAs(connections.GET, `${API}/mcp/connections`, { cookie: betaCookie })).json()) as { connections: unknown[] };
  assert.equal(betaList.connections.length, 0);
  // Both accounts have a project "desk": the token is acme's and only acme's.
  const mine = (await (await getWs(a.access_token)).json()) as { name?: string; workspace?: { name: string } };
  assert.equal(mine.name ?? mine.workspace?.name, "desk");
  const listedWs = (await (await listWs(a.access_token)).json()) as { projects: { name: string; organization?: string }[] };
  assert.ok(listedWs.projects.every((w) => !w.organization || w.organization === "acme"));
  assert.equal((await listWs(a.access_token)).status, 200);
  // A beta person's approval, exchanged by acme's app, is a grant in beta: the app may not mix accounts by client.
  const w = pkce();
  const bok = (await (await approve(requestQuery(a.client.client_id, w.challenge), {}, betaCookie)).json()) as { redirect: string };
  const bcode = new URL(bok.redirect).searchParams.get("code")!;
  const bt = (await (await tokenForm({ grant_type: "authorization_code", code: bcode, redirect_uri: CALLBACK, client_id: a.client.client_id, code_verifier: w.verifier })).json()) as { access_token: string };
  const betaWs = (await (await listWs(bt.access_token)).json()) as { projects: { name: string }[] };
  assert.equal(betaWs.projects.length, 1);
  fs.writeFileSync(path.join(DATA, "beta", "workspaces", "desk", "SECRET.txt"), "beta only");
  assert.equal((await getAs(storageRoute.GET, `${API}/projects/desk/storage`, bearer(bt.access_token), { workspace: "desk" })).status, 403, "beta's token has no storage scope");
});

test("signing a person's grant out: revoking the access token ends the refresh token and the other way round", async () => {
  const x = await connect();
  assert.equal((await form(revoke.POST, `${ORIGIN}/v1/mcp/oauth/revoke`, { token: x.refresh_token, client_id: x.client.client_id })).status, 200);
  assert.equal((await listWs(x.access_token)).status, 401);
  assert.equal((await tokenForm({ grant_type: "refresh_token", refresh_token: x.refresh_token, client_id: x.client.client_id })).status, 400);
  // An unknown token and a code are answered 200 and change nothing.
  const y = await connect();
  assert.equal((await form(revoke.POST, `${ORIGIN}/v1/mcp/oauth/revoke`, { token: "fapp_at_nonsense", client_id: y.client.client_id })).status, 200);
  assert.equal((await form(revoke.POST, `${ORIGIN}/v1/mcp/oauth/revoke`, { token: y.code, client_id: y.client.client_id })).status, 200);
  assert.equal((await listWs(y.access_token)).status, 200);
});

test("an app's token is not a bearer anywhere else: query string, another prefix, the sign-in endpoints", async () => {
  const t = await connect();
  const viaQuery = await getAs(workspacesRoute.GET, `${API}/projects?access_token=${t.access_token}&token=${t.access_token}`, {});
  assert.equal(viaQuery.status, 401);
  for (const odd of [t.access_token.replace("fapp_at_", "fmcp_at_"), t.access_token.toUpperCase(), ` ${t.access_token.slice(0, -1)}`, t.refresh_token]) {
    assert.ok([401, 403].includes((await listWs(odd)).status), odd.slice(0, 12));
  }
  // The sign-in endpoints know nothing of it, and a token sent there is not revoked.
  const signinRevoke = await mod("../app/v1/signin/revoke/route.ts");
  const r = await form(signinRevoke.POST, `${ORIGIN}/v1/signin/revoke`, { token: t.access_token });
  assert.equal(r.status, 200);
  assert.equal((await listWs(t.access_token)).status, 200, "sign-out revokes a sign-in's key only");
  const signinToken = await mod("../app/v1/signin/token/route.ts");
  const w = pkce();
  const ok = (await (await approve(requestQuery(t.client.client_id, w.challenge))).json()) as { redirect: string };
  const code = new URL(ok.redirect).searchParams.get("code")!;
  const cross = await form(signinToken.POST, `${ORIGIN}/v1/signin/token`, { grant_type: "authorization_code", code, code_verifier: w.verifier, redirect_uri: CALLBACK, client_id: t.client.client_id });
  assert.equal(cross.status, 400, "an app's code is not a sign-in's");
  const tok = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: t.client.client_id, code_verifier: w.verifier });
  assert.equal(tok.status, 200, "and that try did not spend it");
});

test("an app limited to some projects cannot read the account library; one with every project can", async () => {
  const some = await connect({ scope: "project:read", workspaces: ["desk"] });
  const all = await connect({ scope: "project:read" });
  const libRoute = await mod("../app/v1/organization/tools/route.ts");
  const lib = (t: string) => getAs(libRoute.GET, `${API}/organization/tools`, bearer(t));
  const refused = await lib(some.access_token);
  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /every project in the organization/);
  assert.equal((await lib(all.access_token)).status, 200);
});
