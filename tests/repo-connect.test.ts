// Repo connect (FOL-767), against stand-ins for GitHub and GitLab: missing
// settings hide it (409); each brand's host uses its own App; the callback
// needs our sealed state and the person's own GitHub token must see the
// installation; only the person who started finishes it; one installation
// one team; the webhook checks its signature and takes a delivery once; an
// uninstall unbinds and unlinks; GitLab's refresh token is spent once under
// two callers; a project links a repository the connection reaches.
//
//   node --import ./tests/register.mjs --test tests/repo-connect.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-repo-connect-"));
process.env.FOLDRUN_SECRET_KEY = "repo-connect-test-key";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION ??= "container";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.foldrun.test";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.test";
process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.test";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.test";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
const ENV = ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_APP_SLUG", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET", "GITLAB_CLIENT_ID", "GITLAB_CLIENT_SECRET", "GITLAB_URL"];
for (const k of ENV) for (const pre of ["FOLDRUN_", "FOLDRUN_CLOUDAGENT_"]) delete process.env[pre + k];

const { NextRequest } = await import("next/server");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { workspaceDir } = await import("@/lib/store");
const rc = await import("@/platform/repo-connections");
const links = await import("@/platform/repo-links");
const { recentAudit } = await import("../server/audit.ts");
const connections = await import("../app/v1/repos/connections/route.ts");
const confirm = await import("../app/v1/repos/connections/confirm/route.ts");
const one = await import("../app/v1/repos/connections/[id]/route.ts");
const reposRoute = await import("../app/v1/repos/connections/[id]/repos/route.ts");
const callback = await import("../app/v1/repos/callback/[provider]/route.ts");
const webhook = await import("../app/v1/repos/webhooks/github/route.ts");
const repoLink = await import("../app/v1/projects/[workspace]/repo/route.ts");

// ---------- the brands' Apps ----------

const keys = { foldrun: crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }), cloudagent: crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }) };
const HOOK = { foldrun: "foldrun-webhook-secret-0123456789", cloudagent: "cloudagent-webhook-secret-0123456789" };
function configure(brand: "foldrun" | "cloudagent", on: boolean) {
  const pre = brand === "cloudagent" ? "FOLDRUN_CLOUDAGENT_" : "FOLDRUN_";
  const v: Record<string, string> = {
    GITHUB_CLIENT_ID: `${brand}-gh-id`,
    GITHUB_CLIENT_SECRET: `${brand}-gh-secret`,
    GITHUB_APP_SLUG: `${brand}-app`,
    GITHUB_APP_ID: brand === "foldrun" ? "1001" : "2002",
    GITHUB_APP_PRIVATE_KEY: keys[brand].privateKey.export({ type: "pkcs8", format: "pem" }).toString().replace(/\n/g, "\\n"),
    GITHUB_WEBHOOK_SECRET: HOOK[brand],
    GITLAB_CLIENT_ID: `${brand}-gl-id`,
    GITLAB_CLIENT_SECRET: `${brand}-gl-secret`,
    GITLAB_URL: "https://gitlab.test",
  };
  for (const [k, val] of Object.entries(v)) if (on) process.env[pre + k] = val;
  else delete process.env[pre + k];
}

// ---------- stand-ins for GitHub and GitLab ----------

/** user token → the installations it can see */
const USER_TOKENS: Record<string, { id: number; account: { login: string; type: string } }[]> = {
  "gho_me": [{ id: 42, account: { login: "acme", type: "Organization" } }, { id: 43, account: { login: "me-personal", type: "User" } }],
  "gho_only43": [{ id: 43, account: { login: "me-personal", type: "User" } }],
  "gho_b": [{ id: 42, account: { login: "acme", type: "Organization" } }],
  "gho_reader": [{ id: 42, account: { login: "acme", type: "Organization" } }],
};
const CODES: Record<string, string> = { "code-me": "gho_me", "code-only43": "gho_only43", "code-b": "gho_b", "code-reader": "gho_reader" };
/** user token → its login, and the organisations it is an active admin of */
const WHO: Record<string, { login: string; admin: string[] }> = {
  gho_me: { login: "me-personal", admin: ["acme"] },
  gho_only43: { login: "me-personal", admin: [] },
  gho_b: { login: "b-person", admin: ["acme"] },
  gho_reader: { login: "reader", admin: [] },
};
const revoked: string[] = [];
let glRefreshes = 0;
const calls: { url: string; method: string; auth: string | null; body: string }[] = [];

