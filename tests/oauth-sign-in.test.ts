// Signing an app in with OAuth (owner, 16 Dec 2026: "only the api or the oauth which will return the api";
// "do it exactly anthropic format"): the CLI's authorization code with PKCE and Claude Desktop's device grant,
// both ending in an ordinary API key on the API keys page, through the routes as an app calls them. The file
// store; the database path stores the same rows (cli_logins).
//
//   node --import ./tests/register.mjs --test tests/oauth-sign-in.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-oauth-signin-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_TRUST_PROXY;
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.example.test";

const { NextRequest } = await import("next/server");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { listApiKeys, apiKeyFor } = await import("../server/auth.ts");
const { CLI_CLIENT_ID, allowedRedirect, verifierMatches, openAuthorize, sealAuthorize, gatewayAuthorizationServer, oauthParams } = await import("../server/oauth-sign-in.ts");
const authorize = await import("../app/v1/signin/authorize/route.ts");
const device = await import("../app/v1/signin/device/route.ts");
const verify = await import("../app/v1/signin/verify/route.ts");
const token = await import("../app/v1/signin/token/route.ts");
const revoke = await import("../app/v1/signin/revoke/route.ts");
const approve = await import("../app/v1/cli/authorize/route.ts");
const poll = await import("../app/v1/cli/login/[id]/route.ts");
const discovery = await import("../app/.well-known/oauth-authorization-server/route.ts");

const user = await createUser("ana@signin.test", "a long enough password 1", "signin", { request: "free" });
const cookie = `${SESSION_COOKIE}=${(await mintSession(user)).value}`;

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), state: crypto.randomBytes(16).toString("base64url") };
};
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
// As a server receives it: the Host the app connected to.
const post = (url: string, body: string, type = "application/x-www-form-urlencoded") => new NextRequest(url, { method: "POST", headers: { "content-type": type, host: new URL(url).host }, body });
const decide = (o: Record<string, unknown>) =>
  approve.POST(new NextRequest("https://dash.example.test/v1/cli/authorize", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(o) }));

/** Start the CLI's sign-in as Claude Code's login does; the dashboard page it is sent to, and the PKCE pair. */
async function start(redirect = "http://localhost:54545/callback") {
  const p = pkce();
  const u = new URL("https://api.example.test/v1/signin/authorize");
  for (const [k, v] of Object.entries({ code: "true", client_id: CLI_CLIENT_ID, response_type: "code", redirect_uri: redirect, scope: "user:inference user:profile", code_challenge: p.challenge, code_challenge_method: "S256", state: p.state, hostname: "ana-laptop" })) u.searchParams.set(k, v);
  const res = await authorize.GET(new NextRequest(u));
  assert.equal(res.status, 302);
  const page = new URL(res.headers.get("location")!);
  assert.equal(page.origin, "https://dash.example.test");
  assert.equal(page.pathname, "/cli/authorize");
  return { ...p, redirect, code: page.searchParams.get("code")!, request: page.searchParams.get("request")! };
}

test("the CLI: authorize → one Approve → the code at its loopback → the key, once, with its verifier", async () => {
  const s = await start();
  const res = await decide({ code: s.code, decision: "approve", request: s.request });
  assert.equal(res.status, 200);
  const back = new URL(((await res.json()) as { redirect: string }).redirect);
  assert.equal(`${back.origin}${back.pathname}`, "http://localhost:54545/callback");
  assert.equal(back.searchParams.get("state"), s.state);
  const code = back.searchParams.get("code")!;
  // Claude Code's token call: JSON.
  const got = await token.POST(post("https://api.example.test/v1/signin/token", JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: s.redirect, client_id: CLI_CLIENT_ID, code_verifier: s.verifier, state: s.state }), "application/json"));
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("cache-control"), "no-store");
  const body = (await got.json()) as { access_token: string; token_type: string; expires_in: number; organization: { organization: string; email_address: string; role: string } };
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.organization.organization, "signin");
  assert.equal(body.organization.email_address, "ana@signin.test");
  assert.ok(body.expires_in > 89 * 86400 && body.expires_in <= 90 * 86400);
  // An ordinary key, on the API keys page under the machine's name.
  const key = await apiKeyFor(body.access_token);
  assert.equal(key?.tenant, "signin");
  assert.ok((await listApiKeys("signin")).some((k) => k.label === "cli · ana-laptop" && !k.revokedAt));
  // Once: the same code again is nothing.
  const again = await token.POST(post("https://api.example.test/v1/signin/token", form({ grant_type: "authorization_code", code, redirect_uri: s.redirect, client_id: CLI_CLIENT_ID, code_verifier: s.verifier })));
  assert.equal(again.status, 400);
  assert.equal(((await again.json()) as { error: string }).error, "invalid_grant");
});

