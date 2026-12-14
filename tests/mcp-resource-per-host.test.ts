// An AI app that connects to /v1/mcp at the API's own name (api.foldrun.io,
// api.cloudagent.ir, an Iran front) is told that name as the resource: RFC
// 9728 §3.3 has it check that the metadata's `resource` is the URL it
// connected to. Before 15 Dec 2026 every name answered the dashboard's, and
// Claude Desktop stopped sign-in at api.foldrun.io/v1/mcp ("the resource in
// this server's OAuth protected-resource metadata does not cover the URL").
//   node --import ./tests/register.mjs --test tests/mcp-resource-per-host.test.ts
import test from "node:test";
import assert from "node:assert/strict";

process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example, api.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_API_URL = "https://api.cloudagent.example";
process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";
process.env.FOLDRUN_IRAN_API_URL = "https://abc123.cloudfront.net";

const m = await import("@/server/mcp-oauth");
const FR = "https://dash.foldrun.example";
const CA = "https://dash.cloudagent.example";
const h = (o: Record<string, string>) => new Headers(o);

test("discovery names the /v1/mcp the app connected to, at every name of the API", () => {
  const cases: [string, Headers, string][] = [
    [FR, h({ host: "dash.foldrun.example" }), "https://dash.foldrun.example/v1/mcp"],
    [FR, h({ host: "api.foldrun.example" }), "https://api.foldrun.example/v1/mcp"],
    [FR, h({ host: "api.foldrun.example:443" }), "https://api.foldrun.example/v1/mcp"],
    [FR, h({ host: "api.foldrun.example", "x-foldrun-front": "ir" }), "https://abc123.cloudfront.net/v1/mcp"],
    [CA, h({ host: "dash.cloudagent.example" }), "https://dash.cloudagent.example/v1/mcp"],
    [CA, h({ host: "api.cloudagent.example" }), "https://api.cloudagent.example/v1/mcp"],
  ];
  for (const [origin, headers, want] of cases) {
    const doc = m.protectedResourceMetadata(origin, "foldrun", headers);
    assert.equal(doc.resource, want, `${headers.get("host")}`);
    // Sign-in stays at the issuer: the dashboard.
    assert.deepEqual(doc.authorization_servers, [origin]);
    // The 401's pointer is at the same name, so the app reads this document.
    assert.equal(m.resourceMetadataUrl(origin, headers), `${new URL(want).origin}/.well-known/oauth-protected-resource/v1/mcp`);
  }
});

test("the REST API's metadata names the /v1 the app connected to, foldrun's API host included", () => {
  assert.equal(m.apiResourceMetadata(FR, "foldrun", h({ host: "api.foldrun.example" })).resource, "https://api.foldrun.example/v1");
  assert.equal(m.apiResourceMetadata(FR, "foldrun", h({ host: "dash.foldrun.example" })).resource, "https://dash.foldrun.example/v1");
  assert.equal(m.apiResourceMetadata(CA, "cloudagent", "api.cloudagent.example").resource, "https://api.cloudagent.example/v1");
  assert.equal(m.apiResourceMetadataUrl(FR, h({ host: "api.foldrun.example" })), "https://api.foldrun.example/.well-known/oauth-protected-resource/v1");
});