/** The App JWT must verify under that brand's public key, and name its App ID. */
function appOf(auth: string | null): "foldrun" | "cloudagent" | null {
  const jwt = auth?.replace(/^Bearer /, "") ?? "";
  const [h, b, s] = jwt.split(".");
  if (!h || !b || !s) return null;
  for (const brand of ["foldrun", "cloudagent"] as const) {
    if (crypto.verify("RSA-SHA256", Buffer.from(`${h}.${b}`), keys[brand].publicKey, Buffer.from(s, "base64url"))) {
      const p = JSON.parse(Buffer.from(b, "base64url").toString());
      if (p.iss === (brand === "foldrun" ? "1001" : "2002") && p.exp > Date.now() / 1000) return brand;
    }
  }
  return null;
}
const appCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : "";
  const auth = new Headers(init?.headers).get("authorization");
  calls.push({ url, method, auth, body });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const form = new URLSearchParams(body);
  const u = new URL(url);
  if (url === "https://github.com/login/oauth/access_token") {
    const t = CODES[form.get("code") ?? ""];
    return t ? json({ access_token: t, token_type: "bearer" }) : json({ error: "bad_verification_code" });
  }
  if (u.origin === "https://api.github.com" && u.pathname === "/user/installations") {
    const t = auth?.replace(/^Bearer /, "") ?? "";
    return USER_TOKENS[t] ? json({ total_count: USER_TOKENS[t].length, installations: USER_TOKENS[t] }) : json({ message: "Bad credentials" }, 401);
  }
  if (u.origin === "https://api.github.com" && u.pathname === "/user") {
    const w = WHO[auth?.replace(/^Bearer /, "") ?? ""];
    return w ? json({ login: w.login, id: 1 }) : json({}, 401);
  }
  const org = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(u.pathname);
  if (u.origin === "https://api.github.com" && org) {
    const w = WHO[auth?.replace(/^Bearer /, "") ?? ""];
    if (!w) return json({}, 401);
    return json({ state: "active", role: w.admin.includes(decodeURIComponent(org[1])) ? "admin" : "member" });
  }
  if (method === "DELETE" && /^\/applications\/[^/]+\/token$/.test(u.pathname)) {
    revoked.push(JSON.parse(body).access_token);
    return new Response(null, { status: 204 });
  }
  const inst = /^\/app\/installations\/(\d+)(\/access_tokens)?$/.exec(u.pathname);
  if (u.origin === "https://api.github.com" && inst) {
    const brand = appOf(auth);
    if (!brand) return json({ message: "A JSON web token could not be decoded" }, 401);
    appCalls.push(`${brand}:${inst[1]}${inst[2] ?? ""}`);
    if (inst[1] !== "42" && inst[1] !== "43") return json({ message: "Not Found" }, 404);
    if (!inst[2]) return json({ id: Number(inst[1]), account: inst[1] === "42" ? { login: "acme", type: "Organization" } : { login: "me-personal", type: "User" }, suspended_at: null });
    const asked = JSON.parse(body) as { repositories?: string[] };
    if (asked.repositories?.some((r) => r !== "site")) return json({ message: "unprocessable" }, 422);
    return json({ token: `ghs_${inst[1]}`, expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
  }
  if (u.origin === "https://api.github.com" && u.pathname === "/installation/repositories") {
    if (!auth?.startsWith("token ghs_")) return json({ message: "Bad credentials" }, 401);
    return json({ total_count: 2, repositories: [{ id: 9, full_name: "acme/site", private: true, default_branch: "main" }, { id: 10, full_name: "acme/docs", private: false, default_branch: "trunk" }] });
  }
  if (u.origin === "https://api.github.com" && u.pathname === "/repos/acme/site") return auth?.startsWith("token ghs_") ? json({ id: 9, full_name: "acme/site", private: true, default_branch: "main" }) : json({}, 401);
  if (u.origin === "https://api.github.com" && u.pathname === "/repos/someone-else/site") return json({ id: 77, full_name: "someone-else/site", private: false, default_branch: "main" });
  if (u.origin === "https://api.github.com" && u.pathname.startsWith("/repos/acme/site/branches/")) return ["/main", "/release", "/feature/x"].some((b) => u.pathname === `/repos/acme/site/branches${b}`) ? json({ name: "x" }) : json({ message: "Branch not found" }, 404);
  if (url === "https://gitlab.test/oauth/token") {
    if (form.get("grant_type") === "authorization_code") return form.get("code") === "gl-good" && form.get("code_verifier") ? json({ access_token: "gl-a1", refresh_token: "gl-r1", expires_in: 30 }) : json({ error: "invalid_grant" }, 400);
    if (form.get("grant_type") === "refresh_token") {
      if (form.get("refresh_token") === "offline") throw Error("offline");
      if (form.get("refresh_token") === "overloaded") return json({ error: "invalid_grant" }, 503);
      glRefreshes++;
      await new Promise((r) => setTimeout(r, 50));
      return form.get("refresh_token") === "gl-r1" ? json({ access_token: "gl-a2", refresh_token: "gl-r2", expires_in: 7200 }) : json({ error: "invalid_grant" }, 400);
    }
  }
  if (url === "https://gitlab.test/api/v4/user") return auth === "Bearer gl-a1" || auth === "Bearer gl-a2" ? json({ id: 77, username: "tanuki" }) : json({}, 401);
  if (u.origin === "https://gitlab.test" && u.pathname === "/api/v4/projects") return auth === "Bearer gl-a2" ? json([{ id: 5, path_with_namespace: "grp/app", visibility: "private", default_branch: "main" }]) : json({ message: "401" }, 401);
  if (url === "https://gitlab.test/oauth/revoke") return new Response(null, { status: 200 });
  return realFetch(input as string, init);
}) as typeof fetch;

