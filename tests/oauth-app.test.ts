// FOL-682 (integrations plan I5): OAuth apps for the whole REST API. A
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

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-oauth-app-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
// tests/oauth-app-db.test.ts runs this same file against Postgres.
if (process.env.FOLDRUN_OAUTH_APP_ON_DB !== "1") delete process.env.FOLDRUN_DATABASE_URL;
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
const { createUser, mintSession, findUserById, setMemberRole, changeEmail, SESSION_COOKIE } = await import("../server/users.ts");
const { resolveTenant } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: Req, ctx: Ctx) => Promise<Response> | Response;
const mod = async (p: string) => (await import(p)) as Record<string, Handler>;
const asm = await mod("../app/.well-known/oauth-authorization-server/route.ts");
const prmApi = await mod("../app/.well-known/oauth-protected-resource/v1/route.ts");
const register = await mod("../app/v1/mcp/oauth/register/route.ts");
const authorize = await mod("../app/v1/mcp/oauth/authorize/route.ts");
const token = await mod("../app/v1/mcp/oauth/token/route.ts");
const revoke = await mod("../app/v1/mcp/oauth/revoke/route.ts");
const mcp = await mod("../app/v1/mcp/route.ts");
const connections = await mod("../app/v1/mcp/connections/route.ts");
const connection = await mod("../app/v1/mcp/connections/[id]/route.ts");
const workspacesRoute = await mod("../app/v1/projects/route.ts");
const workspaceRoute = await mod("../app/v1/projects/[workspace]/route.ts");
const runsRoute = await mod("../app/v1/projects/[workspace]/runs/route.ts");
const storageRoute = await mod("../app/v1/projects/[workspace]/storage/route.ts");
const vocabularyRoute = await mod("../app/v1/projects/[workspace]/vocabulary/route.ts");
const flowRun = await mod("../app/v1/projects/[workspace]/flows/[flow]/run/route.ts");
const keysRoute = await mod("../app/v1/keys/route.ts");
const socketRoute = await mod("../app/v1/projects/[workspace]/socket/route.ts");
const teamRoute = await mod("../app/v1/organization/route.ts");
const sessionsRoute = await mod("../app/v1/auth/sessions/route.ts");
const mfaSetup = await mod("../app/v1/auth/mfa/setup/route.ts");
const prefs = await mod("../app/v1/me/preferences/route.ts");
const { proxy } = await import("../proxy.ts");
const oauth = await import("../server/mcp-oauth.ts");

test("the proxy's prefixes are the server's", async () => {
  assert.equal(oauth.ACCESS_PREFIX, "fmcp_at_");
  assert.equal(oauth.APP_ACCESS_PREFIX, "fapp_at_");
});