test("a code with the wrong verifier is spent and its key revoked; the right verifier then gets nothing", async () => {
  const s = await start();
  const back = new URL(((await (await decide({ code: s.code, decision: "approve", request: s.request })).json()) as { redirect: string }).redirect);
  const code = back.searchParams.get("code")!;
  const wrong = await token.POST(post("https://api.example.test/v1/signin/token", form({ grant_type: "authorization_code", code, redirect_uri: s.redirect, client_id: CLI_CLIENT_ID, code_verifier: pkce().verifier })));
  assert.equal(((await wrong.json()) as { error: string }).error, "invalid_grant");
  const right = await token.POST(post("https://api.example.test/v1/signin/token", form({ grant_type: "authorization_code", code, redirect_uri: s.redirect, client_id: CLI_CLIENT_ID, code_verifier: s.verifier })));
  assert.equal(right.status, 400);
  const keys = (await listApiKeys("signin")).filter((k) => k.label === "cli · ana-laptop");
  assert.ok(keys.some((k) => k.revokedAt), "the key the wrong verifier would have had is revoked");
});

test("an authorization code is never collected at the device door, nor without its sealed request", async () => {
  const s = await start();
  const back = new URL(((await (await decide({ code: s.code, decision: "approve", request: s.request })).json()) as { redirect: string }).redirect);
  // The old `foldrun login` poll with the code as its id: nothing handed over.
  const r = await poll.GET(new NextRequest("https://api.example.test/v1/cli/login/x"), { params: Promise.resolve({ id: back.searchParams.get("code")! }) });
  assert.notEqual(((await r.json()) as { status: string }).status, "approved");
  // A request sealed for another sign-in, or altered, is refused at the page's Approve.
  const t = await start();
  const other = await start();
  assert.equal((await decide({ code: t.code, decision: "approve", request: other.request })).status, 410);
  const last = t.request.at(-1);
  assert.equal((await decide({ code: t.code, decision: "approve", request: t.request.slice(0, -1) + (last === "A" ? "B" : "A") })).status, 410);
  // Nor without one: an app's row is approved only with its sealed request.
  assert.equal((await decide({ code: t.code, decision: "approve" })).status, 404);
  assert.equal((await decide({ code: t.code, decision: "approve", request: t.request })).status, 200);
});

test("deny sends the browser back with access_denied and the state", async () => {
  const s = await start();
  const res = await decide({ code: s.code, decision: "deny", request: s.request });
  const back = new URL(((await res.json()) as { redirect: string }).redirect);
  assert.equal(back.searchParams.get("error"), "access_denied");
  assert.equal(back.searchParams.get("state"), s.state);
  assert.equal(back.searchParams.get("code"), null);
});

test("redirects: the person's own computer or the dashboard's paste page, never another site; a bad one is never followed", async () => {
  const dash = "https://dash.example.test";
  assert.ok(allowedRedirect("http://localhost:1234/callback", dash));
  // The string as given, so the token request's same string matches.
  assert.equal(allowedRedirect("http://localhost:80/callback", dash), "http://localhost:80/callback");
  assert.ok(allowedRedirect("http://127.0.0.1:1234/callback", dash));
  assert.ok(allowedRedirect("http://[::1]:1234/callback", dash));
  assert.ok(allowedRedirect("https://dash.example.test/cli/callback", dash));
  for (const bad of ["https://evil.test/callback", "http://localhost.evil.test/callback", "http://localhost:1/other", "https://localhost/callback", "http://localhost:1/callback?x=1", "http://user@localhost:1/callback", "https://dash.example.test/cli/callback/../x", "javascript:alert(1)"]) {
    assert.equal(allowedRedirect(bad, dash), null, bad);
  }
  const res = await authorize.GET(new NextRequest(`https://api.example.test/v1/signin/authorize?client_id=${CLI_CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent("https://evil.test/callback")}&code_challenge=${pkce().challenge}&code_challenge_method=S256&state=s`));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("location"), null);
  // PKCE is required: no challenge goes back to the redirect as invalid_request.
  const noPkce = await authorize.GET(new NextRequest(`https://api.example.test/v1/signin/authorize?client_id=${CLI_CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent("http://localhost:9/callback")}&state=s`));
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.get("location")!).searchParams.get("error"), "invalid_request");
});