// ---------- people ----------

const PW = "a long and unusual passphrase 42!";
const A = "repo-co";
const me = await createUser("me@repo.test", PW, A, { request: "free" });
const admin2 = await createUser("other-admin@repo.test", PW, A, { joining: true, role: "admin" });
const editor = await createUser("editor@repo.test", PW, A, { joining: true, role: "editor" });
const scoped = await createUser("scoped-admin@repo.test", PW, A, { joining: true, role: "admin", workspaces: ["site"] });
const B = "repo-other";
const bAdmin = await createUser("b@repo.test", PW, B, { request: "free" });
const cookieOf = async (u: Awaited<ReturnType<typeof createUser>>) => `${SESSION_COOKIE}=${(await mintSession(u)).value}`;
const C = { me: await cookieOf(me), admin2: await cookieOf(admin2), editor: await cookieOf(editor), b: await cookieOf(bAdmin), scoped: await cookieOf(scoped) };
fs.mkdirSync(workspaceDir(A, "site"), { recursive: true });

const FR = "dash.foldrun.test";
const CA = "dash.cloudagent.test";
const req = (pathAndQuery: string, o: { cookie?: string; method?: string; body?: unknown; host?: string; headers?: Record<string, string>; raw?: string } = {}) => {
  const host = o.host ?? FR;
  return new NextRequest(`https://${host}${pathAndQuery}`, {
    method: o.method ?? "GET",
    headers: { host, origin: `https://${host}`, "content-type": "application/json", ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers ?? {}) },
    ...(o.raw !== undefined ? { body: o.raw } : o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  });
};
const P = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const fragment = (location: string | null) => new URLSearchParams(new URL(location ?? "https://x/").hash.slice(1));