function workspace(tenant: string, name: string) {
  const ws = path.join(DATA, tenant, "workspaces", name);
  fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
  fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${name}\n---\n`);
  fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
  fs.writeFileSync(path.join(ws, "flows/weekly.md"), "---\nname: weekly\ntrigger: manual\n---\n\n1. [[writer]] — write the weekly note\n");
}

const owner = await createUser("ana@acme.test", PW, "acme", { request: "free" });
const editor = await createUser("vic@acme.test", PW, "acme", { joining: true, role: "editor" });
const viewer = await createUser("wen@acme.test", PW, "acme", { joining: true, role: "viewer" });
workspace("acme", "desk");
workspace("acme", "other");
workspace("acme", "scratch");
const cookieFor = async (id: string) => `${SESSION_COOKIE}=${(await mintSession((await findUserById(id))!)).value}`;
const ownerCookie = await cookieFor(owner.id);
const editorCookie = await cookieFor(editor.id);
const viewerCookie = await cookieFor(viewer.id);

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

async function newClient() {
  const res = await postJson(register.POST, `${ORIGIN}/v1/mcp/oauth/register`, { client_name: "Reports Inc", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" });
  assert.equal(res.status, 201);
  return (await res.json()) as { client_id: string };
}

function requestQuery(clientId: string, challenge: string, extra: Record<string, string | null> = {}) {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: "S256", state: "st-9", scope: "project:read runs:read flows:run" });
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) q.delete(k);
    else q.set(k, v);
  }
  return q.toString();
}

/** Register, approve as `cookie`, exchange: the tokens. */
async function connect(opts: { cookie?: string; scope?: string; scopes?: string[] | null; workspaces?: string[] | null; resource?: string | null } = {}) {
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const request = requestQuery(client.client_id, challenge, { ...(opts.scope ? { scope: opts.scope } : {}), ...(opts.resource !== undefined ? { resource: opts.resource } : {}) });
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", scopes: opts.scopes ?? null, workspaces: opts.workspaces ?? null }, { cookie: opts.cookie ?? ownerCookie });
  const body = (await ok.json()) as { redirect?: string; error?: string };
  assert.ok(body.redirect, body.error);
  const back = new URL(body.redirect!);
  assert.equal(back.searchParams.get("state"), "st-9");
  assert.equal(back.searchParams.get("iss"), ORIGIN);
  const code = back.searchParams.get("code")!;
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier, resource: API });
  assert.equal(res.status, 200, await res.clone().text());
  return { client, code, verifier, ...((await res.json()) as { access_token: string; refresh_token: string; scope: string; expires_in: number }) };
}

const listWs = (t: string) => getAs(workspacesRoute.GET, `${API}/projects`, bearer(t));
const listRuns = (t: string, ws = "desk") => getAs(runsRoute.GET, `${API}/projects/${ws}/runs`, bearer(t), { workspace: ws });
const errorOf = async (res: Response) => {
  const b = (await res.json()) as { error?: string | { message?: string; code?: string }; code?: string };
  return typeof b.error === "object" ? { message: b.error.message ?? "", code: b.error.code } : { message: b.error ?? "", code: b.code };
};

test("discovery: the REST API is a protected resource of the same server, with its own scopes", async () => {
  const doc = (await (await getAs(prmApi.GET, `${ORIGIN}/.well-known/oauth-protected-resource/v1`, {})).json()) as Record<string, unknown>;
  assert.equal(doc.resource, API);
  assert.deepEqual(doc.authorization_servers, [ORIGIN]);
  assert.ok((doc.scopes_supported as string[]).includes("runs:read"));
  assert.ok(!(doc.scopes_supported as string[]).includes("mcp:read"));
  const as = (await (await getAs(asm.GET, `${ORIGIN}/.well-known/oauth-authorization-server`, {})).json()) as Record<string, string[]>;
  for (const s of ["mcp:read", "project:read", "runs:read", "flows:run", "storage:write"]) assert.ok(as.scopes_supported.includes(s), s);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
});

test("an existing project grant opens only its original projects after the rename", async () => {
  const t = await connect({ scope: "project:read", workspaces: ["desk"] });
  const live = await oauth.resolveAccessToken(t.access_token);
  assert.ok(live.ok);
  const { keyedStore } = await import("@/platform/keyed-store.ts");
  const { mcpOauthGrants } = await import("@/platform/schema.ts");
  const { accountDir } = await import("@/lib/store.ts");
  const records = keyedStore<typeof live.grant>(mcpOauthGrants, (tenant) => path.join(accountDir(tenant), "mcp-oauth-grants.json"));
  for (const legacy of ["workspace:read", "workspaces:read"]) {
    await records.put("acme", live.grant.id, { ...live.grant, scope: legacy });
    assert.equal((await listWs(t.access_token)).status, 200);
    const other = await getAs(workspaceRoute.GET, `${API}/projects/other`, bearer(t.access_token), { workspace: "other" });
    assert.equal(other.status, 403);
    assert.equal((await oauth.getGrant("acme", live.grant.id))?.scope, "project:read");
  }
  const refreshed = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id });
  assert.equal((await refreshed.json()).scope, "project:read");
});

test("project vocabulary gives member suggestions to the dashboard, never to OAuth apps", async () => {
  const app = await connect({ scope: "project:read", workspaces: ["desk"] });
  const url = `${API}/projects/desk/vocabulary`;
  const params = { workspace: "desk" };
  const personal = await getAs(vocabularyRoute.GET, url, { cookie: ownerCookie }, params);
  assert.equal(personal.status, 200);
  assert.ok((await personal.json()).members.includes("vic@acme.test"));
  const response = await getAs(vocabularyRoute.GET, url, bearer(app.access_token, { cookie: ownerCookie }), params);
  assert.equal(response.status, 200);
  const vocabulary = await response.json();
  assert.deepEqual(vocabulary.agents, ["writer"]);
  assert.deepEqual(vocabulary.members, []);
});

test("stored organization scopes continue to authorize and refresh", async () => {
  const t = await connect({ scope: "organization:read" });
  const live = await oauth.resolveAccessToken(t.access_token);
  assert.ok(live.ok);
  const { keyedStore } = await import("@/platform/keyed-store.ts");
  const { mcpOauthGrants } = await import("@/platform/schema.ts");
  const { accountDir } = await import("@/lib/store.ts");
  const records = keyedStore<typeof live.grant>(mcpOauthGrants, (tenant) => path.join(accountDir(tenant), "mcp-oauth-grants.json"));
  for (const scope of ["account:read", "team:read"]) {
    await records.put("acme", live.grant.id, { ...live.grant, scope });
    const resolved = await oauth.resolveAccessToken(t.access_token);
    assert.ok(resolved.ok);
    assert.deepEqual(resolved.scopes, ["organization:read"]);
    assert.equal((await oauth.getGrant("acme", live.grant.id))?.scope, "organization:read");
  }
  const refreshed = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id, scope: "account:read" });
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).scope, "organization:read");
});

test("the approval page says what the app asks for, and what the person's role cannot give", async () => {
  const client = await newClient();
  const { challenge } = pkce();
  const request = requestQuery(client.client_id, challenge, { scope: "runs:read flows:run storage:write" });
  const ask = (await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(request)}`, { cookie: viewerCookie })).json()) as { resource: string; scopes: string[]; withheld: string[] };
  assert.equal(ask.resource, "api");
  assert.deepEqual(ask.scopes, ["runs:read", "flows:run", "storage:write"]);
  assert.deepEqual(ask.withheld, ["flows:run", "storage:write"], "a viewer gives reading only");

  const redirectOf = async (q: string) => new URL(((await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(q)}`, { cookie: ownerCookie })).json()) as { redirect: string }).redirect);
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { scope: "runs:read mcp:read" }))).searchParams.get("error"), "invalid_scope", "never mixed");
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { scope: "mcp:read", resource: API }))).searchParams.get("error"), "invalid_scope", "/v1 with /v1/mcp's scopes");
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { scope: null, resource: API }))).searchParams.get("error"), "invalid_scope", "/v1 names its scopes");
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { scope: "workspace:read" }))).searchParams.get("error"), "invalid_scope");
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { scope: "admin:everything" }))).searchParams.get("error"), "invalid_scope");
  assert.equal((await redirectOf(requestQuery(client.client_id, challenge, { resource: "https://evil.example/v1" }))).searchParams.get("error"), "invalid_target");
  const two = new URLSearchParams(requestQuery(client.client_id, challenge, { resource: API }));
  two.append("resource", `${ORIGIN}/v1/mcp`);
  assert.equal((await redirectOf(two.toString())).searchParams.get("error"), "invalid_target", "one resource per request");
  // The API's own address names the same resource.
  const viaApiHost = (await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(requestQuery(client.client_id, challenge, { resource: "https://api.example.test/v1" }))}`, { cookie: ownerCookie })).json()) as { resource: string };
  assert.equal(viaApiHost.resource, "api");

  // A viewer cannot be made to grant a write scope, even by a hand-made POST.
  const onlyWrites = requestQuery(client.client_id, challenge, { scope: "flows:run storage:write" });
  const refused = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: onlyWrites, decision: "approve" }, { cookie: viewerCookie });
  assert.equal(refused.status, 400);
  const more = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", scopes: ["runs:read", "organization:read"] }, { cookie: ownerCookie });
  assert.equal(more.status, 400, "never more than the app asked for");
});