test("a resource named at another name of the same API is accepted, and only at its own issuer", () => {
  assert.equal(m.resourceKind("https://api.foldrun.example/v1/mcp", FR), "mcp");
  assert.equal(m.resourceKind("https://abc123.cloudfront.net/v1/mcp", FR), "mcp");
  assert.equal(m.resourceKind("https://abc123.cloudfront.net/v1", FR), "api");
  assert.equal(m.resourceKind("https://api.cloudagent.example/v1/mcp", CA), "mcp");
  // Never across brands: the fronts forward to foldrun's API, and each
  // brand's issuer signs for its own names only (Codex r6 on the REST API).
  assert.equal(m.resourceKind("https://api.cloudagent.example/v1/mcp", FR), null);
  assert.equal(m.resourceKind("https://abc123.cloudfront.net/v1/mcp", CA), null);
  assert.equal(m.resourceKind("https://elsewhere.example/v1/mcp", FR), null);
  assert.equal(m.resourceMatches("https://api.foldrun.example/v1/mcp", FR), true);
  assert.equal(m.resourceMatches("https://api.foldrun.example/v1/mcp/", FR), true);
  assert.equal(m.resourceMatches("https://api.foldrun.example/v1", FR), false);
  assert.equal(m.resourceMatches("https://elsewhere.example/v1/mcp", FR), false);
});

test("an unknown Host, or a front header with no front set, falls back to the issuer's own name", () => {
  assert.equal(m.protectedResourceMetadata(FR, "foldrun", h({ host: "evil.example" })).resource, "https://dash.foldrun.example/v1/mcp");
  const was = process.env.FOLDRUN_IRAN_API_URL;
  delete process.env.FOLDRUN_IRAN_API_URL;
  try {
    assert.equal(m.protectedResourceMetadata(FR, "foldrun", h({ host: "dash.foldrun.example", "x-foldrun-front": "ir" })).resource, "https://dash.foldrun.example/v1/mcp");
  } finally {
    process.env.FOLDRUN_IRAN_API_URL = was;
  }
});

test("the discovery documents vary by Host and the front header, since their resource does", async () => {
  const { NextRequest } = await import("next/server");
  for (const path of ["oauth-protected-resource/route.ts", "oauth-protected-resource/v1/route.ts", "oauth-protected-resource/v1/mcp/route.ts"]) {
    const route = await import(`@/app/.well-known/${path}`);
    const res = route.GET(new NextRequest("https://api.foldrun.example/.well-known/x", { headers: { host: "api.foldrun.example" } }));
    assert.match(res.headers.get("vary") ?? "", /host/i, path);
    assert.match(res.headers.get("vary") ?? "", /x-foldrun-front/i, path);
  }
});

test("a trusted proxy's forwarded host, and a default port spelled out, still find the alias (Codex)", () => {
  assert.equal(m.protectedResourceMetadata(FR, "foldrun", h({ host: "api.foldrun.example." })).resource, "https://api.foldrun.example/v1/mcp");
  const was = process.env.FOLDRUN_TRUST_PROXY;
  process.env.FOLDRUN_TRUST_PROXY = "1";
  try {
    assert.equal(m.protectedResourceMetadata(FR, "foldrun", h({ host: "10.0.0.5:3000", "x-forwarded-host": "api.foldrun.example" })).resource, "https://api.foldrun.example/v1/mcp");
    // Untrusted, the forwarded header is not believed.
    delete process.env.FOLDRUN_TRUST_PROXY;
    assert.equal(m.protectedResourceMetadata(FR, "foldrun", h({ host: "10.0.0.5:3000", "x-forwarded-host": "api.foldrun.example" })).resource, "https://dash.foldrun.example/v1/mcp");
  } finally {
    if (was === undefined) delete process.env.FOLDRUN_TRUST_PROXY;
    else process.env.FOLDRUN_TRUST_PROXY = was;
  }
  const api = process.env.FOLDRUN_PUBLIC_API_URL;
  process.env.FOLDRUN_PUBLIC_API_URL = "http://api.lan.example";
  try {
    assert.equal(m.protectedResourceMetadata("http://dash.lan.example", "foldrun", h({ host: "api.lan.example:80" })).resource, "http://api.lan.example/v1/mcp");
    assert.equal(m.protectedResourceMetadata("http://dash.lan.example", "foldrun", h({ host: "api.lan.example:8080" })).resource, "http://dash.lan.example/v1/mcp");
  } finally {
    process.env.FOLDRUN_PUBLIC_API_URL = api;
  }
});