async function startGithub(cookie: string, host = FR, existing = false) {
  const res = await connections.POST(req("/v1/repos/connections", { cookie, method: "POST", host, body: { provider: "github", ...(existing ? { existing: true } : {}) } }));
  assert.equal(res.status, 200, await res.clone().text());
  const url = new URL((await res.json()).url);
  return { url, state: url.searchParams.get("state")! };
}
const githubBack = (state: string, extra: Record<string, string>) => callback.GET(req(`/v1/repos/callback/github?${new URLSearchParams({ state, ...extra })}`, { host: "api.foldrun.test" }), P({ provider: "github" }));

test("not set up: nothing offered, connect 409, the webhook verifies nothing", async () => {
  const list = await connections.GET(req("/v1/repos/connections", { cookie: C.me }));
  assert.deepEqual((await list.json()).offered, { github: false, gitlab: false });
  const res = await connections.POST(req("/v1/repos/connections", { cookie: C.me, method: "POST", body: { provider: "github" } }));
  assert.equal(res.status, 409);
  // Sign-in alone (client id and secret) is not repos: the slug, id, key and webhook secret are needed too.
  process.env.FOLDRUN_GITHUB_CLIENT_ID = "x";
  process.env.FOLDRUN_GITHUB_CLIENT_SECRET = "y";
  assert.equal((await connections.POST(req("/v1/repos/connections", { cookie: C.me, method: "POST", body: { provider: "github" } }))).status, 409);
  const hook = await webhook.POST(req("/v1/repos/webhooks/github", { method: "POST", raw: "{}", headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64), "x-github-event": "push", "x-github-delivery": "d1" } }));
  assert.equal(hook.status, 401);
  configure("foldrun", true);
  configure("cloudagent", true);
});

test("each brand's host uses its own App; viewers and editors cannot connect", async () => {
  const fr = await startGithub(C.me);
  assert.equal(fr.url.origin + fr.url.pathname, "https://github.com/apps/foldrun-app/installations/new");
  const ca = await startGithub(C.me, CA);
  assert.equal(ca.url.pathname, "/apps/cloudagent-app/installations/new");
  const ex = await startGithub(C.me, FR, true);
  assert.equal(ex.url.pathname, "/login/oauth/authorize");
  assert.equal(ex.url.searchParams.get("client_id"), "foldrun-gh-id");
  assert.equal(ex.url.searchParams.get("redirect_uri"), "https://api.foldrun.test/v1/repos/callback/github");
  const gl = await connections.POST(req("/v1/repos/connections", { cookie: C.me, method: "POST", body: { provider: "gitlab" } }));
  const glUrl = new URL((await gl.json()).url);
  assert.equal(glUrl.searchParams.get("scope"), "api");
  assert.equal(glUrl.searchParams.get("client_id"), "foldrun-gl-id");
  assert.equal((await connections.POST(req("/v1/repos/connections", { cookie: C.editor, method: "POST", body: { provider: "github" } }))).status, 403);
  // An admin of some projects only: connections are the whole team's.
  assert.equal((await connections.POST(req("/v1/repos/connections", { cookie: C.scoped, method: "POST", body: { provider: "github" } }))).status, 403);
});