test("end to end: authorize → consent → token → call /v1 → refresh → revoke", async () => {
  const t = await connect({ scope: "project:read runs:read flows:run storage:read", scopes: ["project:read", "runs:read", "flows:run"] });
  assert.match(t.access_token, /^fapp_at_/);
  assert.match(t.refresh_token, /^fapp_rt_/);
  assert.equal(t.scope, "project:read runs:read flows:run", "the token answer says the narrower scope (RFC 6749 §3.3)");

  // Inside its scopes.
  const ws = await listWs(t.access_token);
  assert.equal(ws.status, 200, await ws.clone().text());
  assert.equal((await listRuns(t.access_token)).status, 200);
  const run = await postJson(flowRun.POST, `${API}/projects/desk/flows/weekly/run?test=1`, { test: true }, bearer(t.access_token), { workspace: "desk", flow: "weekly" });
  assert.ok([200, 201, 202].includes(run.status), `${run.status} ${await run.clone().text()}`);

  // Outside them: a scope it was not given, and routes no app opens.
  const storage = await getAs(storageRoute.GET, `${API}/projects/desk/storage`, bearer(t.access_token), { workspace: "desk" });
  assert.equal(storage.status, 403);
  assert.equal((await errorOf(storage)).code, "insufficient_scope");
  assert.match(storage.headers.get("www-authenticate") ?? "", /error="insufficient_scope".*scope="storage:read"/);
  for (const [h, url] of [[keysRoute.GET, `${API}/keys`], [teamRoute.GET, `${API}/organization`], [connections.GET, `${API}/mcp/connections`]] as const) {
    const res = await getAs(h, url, bearer(t.access_token));
    assert.equal(res.status, 403, url);
    // The keys route words its own refusal; the others carry the funnel's code.
    if (!url.endsWith("/keys")) assert.equal((await errorOf(res)).code, "not_open_to_apps", url);
  }
  const mcpCall = await mcp.POST(new NextRequest(`${ORIGIN}/v1/mcp`, { method: "POST", headers: { "content-type": "application/json", ...bearer(t.access_token) }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' }), ctx());
  assert.ok([401, 403].includes(mcpCall.status), "an API token does not open /v1/mcp");

  // Refresh rotates, and may narrow (the access token only).
  const r1 = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id, scope: "runs:read" });
  assert.equal(r1.status, 200, await r1.clone().text());
  const n = (await r1.json()) as { access_token: string; refresh_token: string; scope: string };
  assert.equal(n.scope, "runs:read");
  assert.match(n.refresh_token, /^fapp_rt_/);
  assert.equal((await listRuns(n.access_token)).status, 200);
  assert.equal((await listWs(n.access_token)).status, 403, "narrowed: project:read is not on this token");
  const r2 = await tokenForm({ grant_type: "refresh_token", refresh_token: n.refresh_token, client_id: t.client.client_id });
  const n2 = (await r2.json()) as { access_token: string; refresh_token: string; scope: string };
  assert.equal(n2.scope, "project:read runs:read flows:run", "the refresh token kept the whole grant");
  const widen = await tokenForm({ grant_type: "refresh_token", refresh_token: n2.refresh_token, client_id: t.client.client_id, scope: "storage:read" });
  assert.equal(widen.status, 400, "never wider");
  const wrongResource = await tokenForm({ grant_type: "refresh_token", refresh_token: n2.refresh_token, client_id: t.client.client_id, resource: `${ORIGIN}/v1/mcp` });
  assert.equal(((await wrongResource.json()) as { error: string }).error, "invalid_target");

  // Revoke (RFC 7009): the access token stops at once, and so does the whole connection.
  const rv = await form(revoke.POST, `${ORIGIN}/v1/mcp/oauth/revoke`, { token: n2.access_token, client_id: t.client.client_id });
  assert.equal(rv.status, 200);
  const after = await listRuns(n2.access_token);
  assert.equal(after.status, 401);
  assert.match(after.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
  const refreshAfter = await tokenForm({ grant_type: "refresh_token", refresh_token: n2.refresh_token, client_id: t.client.client_id });
  assert.equal(refreshAfter.status, 400);
});

test("a refresh token used twice ends the connection; so does a code used twice", async () => {
  const t = await connect();
  const r1 = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id });
  const n = (await r1.json()) as { access_token: string };
  assert.equal((await listWs(n.access_token)).status, 200);
  const replay = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id });
  assert.equal(replay.status, 400);
  assert.equal((await listWs(n.access_token)).status, 401, "every token of the connection ends with it");

  const u = await connect();
  assert.equal((await listWs(u.access_token)).status, 200);
  const again = await tokenForm({ grant_type: "authorization_code", code: u.code, redirect_uri: CALLBACK, client_id: u.client.client_id, code_verifier: u.verifier });
  assert.equal(again.status, 400);
  assert.equal((await listWs(u.access_token)).status, 401, "a replayed code revokes what it issued (RFC 6749 §4.1.2)");
});