test("PKCE is S256 only, and the sealed request is tamper-evident and lives ten minutes", () => {
  const p = pkce();
  assert.ok(verifierMatches(p.verifier, p.challenge));
  assert.ok(!verifierMatches(p.challenge, p.challenge), "plain is not accepted");
  assert.ok(!verifierMatches("short", p.challenge));
  const r = { code: "ABCD-EFGH", id: "x", clientId: CLI_CLIENT_ID, redirectUri: "http://localhost:1/callback", challenge: p.challenge, state: "s", until: Date.now() + 1000 };
  const sealed = sealAuthorize(r, "secret");
  assert.deepEqual(openAuthorize(sealed, "secret"), r);
  assert.equal(openAuthorize(sealed, "other"), null);
  assert.equal(openAuthorize(sealed, "secret", Date.now() + 2000), null);
});

test("Claude Desktop: discovery on the API's own address, device start, the link with the code, Approve, the key for 30 days, sign-out revokes it", async () => {
  const doc = (await (await discovery.GET(new NextRequest("https://api.example.test/.well-known/oauth-authorization-server", { headers: { host: "api.example.test" } }))).json()) as Record<string, string>;
  // Every endpoint on the address Desktop was given (it refuses any other origin).
  assert.equal(doc.issuer, "https://api.example.test");
  for (const k of ["token_endpoint", "device_authorization_endpoint", "revocation_endpoint", "authorization_endpoint"]) assert.equal(new URL(doc[k]).origin, "https://api.example.test", k);
  assert.deepEqual(doc, gatewayAuthorizationServer("https://api.example.test"));
  // The dashboard's own document is MCP's, unchanged.
  const dashDoc = (await (await discovery.GET(new NextRequest("https://dash.example.test/.well-known/oauth-authorization-server", { headers: { host: "dash.example.test" } }))).json()) as Record<string, unknown>;
  assert.equal(dashDoc.issuer, "https://dash.example.test");
  assert.ok(dashDoc.registration_endpoint);

  // Desktop's form POST, no client id.
  const started = (await (await device.POST(post(doc.device_authorization_endpoint, ""))).json()) as Record<string, string | number>;
  assert.match(String(started.user_code), /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(new URL(String(started.verification_uri_complete)).origin, "https://api.example.test");
  // The row's whole life (eleven minutes): an approval in the tenth minute is still collected.
  assert.ok(Number(started.expires_in) > 600 && Number(started.expires_in) <= 660);
  const pending = await token.POST(post(doc.token_endpoint, form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: String(started.device_code) })));
  assert.equal(((await pending.json()) as { error: string }).error, "authorization_pending");

  // The link goes on to the dashboard's page with the code.
  const link = await verify.GET(new NextRequest(String(started.verification_uri_complete)));
  const page = new URL(link.headers.get("location")!);
  assert.equal(page.origin, "https://dash.example.test");
  assert.equal(page.searchParams.get("code"), started.user_code);

  // The page's lookup names Desktop, which is what fills the code in.
  const looked = (await (await approve.GET(new NextRequest(`https://dash.example.test/v1/cli/authorize?code=${started.user_code}`))).json()) as { hostname: string };
  assert.equal(looked.hostname, "Claude-Desktop");
  assert.equal((await decide({ code: started.user_code, decision: "approve" })).status, 200);

  const got = await token.POST(post(doc.token_endpoint, form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: String(started.device_code) })));
  assert.equal(got.status, 200);
  const body = (await got.json()) as { access_token: string; expires_in: number; email: string };
  assert.equal(body.email, "ana@signin.test");
  assert.ok(body.expires_in > 29 * 86400 && body.expires_in <= 30 * 86400, "within Desktop's 30-day clamp");
  assert.ok((await listApiKeys("signin")).some((k) => k.label === "Claude Desktop" && !k.revokedAt));

  // Sign out: the key is revoked; the answer is 200 whatever the token was.
  assert.equal((await revoke.POST(post(doc.revocation_endpoint, form({ token: body.access_token, token_type_hint: "access_token" })))).status, 200);
  assert.equal(await apiKeyFor(body.access_token), null);
  assert.equal((await revoke.POST(post(doc.revocation_endpoint, form({ token: "nothing" })))).status, 200);
});