test("the callback: a forged state is refused; the installation must be one the person's own GitHub sees; the user token is given back", async () => {
  const forged = await githubBack("not-a-state", { code: "code-me", installation_id: "42", setup_action: "install" });
  assert.equal(forged.status, 400);
  const { state } = await startGithub(C.me);
  // GitHub named 42, but this person's GitHub sees only 43.
  const hidden = await githubBack(state, { code: "code-only43", installation_id: "42", setup_action: "install" });
  assert.equal(hidden.status, 303);
  assert.equal(fragment(hidden.headers.get("location")).get("error"), "not_visible");
  assert.ok(revoked.includes("gho_only43"), "the user token is given back even when refused");
  // Seeing an organisation's installation (read on one of its repositories) is not owning it.
  const reader = await githubBack(state, { code: "code-reader", installation_id: "42", setup_action: "install" });
  assert.equal(fragment(reader.headers.get("location")).get("error"), "not_admin");
  // Installed without the person authorising: sent to authorise first, the installation GitHub named kept.
  const noCode = await githubBack(state, { installation_id: "42", setup_action: "install" });
  const reauth = new URL(noCode.headers.get("location") ?? "https://x/");
  assert.equal(reauth.origin + reauth.pathname, "https://github.com/login/oauth/authorize");
  const keptOnly42 = await githubBack(reauth.searchParams.get("state")!, { code: "code-only43" });
  assert.equal(fragment(keptOnly42.headers.get("location")).get("error"), "not_visible", "the second trip still asks for 42 alone");
  // An organisation member's request: nothing to bind yet.
  assert.equal(fragment((await githubBack(state, { setup_action: "request" })).headers.get("location")).get("requested"), "1");
  const ok = await githubBack(state, { code: "code-me", installation_id: "42", setup_action: "install" });
  const loc = ok.headers.get("location") ?? "";
  assert.ok(loc.startsWith("https://dash.foldrun.test/dashboard/settings?tab=git#connect="), loc);
  assert.ok(revoked.includes("gho_me"));
  assert.ok(!loc.includes("gho_me"), "no token in the address");
});

test("confirm: only the person who started, in that team and brand; one installation one team", async () => {
  const { state } = await startGithub(C.me);
  const pending = fragment((await githubBack(state, { code: "code-me", installation_id: "42", setup_action: "install" })).headers.get("location")).get("connect")!;
  // Another admin of the same team, another team's admin, the right person on the other brand's host: refused.
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.admin2, method: "POST", body: { pending } }))).status, 403);
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.b, method: "POST", body: { pending } }))).status, 403);
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", host: CA, body: { pending } }))).status, 403);
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending: pending.slice(0, -2) + "xx" } }))).status, 400);
  const res = await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending } }));
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.created, true);
  // The same pending value again (browser history, after a disconnect, say) does nothing.
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending } }))).status, 409);
  assert.equal(body.connection.account, "acme");
  assert.ok(appCalls.includes("foldrun:42"), "asked GitHub as foldrun's App");
  const list = await (await connections.GET(req("/v1/repos/connections", { cookie: C.editor }))).json();
  assert.equal(list.connections.length, 1);
  assert.ok(!JSON.stringify(list).includes("gho_"), "no token listed");
  // Team B's admin, whose GitHub also sees 42, cannot take it.
  const b = await startGithub(C.b);
  const pb = fragment((await githubBack(b.state, { code: "code-b", installation_id: "42", setup_action: "install" })).headers.get("location")).get("connect")!;
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.b, method: "POST", body: { pending: pb } }))).status, 409);
  // Picking among several installations the person sees.
  const ex = await startGithub(C.me, FR, true);
  const pe = fragment((await githubBack(ex.state, { code: "code-me" })).headers.get("location")).get("connect")!;
  const choose = await (await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending: pe } }))).json();
  assert.deepEqual(choose.choose.map((c: { id: string }) => c.id), ["42", "43"]);
  assert.equal((await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending: pe, installationId: "99" } }))).status, 403);
  const picked = await (await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending: pe, installationId: "43" } }))).json();
  assert.equal(picked.connection.account, "me-personal");
  assert.ok((await recentAudit(A)).some((e: { action: string }) => e.action === "repo.connected"));
});