test("the code is bound to its resource", async () => {
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, challenge), decision: "approve" }, { cookie: ownerCookie });
  const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier, resource: `${ORIGIN}/v1/mcp` });
  assert.equal(((await res.json()) as { error: string }).error, "invalid_target");
});

test("never more than the person: role, projects, and a person demoted or removed later", async () => {
  // A viewer approving read and write scopes gets reading only, as a viewer.
  const v = await connect({ cookie: viewerCookie, scope: "project:read flows:run" });
  assert.equal(v.scope, "project:read");
  const run = await postJson(flowRun.POST, `${API}/projects/desk/flows/weekly/run`, { test: true }, bearer(v.access_token), { workspace: "desk", flow: "weekly" });
  assert.equal(run.status, 403);

  // Some projects only.
  const s = await connect({ scope: "runs:read", workspaces: ["desk"] });
  assert.equal((await listRuns(s.access_token, "desk")).status, 200);
  const other = await listRuns(s.access_token, "other");
  assert.equal(other.status, 403);

  // An editor's app that may run flows, then the editor is made a viewer.
  const e = await connect({ cookie: editorCookie, scope: "runs:read flows:run" });
  assert.equal(e.scope, "runs:read flows:run");
  await setMemberRole("acme", editor.id, "viewer", owner.id);
  const demoted = await postJson(flowRun.POST, `${API}/projects/desk/flows/weekly/run`, { test: true }, bearer(e.access_token), { workspace: "desk", flow: "weekly" });
  assert.equal(demoted.status, 403);
  assert.equal((await listRuns(e.access_token)).status, 200, "reading still stands");
  await setMemberRole("acme", editor.id, "editor", owner.id);
});

