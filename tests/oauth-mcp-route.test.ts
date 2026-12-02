// POST /v1/oauth/clients { mcp } and GET /v1/oauth/client-metadata (FOL-677):
// an MCP server that signs in with OAuth becomes a saved app from its URL —
// registered with this install's callback — and the metadata document names
// only that callback.
//
//   node --import ./tests/register.mjs --test tests/oauth-mcp-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-mcp-route-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_EGRESS_ALLOW_PRIVATE = "1";
process.env.FOLDRUN_OAUTH_CALLBACK_URL = "https://dash.example.com/v1/oauth/callback";
const { NextRequest } = await import("next/server");
const clients = await import("../app/v1/oauth/clients/route.ts");
const metadata = await import("../app/v1/oauth/client-metadata/route.ts");
const { createApiKey } = await import("../server/auth.ts");
const { getOAuthClient } = await import("../../foldrun-platform/src/oauth-clients.ts");

fs.mkdirSync(path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk/flows"), { recursive: true });
const { key } = await createApiKey("acme", "full", "f@acme.test", undefined, "admin", null);
const { key: scoped } = await createApiKey("acme", "desk-only", "d@acme.test", undefined, "admin", ["desk"]);

let registered: Record<string, unknown> | null = null;
let base = "";
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    const url = new URL(req.url!, base);
    if (req.method === "POST" && url.pathname === "/mcp") {
      res.statusCode = 401;
      res.setHeader("www-authenticate", `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
      res.end("{}");
      return;
    }
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") { res.end(JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["read"] })); return; }
    if (url.pathname === "/.well-known/oauth-authorization-server") { res.end(JSON.stringify({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true })); return; }
    if (req.method === "POST" && url.pathname === "/register") { registered = JSON.parse(body); res.statusCode = 201; res.end(JSON.stringify({ client_id: "dyn-7" })); return; }
    res.statusCode = 404; res.end("{}");
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => server.close());

const post = (k: string, body: object) => new NextRequest("http://x/v1/oauth/clients", { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, body: JSON.stringify(body) });

test("POST { mcp }: discovered, registered with this install's callback, saved with the resource", async () => {
  const res = await clients.POST(post(key, { mcp: `${base}/mcp`, name: "tracker" }));
  assert.equal(res.status, 200, await res.clone().text());
  const j = (await res.json()) as Record<string, unknown>;
  assert.equal(j.name, "tracker");
  assert.equal(j.resource, `${base}/mcp`);
  assert.equal(j.registration, "dynamic");
  assert.equal(j.scopes, "read");
  assert.deepEqual(registered!.redirect_uris, ["https://dash.example.com/v1/oauth/callback"]);
  const app = (await getOAuthClient("acme", "tracker"))!;
  assert.equal(app.client_id, "dyn-7");
  assert.equal(app.resource, `${base}/mcp`);
});

test("POST { mcp }: bad input is a 400, what the server said a 422, a project-scoped key is refused", async () => {
  assert.equal((await clients.POST(post(key, { mcp: "http://mcp.example.com/mcp" }))).status, 400);
  assert.equal((await clients.POST(post(key, { mcp: 42 }))).status, 400);
  assert.equal((await clients.POST(post(key, { mcp: `${base}/mcp`, config: {} }))).status, 400);
  assert.equal((await clients.POST(post(key, { mcp: `${base}/mcp`, client_id: 7 }))).status, 400);
  assert.equal((await clients.POST(post(key, { mcp: `${base}/mcp`, client_id: "mine", client_secret: "typed" }))).status, 400, "a typed secret never goes with mcp");
  const gone = await clients.POST(post(key, { mcp: `${base}/nothing-here` }));
  assert.equal(gone.status, 422);
  assert.match(((await gone.json()) as { error: string }).error, /no OAuth sign-in found/);
  assert.equal((await clients.POST(post(scoped, { mcp: `${base}/mcp` }))).status, 403, "saving an app is the account's");
});

test("GET /v1/oauth/client-metadata: open, its own URL as client_id, this install's callback only", async () => {
  const res = await metadata.GET(new NextRequest("https://dash.example.com/v1/oauth/client-metadata"));
  assert.equal(res.status, 200);
  const doc = (await res.json()) as Record<string, unknown>;
  assert.match(String(doc.client_id), /\/v1\/oauth\/client-metadata$/);
  assert.deepEqual(doc.redirect_uris, ["https://dash.example.com/v1/oauth/callback"]);
  assert.equal(doc.token_endpoint_auth_method, "none");
});