test("a project links a repository the connection reaches, after checking the branch", async () => {
  const conn = (await rc.listRepoConnections(A)).find((c) => c.externalId === "42")!;
  const listed = await reposRoute.GET(req(`/v1/repos/connections/${conn.id}/repos?q=site`, { cookie: C.editor }), P({ id: conn.id }));
  assert.deepEqual((await listed.json()).repos.map((r: { name: string }) => r.name), ["acme/site"]);
  const put = (body: unknown, cookie = C.editor) => repoLink.PUT(req("/v1/projects/site/repo", { cookie, method: "PUT", body }), P({ workspace: "site" }));
  assert.equal((await put({ connectionId: conn.id, repo: "acme/other" })).status, 404, "a repository the installation does not reach");
  assert.equal((await put({ connectionId: conn.id, repo: "someone-else/site" })).status, 404, "a public repository of another account with the same name");
  assert.equal((await put({ connectionId: conn.id, repo: "acme/../site" })).status, 400);
  const slashed = await put({ connectionId: conn.id, repo: "acme/site", branch: "feature/x" });
  assert.equal(slashed.status, 200, await slashed.clone().text());
  assert.ok(calls.some((c) => c.url === "https://api.github.com/repos/acme/site/branches/feature/x"));
  const missing = await put({ connectionId: conn.id, repo: "acme/site", branch: "nope" });
  assert.equal(missing.status, 409);
  assert.match(await missing.text(), /Postgres/);
  assert.equal((await put({ connectionId: conn.id, repo: "acme/site", branch: "../x" })).status, 400);
  assert.equal((await put({ connectionId: "rc_notateamsrow", repo: "acme/site" })).status, 404);
  const made = await put({ connectionId: conn.id, repo: "acme/site" });
  assert.equal(made.status, 200, await made.clone().text());
  assert.equal((await made.json()).link.branch, "main", "the default branch");
  const got = await (await repoLink.GET(req("/v1/projects/site/repo", { cookie: C.editor }), P({ workspace: "site" }))).json();
  assert.equal(got.link.repo, "acme/site");
  // The installation token asked for just that repository.
  const mint = calls.filter((c) => c.url.endsWith("/access_tokens")).map((c) => JSON.parse(c.body)).at(-1);
  assert.deepEqual(mint, { permissions: { metadata: "read", contents: "read" }, repositories: ["site"] });
});

test("the webhook: a bad signature 401, a replay does nothing, an uninstall unbinds and unlinks", async () => {
  const conn = (await rc.listRepoConnections(A)).find((c) => c.externalId === "42")!;
  const send = (payload: unknown, o: { event: string; delivery: string; secret?: string }) => {
    const raw = JSON.stringify(payload);
    const sig = "sha256=" + crypto.createHmac("sha256", o.secret ?? HOOK.foldrun).update(raw).digest("hex");
    return webhook.POST(req("/v1/repos/webhooks/github", { method: "POST", raw, host: "api.foldrun.test", headers: { "x-hub-signature-256": sig, "x-github-event": o.event, "x-github-delivery": o.delivery } }));
  };
  assert.equal((await send({ installation: { id: 42 } }, { event: "push", delivery: "a", secret: "wrong-secret-wrong-secret" })).status, 401);
  assert.equal((await send({ pad: "x".repeat(3 * 1024 * 1024) }, { event: "push", delivery: "big" })).status, 413, "read no further than 2 MB");
  const push = { installation: { id: 42 }, repository: { full_name: "acme/site" }, ref: "refs/heads/main", after: "abc123" };
  assert.deepEqual(await (await send(push, { event: "push", delivery: "d-push-1" })).json(), { ok: true });
  assert.deepEqual(await (await send(push, { event: "push", delivery: "d-push-1" })).json(), { ok: true, duplicate: true });
  // CloudAgent's App delivery verifies with CloudAgent's secret, and names CloudAgent's installations (none bound to 42 there).
  assert.equal((await send({ installation: { id: 42 }, action: "deleted" }, { event: "installation", delivery: "ca-1", secret: HOOK.cloudagent })).status, 200);
  assert.ok(await rc.getRepoConnection(A, conn.id), "another brand's uninstall does not touch foldrun's");
  assert.equal((await send({ installation: { id: 42 }, action: "suspend" }, { event: "installation", delivery: "s-1" })).status, 200);
  assert.ok((await rc.getRepoConnection(A, conn.id))?.suspendedAt);
  assert.equal((await send({ installation: { id: 42 }, action: "unsuspend" }, { event: "installation", delivery: "s-2" })).status, 200);
  // The captured suspend sent again does nothing.
  await send({ installation: { id: 42 }, action: "suspend" }, { event: "installation", delivery: "s-1" });
  assert.equal((await rc.getRepoConnection(A, conn.id))?.suspendedAt, null);
  assert.equal((await send({ installation: { id: 42 }, action: "deleted" }, { event: "installation", delivery: "del-1" })).status, 200);
  assert.equal(await rc.getRepoConnection(A, conn.id), null);
  assert.equal(links.readRepoLink(A, "site"), null, "its project is unlinked");
  assert.ok((await recentAudit(A)).some((e: { action: string }) => e.action === "repo.installation_removed"));
});