test("the routes that are a person's own refuse an app's token, even with a session cookie beside it", async () => {
  const t = await connect({ scope: "organization:read project:read" });
  const both = bearer(t.access_token, { cookie: ownerCookie });
  // Every /v1 request passes the proxy first: it takes the cookie off a request that carries an app's token.
  const proxied = await proxy(new NextRequest(`${API}/auth/sessions`, { headers: both }));
  assert.equal(proxied.headers.get("x-middleware-next"), "1");
  assert.ok(!(proxied.headers.get("x-middleware-override-headers") ?? "").split(",").includes("cookie"), "the cookie is not forwarded");
  assert.equal(proxied.headers.get("x-middleware-request-cookie"), null);
  const withKey = await proxy(new NextRequest(`${API}/auth/sessions`, { headers: { cookie: ownerCookie } }));
  assert.ok((withKey.headers.get("x-middleware-override-headers") ?? "").split(",").includes("cookie"), "control: a cookie alone is forwarded");
  // And the routes that read the session through the shared helpers refuse it outright.
  assert.equal((await getAs(sessionsRoute.DELETE, `${API}/auth/sessions`, both)).status, 401);
  assert.equal((await postJson(mfaSetup.POST, `${API}/auth/mfa/setup`, {}, both)).status, 401);
  assert.ok([401, 403].includes((await getAs(prefs.GET, `${API}/me/preferences`, bearer(t.access_token))).status));
  // And the approval page itself: an app cannot approve an app.
  const client = await newClient();
  const approve = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, pkce().challenge), decision: "approve" }, both);
  assert.equal(approve.status, 401);
});