test("a caller cannot name its machine Claude Desktop", async () => {
  const { beginCliLogin } = await import("../server/cli-login.ts");
  const row = await beginCliLogin("claude-desktop");
  assert.notEqual(row.hostname.toLowerCase(), "claude-desktop");
  assert.equal((await beginCliLogin("", {}, { desktop: true })).hostname, "Claude-Desktop");
});

test("a key made by hand is not revoked by an app's sign-out", async () => {
  const { createApiKey } = await import("../server/auth.ts");
  const { key } = await createApiKey("signin", "made by hand", "ana@signin.test");
  await revoke.POST(post("https://api.example.test/v1/signin/revoke", form({ token: key })));
  assert.ok(await apiKeyFor(key));
});

test("OAuth bodies: form or JSON, a parameter given twice is refused", async () => {
  assert.deepEqual(await oauthParams(post("https://x/t", "a=1&b=2")), { a: "1", b: "2" });
  assert.deepEqual(await oauthParams(post("https://x/t", '{"a":"1","n":2}', "application/json")), { a: "1" });
  assert.equal(await oauthParams(post("https://x/t", "a=1&a=2")), null);
  assert.equal(await oauthParams(post("https://x/t", '{"a":"1","a":"2"}', "application/json")), null);
  assert.equal(await oauthParams(post("https://x/t", '{"a":1,"\\u0061":"2"}', "application/json")), null);
  const a = '":{\\}';
  assert.deepEqual(await oauthParams(post("https://x/t", JSON.stringify({ a, nested: [{ a }] }), "application/json")), { a });
});

test("the token says what the key may do: no inference scope for a key without the model grant", async () => {
  const s = await start();
  const back = new URL(((await (await decide({ code: s.code, decision: "approve", request: s.request })).json()) as { redirect: string }).redirect);
  const got = (await (await token.POST(post("https://api.example.test/v1/signin/token", form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: s.redirect, client_id: CLI_CLIENT_ID, code_verifier: s.verifier })))).json()) as { scope: string; access_token: string };
  const key = (await listApiKeys("signin")).find((k) => k.prefix && got.access_token.startsWith(k.prefix.replace(/…$/, "")) && !k.revokedAt);
  // A file-store install offers no gateway, so this key is a platform key, and the scope says so.
  assert.equal(got.scope, key?.gateway ? "user:inference user:profile" : "user:profile");
});

test("the sign-in routes are open in the OpenAPI document, and a sealed approval address survives a provider sign-in", async () => {
  const { isOpen } = await import("../server/openapi.ts");
  for (const [m, p] of [["GET", "/v1/signin/authorize"], ["POST", "/v1/signin/device"], ["GET", "/v1/signin/verify"], ["POST", "/v1/signin/token"], ["POST", "/v1/signin/revoke"]]) assert.ok(isOpen(p, m), `${m} ${p}`);
  const { safeNext } = await import("../server/provider-pages.ts");
  const s = await start("https://dash.example.test/cli/callback");
  const next = `/cli/authorize?code=${s.code}&request=${s.request}`;
  assert.ok(next.length > 400);
  assert.equal(safeNext(next), next);
});