test("GitLab: connected, refreshed once under two callers, disconnected with its tokens given back", async () => {
  const start = await connections.POST(req("/v1/repos/connections", { cookie: C.me, method: "POST", body: { provider: "gitlab" } }));
  const state = new URL((await start.json()).url).searchParams.get("state")!;
  const back = await callback.GET(req(`/v1/repos/callback/gitlab?${new URLSearchParams({ state, code: "gl-good" })}`, { host: "api.foldrun.test" }), P({ provider: "gitlab" }));
  const pending = fragment(back.headers.get("location")).get("connect")!;
  assert.ok(pending, back.headers.get("location") ?? "");
  const made = await (await confirm.POST(req("/v1/repos/connections/confirm", { cookie: C.me, method: "POST", body: { pending } }))).json();
  assert.equal(made.connection.account, "tanuki");
  // The pair GitLab gave lasts 30 s: near its end, so the next reads refresh, once.
  const read = () => reposRoute.GET(req(`/v1/repos/connections/${made.connection.id}/repos`, { cookie: C.editor }), P({ id: made.connection.id }));
  const [r1, r2] = await Promise.all([read(), read()]);
  assert.equal(r1.status, 200, await r1.clone().text());
  assert.equal(r2.status, 200);
  assert.equal(glRefreshes, 1, "the refresh token is spent once");
  assert.deepEqual((await r1.json()).repos.map((r: { name: string }) => r.name), ["grp/app"]);
  // An editor cannot disconnect; an admin can, and the tokens go back to GitLab.
  assert.equal((await one.DELETE(req(`/v1/repos/connections/${made.connection.id}`, { cookie: C.editor, method: "DELETE" }), P({ id: made.connection.id }))).status, 403);
  const gone = await one.DELETE(req(`/v1/repos/connections/${made.connection.id}`, { cookie: C.admin2, method: "DELETE" }), P({ id: made.connection.id }));
  assert.equal(gone.status, 200);
  const revokes = calls.filter((c) => c.url === "https://gitlab.test/oauth/revoke").map((c) => new URLSearchParams(c.body).get("token"));
  assert.deepEqual(revokes.sort(), ["gl-a2", "gl-r2"]);
  assert.equal(await rc.getRepoConnection(A, made.connection.id), null);
});

test("GitLab refresh distinguishes a rejected grant from provider unavailability", async () => {
  configure("foldrun", true);
  const { gitlabApp, gitlabRefresh } = await import("../server/repo-connect.ts");
  const refresh = (token: string) => gitlabRefresh(gitlabApp("foldrun")!, token, "https://example.test/cb");
  await assert.rejects(refresh("overloaded"), { status: 502 });
  await assert.rejects(refresh("offline"), (err: Error & { code?: string }) => err.code !== "invalid_grant");
  await assert.rejects(refresh("rejected"), { status: 409, code: "invalid_grant" });
});