test("Connected apps: listed with scopes, inspected, revoked at once", async () => {
  const t = await connect({ cookie: editorCookie, scope: "project:read runs:read" });
  const listed = (await (await getAs(connections.GET, `${API}/mcp/connections`, { cookie: editorCookie })).json()) as { connections: { id: string; resource: string; scopes: string[]; client: string; person: string }[]; everyone: boolean };
  assert.equal(listed.everyone, false);
  const mine = listed.connections.find((c) => c.resource === "api" && c.scopes.join(" ") === "project:read runs:read");
  assert.ok(mine, JSON.stringify(listed.connections));
  assert.equal(mine!.client, "Reports Inc");
  assert.ok(listed.connections.every((c) => c.person === "vic@acme.test"), "a member sees their own only");

  const one = await getAs(connection.GET, `${API}/mcp/connections/${mine!.id}`, { cookie: editorCookie }, { id: mine!.id });
  assert.equal(one.status, 200);
  const view = ((await one.json()) as { connection: { scopes: string[]; revokedBy: string | null; resource: string } }).connection;
  assert.deepEqual(view.scopes, ["project:read", "runs:read"]);
  assert.equal(view.resource, "api");
  assert.equal(view.revokedBy, null);
  // Another member's is not there for them; the owner (an admin) sees it.
  assert.equal((await getAs(connection.GET, `${API}/mcp/connections/${mine!.id}`, { cookie: viewerCookie }, { id: mine!.id })).status, 404);
  assert.equal((await getAs(connection.GET, `${API}/mcp/connections/${mine!.id}`, { cookie: ownerCookie }, { id: mine!.id })).status, 200);

  const del = await connection.DELETE(new NextRequest(`${API}/mcp/connections/${mine!.id}`, { method: "DELETE", headers: { cookie: editorCookie, origin: ORIGIN } }), ctx({ id: mine!.id }));
  assert.equal(del.status, 200);
  assert.equal((await listWs(t.access_token)).status, 401, "at once");
});

test("a project deleted or renamed is no longer any app's", async () => {
  const t = await connect({ scope: "project:read runs:read", workspaces: ["desk", "scratch"] });
  assert.equal((await listRuns(t.access_token, "scratch")).status, 200);
  const del = await workspaceRoute.DELETE(new NextRequest(`${API}/projects/scratch`, { method: "DELETE", headers: { cookie: ownerCookie, origin: ORIGIN, "x-foldrun-confirm": "scratch" } }), ctx({ workspace: "scratch" }));
  assert.equal(del.status, 200, await del.clone().text());
  // A new project given the old name is not the app's.
  workspace("acme", "scratch");
  assert.equal((await listRuns(t.access_token, "scratch")).status, 403);
  assert.equal((await listRuns(t.access_token, "desk")).status, 200);
  const listed = (await (await getAs(connections.GET, `${API}/mcp/connections`, { cookie: ownerCookie })).json()) as { connections: { id: string; workspaces: string[] | null }[] };
  assert.ok(listed.connections.some((c) => JSON.stringify(c.workspaces) === '["desk"]'));
});