test("a full install says so back to the app, and the keys page tells Claude Desktop's key from the CLI's", async () => {
  const fs2 = await import("node:fs");
  const page = fs2.readFileSync(new URL("../app/dashboard/settings/keys.tsx", import.meta.url), "utf8");
  assert.match(page, /k\.origin === "cli-login" && k\.label === "Claude Desktop"/);
  assert.match(page, /!desktopKey\(k\) && \(\s*<Tooltip label=\{\$t\("settings\.keys\.mintedByFoldrunLoginOnThat"\)\}/);
  const route = fs2.readFileSync(new URL("../app/v1/signin/authorize/route.ts", import.meta.url), "utf8");
  assert.match(route, /err instanceof SignInsFull\) return back\("temporarily_unavailable"/);
});

test("a key approved for an app that never came back is revoked when its request ends; a denied app request frees its place", async () => {
  const { beginCliLogin } = await import("../server/cli-login.ts");
  const before = new Set((await listApiKeys("signin")).map((k) => k.id));
  const t = await start();
  assert.equal((await decide({ code: t.code, decision: "approve", request: t.request })).status, 200);
  const minted = (await listApiKeys("signin")).filter((k) => !before.has(k.id) && !k.revokedAt);
  assert.equal(minted.length, 1);
  // The request ends uncollected (the terminal closed): age every waiting row, then the next sign-in sweeps it.
  const { dataRoot } = await import("@/lib/paths.ts");
  const file = path.join(dataRoot(), "cli-logins.json");
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const r of rows) r.expiresAt = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(rows));
  await beginCliLogin("other", {});
  const after = await listApiKeys("signin");
  for (const k of minted) assert.ok(after.find((a) => a.id === k.id)?.revokedAt, "the uncollected key is revoked");
  // Deny: the app's row is gone at once (nothing will poll it).
  const d = await start();
  assert.equal((await decide({ code: d.code, decision: "deny", request: d.request })).status, 200);
  assert.ok(!JSON.parse(fs.readFileSync(file, "utf8")).some((r: { code: string }) => r.code === d.code));
});

test("a NUL in a token request is a bad request, and Desktop's verification link says it is Desktop's", async () => {
  const res = await token.POST(post("https://api.example.test/v1/signin/token", form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "ab\u0000cd" })));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_request");
  const v = verify.GET(new NextRequest("https://api.example.test/v1/signin/verify", { headers: { host: "api.example.test" } }));
  assert.equal(new URL(v.headers.get("location")!).searchParams.get("from"), "desktop");
});

for (const trigger of ["start", "late poll"]) {
  test(`a failed revoke on a ${trigger} leaves the expired approval for the next sweep`, async () => {
    const { beginCliLogin, pollCliLogin } = await import("../server/cli-login.ts");
    const { dataRoot } = await import("@/lib/paths.ts");
    const file = path.join(dataRoot(), "cli-logins.json");
    const keys = path.join(dataRoot(), "keys.json");
    const rows = () => JSON.parse(fs.readFileSync(file, "utf8")) as import("../server/cli-login.ts").CliLogin[];
    const t = await start();
    assert.equal((await decide({ code: t.code, decision: "approve", request: t.request })).status, 200);
    const all = rows();
    const row = all.find((r) => r.code === t.code)!;
    const keyId = row.grant!.keyId;
    const key = async () => (await listApiKeys("signin")).find((k) => k.id === keyId)!;
    row.expiresAt = new Date(Date.now() - 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(all));

    // Make the real revoke throw on its first read, then repair the test store (16 Dec 2026).
    const saved = fs.readFileSync(keys);
    fs.writeFileSync(keys, "{");
    try {
      if (trigger === "start") await beginCliLogin("first");
      else assert.deepEqual(await pollCliLogin(row.id, "pkce"), { status: "expired" });
    } finally {
      fs.writeFileSync(keys, saved);
    }
    assert.ok(rows().some((r) => r.id === row.id && r.grant?.keyId === keyId));
    assert.ok(!(await key()).revokedAt);
    await beginCliLogin("retry");
    assert.ok((await key()).revokedAt);
    assert.ok(!rows().some((r) => r.id === row.id));
  });
}

test("two sign-ins started at once while an uncollected one is swept both stay waiting", async () => {
  const { beginCliLogin } = await import("../server/cli-login.ts");
  const t = await start();
  assert.equal((await decide({ code: t.code, decision: "approve", request: t.request })).status, 200);
  const { dataRoot } = await import("@/lib/paths.ts");
  const file = path.join(dataRoot(), "cli-logins.json");
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const r of rows) r.expiresAt = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(rows));
  const [a, b] = await Promise.all([beginCliLogin("one", {}), beginCliLogin("two", {})]);
  const now = JSON.parse(fs.readFileSync(file, "utf8")).map((r: { code: string }) => r.code);
  assert.ok(now.includes(a.code), "the first start is kept");
  assert.ok(now.includes(b.code), "and the second");
});