test("an AI app's /v1/mcp token still opens /v1/mcp only", async () => {
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, challenge, { scope: "mcp:read" }), decision: "approve" }, { cookie: ownerCookie });
  const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
  const res = (await (await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier })).json()) as { access_token: string };
  assert.match(res.access_token, /^fmcp_at_/);
  assert.equal((await listWs(res.access_token)).status, 403);
  // An API token's bytes behind the other prefix are not a token at all.
  assert.equal((await listWs(res.access_token.replace("fmcp_at_", "fapp_at_"))).status, 401);
});

test("two exchanges of one code at once: no connection outlives the replay", async () => {
  for (let round = 0; round < 5; round++) {
    const client = await newClient();
    const { verifier, challenge } = pkce();
    const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, challenge), decision: "approve" }, { cookie: ownerCookie });
    const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
    const body = { grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier };
    const answers = await Promise.all([tokenForm(body), tokenForm(body)]);
    const texts = await Promise.all(answers.map((r) => r.text()));
    const issued = answers.flatMap((r, i) => (r.status === 200 ? [(JSON.parse(texts[i]) as { access_token: string }).access_token] : []));
    assert.ok(answers.some((r) => r.status === 400), "one of them is refused: " + texts.join(" | "));
    for (const t of issued) assert.equal((await listWs(t)).status, 401, `round ${round}: the token the winner got is revoked — ${texts.map((x) => x.slice(0, 120)).join(" | ")}`);
  }
});

test("a code approved for a project that is deleted before the exchange is no longer good", async () => {
  workspace("acme", "brief");
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, challenge), decision: "approve", workspaces: ["brief"] }, { cookie: ownerCookie });
  const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
  const del = await workspaceRoute.DELETE(new NextRequest(`${API}/projects/brief`, { method: "DELETE", headers: { cookie: ownerCookie, origin: ORIGIN, "x-foldrun-confirm": "brief" } }), ctx({ workspace: "brief" }));
  assert.equal(del.status, 200, await del.clone().text());
  workspace("acme", "brief"); // a new project, the old name
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier });
  assert.equal(res.status, 400);
});

test("the app acts as the person as they are now: a changed address is not carried", async () => {
  const kim = await createUser("kim@acme.test", PW, "acme", { joining: true, role: "editor" });
  const t = await connect({ cookie: await cookieFor(kim.id), scope: "organization:read" });
  await changeEmail(kim.id, "kim.new@acme.test");
  const got = await resolveTenant(new NextRequest(`${API}/me/inbox`, { headers: bearer(t.access_token) }));
  assert.ok(got.tenant !== null, JSON.stringify(got));
  assert.equal(got.tenant !== null && got.actor.name, "kim.new@acme.test");
});

test("a token a refresh narrowed to reading acts as a viewer", async () => {
  const t = await connect({ cookie: editorCookie, scope: "project:read storage:write" });
  const r = await tokenForm({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client.client_id, scope: "project:read" });
  const narrowed = ((await r.json()) as { access_token: string }).access_token;
  const got = await resolveTenant(new NextRequest(`${API}/projects/desk/check`, { headers: bearer(narrowed) }));
  assert.equal(got.tenant !== null && got.actor.role, "viewer");
  const whole = await resolveTenant(new NextRequest(`${API}/projects/desk/check`, { headers: bearer(t.access_token) }));
  assert.equal(whole.tenant !== null && whole.actor.role, "editor");
});

test("a project replaced while the consent page was open is refused; another project's rename is not", async () => {
  workspace("acme", "memo");
  workspace("acme", "notes");
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const request = requestQuery(client.client_id, challenge);
  const page = (await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(request)}`, { cookie: ownerCookie })).json()) as { person: { role: string }; workspaces: string[]; allWorkspaces: boolean; projectStamps: Record<string, number> };
  const shown = { role: page.person.role, workspaces: page.workspaces, allWorkspaces: page.allWorkspaces, projectStamps: page.projectStamps };
  // memo is deleted and made again under the same name while the page is open.
  await workspaceRoute.DELETE(new NextRequest(`${API}/projects/memo`, { method: "DELETE", headers: { cookie: ownerCookie, origin: ORIGIN, "x-foldrun-confirm": "memo" } }), ctx({ workspace: "memo" }));
  workspace("acme", "memo");
  const stale = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", workspaces: ["memo"], shown: { ...shown, workspaces: [...page.workspaces] } }, { cookie: ownerCookie });
  assert.equal(stale.status, 412);
  // Only notes was chosen: memo's change does not void it.
  const fresh = (await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(request)}`, { cookie: ownerCookie })).json()) as { projectStamps: Record<string, number> };
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", workspaces: ["notes"], shown: { ...shown, projectStamps: fresh.projectStamps } }, { cookie: ownerCookie });
  assert.equal(ok.status, 200, await ok.clone().text());
  const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier });
  assert.equal(res.status, 200, await res.clone().text());
});

test("project stamps: own names only (constructor is a project name), and a page without them is reloaded", async () => {
  assert.deepEqual(await oauth.projectStamps("acme", ["constructor", "desk"]), { constructor: 0, desk: 0 });
  await oauth.forgetWorkspaceInGrants("acme", "constructor");
  assert.equal((await oauth.projectStamps("acme", ["constructor"])).constructor, 1);
  const client = await newClient();
  const request = requestQuery(client.client_id, pkce().challenge);
  const page = (await (await getAs(authorize.GET, `${ORIGIN}/v1/mcp/oauth/authorize?request=${encodeURIComponent(request)}`, { cookie: ownerCookie })).json()) as { person: { role: string }; workspaces: string[]; allWorkspaces: boolean };
  const old = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request, decision: "approve", workspaces: ["desk"], shown: { role: page.person.role, workspaces: page.workspaces, allWorkspaces: page.allWorkspaces } }, { cookie: ownerCookie });
  assert.equal(old.status, 412);
});

test("a code issued before stamps existed, for a project named constructor, still exchanges", async () => {
  workspace("acme", "constructor");
  const client = await newClient();
  const { verifier, challenge } = pkce();
  const ok = await postJson(authorize.POST, `${ORIGIN}/v1/mcp/oauth/authorize`, { request: requestQuery(client.client_id, challenge), decision: "approve", workspaces: ["constructor"] }, { cookie: ownerCookie });
  const code = new URL(((await ok.json()) as { redirect: string }).redirect).searchParams.get("code")!;
  // Take the stamps off, as a code written before this change has none.
  await oauth._dropCodeStampsForTests(code);
  const res = await tokenForm({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier });
  assert.equal(res.status, 200, await res.clone().text());
});

test("the run socket (FOL-687): an app's token with runs:read opens it (426, upgrade), without it or outside its projects it does not", async () => {
  const open = (t: string, ws = "desk") => getAs(socketRoute.GET, `${API}/projects/${ws}/socket`, bearer(t), { workspace: ws });
  const t = await connect({ scope: "runs:read flows:run", workspaces: ["desk"] });
  const ok = await open(t.access_token);
  assert.equal(ok.status, 426, await ok.clone().text());
  assert.equal(ok.headers.get("upgrade"), "websocket");
  const other = await open(t.access_token, "other");
  assert.equal(other.status, 403);
  assert.equal((await errorOf(other)).code, "out_of_scope");
  const noRuns = await connect({ scope: "project:read" });
  const refused = await open(noRuns.access_token);
  assert.equal(refused.status, 403);
  assert.equal((await errorOf(refused)).code, "insufficient_scope");
  assert.match(refused.headers.get("www-authenticate") ?? "", /scope="runs:read"/);
});
