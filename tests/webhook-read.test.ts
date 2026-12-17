// GET /v1/workspaces/<ws>/hooks/<flow>: a webhook's URL can be read without
// rotating it. Before 11 Oct 2026 rotate was the only route that returned it,
// so a script that wanted the URL broke the one already in use.
//
//   node --import ./tests/register.mjs --test tests/webhook-read.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-webhook-read-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_PUBLIC_URL = "https://foldrun.example/";
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { webhookPath, hookGeneration } = await import("@/lib/webhook");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const read = (await import("../app/v1/workspaces/[workspace]/hooks/[flow]/route.ts")) as unknown as { GET: Handler };
const rotate = (await import("../app/v1/workspaces/[workspace]/hooks/[flow]/rotate/route.ts")) as unknown as { POST: Handler };

const TENANT = "acme";
const dir = path.join(DATA, TENANT, "workspaces", "desk");
fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
fs.mkdirSync(path.join(dir, "agents/writer"), { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(dir, "agents/writer/agent.md"), "---\nname: writer\ndescription: Writes.\n---\n\nWrite.\n");
fs.writeFileSync(path.join(dir, "flows/publish.md"), "---\ntrigger: webhook\n---\n\n1. [[writer]] — Write it.\n");
fs.writeFileSync(path.join(dir, "flows/daily.md"), "---\ntrigger: manual\n---\n\n1. [[writer]] — Write it.\n");
fs.writeFileSync(path.join(dir, "flows/mailroom.md"), "---\ntrigger: email\n---\n\n1. [[writer]] — Write it.\n");

const { key: admin } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");
const { key: editor } = await createApiKey(TENANT, "editor", "owner@acme.test", undefined, "editor", ["desk"]);

const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const get = (flow: string, key?: string) =>
  read.GET(
    new NextRequest(`http://localhost/v1/workspaces/desk/hooks/${flow}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }),
    ctx({ workspace: "desk", flow }),
  );

test("reads the webhook URL, absolute when FOLDRUN_PUBLIC_URL is set, and does not rotate it", async () => {
  const before = hookGeneration(TENANT, "desk", "publish");
  const res = await get("publish", admin);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.path, webhookPath(TENANT, "desk", "publish"));
  assert.match(body.path, /^\/v1\/inbound\/webhook_[\w-]+$/);
  assert.equal(body.url, `https://foldrun.example${body.path}`);
  assert.equal(hookGeneration(TENANT, "desk", "publish"), before, "reading must not rotate");
  const again = await (await get("publish", admin)).json();
  assert.equal(again.path, body.path, "the same URL every read");
});

test("a flow that is not trigger: webhook has no URL to read", async () => {
  const res = await get("daily", admin);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /not webhook or email/);
});

test("an unknown flow is a 404", async () => {
  assert.equal((await get("nope", admin)).status, 404);
});

test("the URL is a credential: workspace:manage, as rotate and the settings page", async () => {
  assert.equal((await get("publish")).status, 401);
  assert.equal((await get("publish", editor)).status, 403);
});

test("rotate refuses what GET refuses: an unknown flow is 404, a non-webhook flow 409, and neither gets a generation (30 Oct 2026)", async () => {
  const post = (flow: string) =>
    rotate.POST(new NextRequest(`http://localhost/v1/workspaces/desk/hooks/${flow}/rotate`, { method: "POST", headers: { authorization: `Bearer ${admin}` } }), ctx({ workspace: "desk", flow }));
  assert.equal((await post("nope")).status, 404);
  assert.equal(hookGeneration(TENANT, "desk", "nope"), 0);
  const manual = await post("daily");
  assert.equal(manual.status, 409);
  assert.match((await manual.json()).error, /not webhook or email/);
  assert.equal(hookGeneration(TENANT, "desk", "daily"), 0);
  const before = hookGeneration(TENANT, "desk", "publish");
  assert.equal((await post("publish")).status, 200);
  assert.equal(hookGeneration(TENANT, "desk", "publish"), before + 1);
});

// In/Out S1 (FOL-786): an email flow's inbox is guarded by the same derived
// token, and before this nothing could rotate it. GET and rotate answer its
// inbox path; a rotation ends the old token at the inbox too.
test("an email flow reads and rotates its inbox address through the same routes", async () => {
  const res = await get("mailroom", admin);
  assert.equal(res.status, 200);
  const old = (await res.json()).path;
  assert.match(old, /^\/v1\/inbound\/email_[\w-]+$/);
  const before = hookGeneration(TENANT, "desk", "mailroom");
  const r = await rotate.POST(new NextRequest("http://localhost/v1/workspaces/desk/hooks/mailroom/rotate", { method: "POST", headers: { authorization: `Bearer ${admin}` } }), ctx({ workspace: "desk", flow: "mailroom" }));
  assert.equal(r.status, 200);
  const fresh = (await r.json()).path;
  assert.match(fresh, /^\/v1\/inbound\/email_[\w-]+$/);
  assert.notEqual(fresh, old, "a new token");
  assert.equal(hookGeneration(TENANT, "desk", "mailroom"), before + 1);
  // The inbox checks webhookToken, which now gives the new token only.
  // At the inbox itself: the old token is refused, the fresh one passes the
  // door and reaches the body check (an empty body, so nothing starts).
  const inbox = (await import("../app/v1/inbound/[id]/route.ts")) as unknown as { POST: Handler };
  const post = (path: string) =>
    inbox.POST(new NextRequest(`http://localhost${path}`, { method: "POST", body: "" }), ctx({ id: path.split("/").pop()! }));
  assert.equal((await post(old)).status, 401);
  assert.equal((await post(fresh)).status, 400);
});

// On a CloudAgent host the absolute URL is CloudAgent's API address, as Flow
// endpoints shows it: never a foldrun host carrying the token (In/Out S1).
test("on a CloudAgent host the read URL is CloudAgent's, path and token kept", async () => {
  const saved = { hosts: process.env.FOLDRUN_CLOUDAGENT_HOSTS, ca: process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL };
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "dash.cloudagent.example,api.cloudagent.example";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://dash.cloudagent.example";
  try {
    const res = await read.GET(
      new NextRequest("http://localhost/v1/workspaces/desk/hooks/publish", { headers: { authorization: `Bearer ${admin}`, host: "api.cloudagent.example" } }),
      ctx({ workspace: "desk", flow: "publish" }),
    );
    const body = await res.json();
    // CloudAgent's API address: its dashboard's where no separate API host is set.
    assert.equal(body.url, `https://dash.cloudagent.example${body.path}`);
    // CloudAgent's address unset: a partial setup moves nothing (owner LOCK 4 Dec 2026), foldrun's as before.
    delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    const bare = await (await read.GET(
      new NextRequest("http://localhost/v1/workspaces/desk/hooks/publish", { headers: { authorization: `Bearer ${admin}`, host: "api.cloudagent.example" } }),
      ctx({ workspace: "desk", flow: "publish" }),
    )).json();
    assert.equal(bare.url, `https://foldrun.example${bare.path}`);
    assert.match(bare.path, /^\/v1\/inbound\/webhook_[\w-]+$/);
  } finally {
    for (const [k, v] of [["FOLDRUN_CLOUDAGENT_HOSTS", saved.hosts], ["FOLDRUN_CLOUDAGENT_PUBLIC_URL", saved.ca]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// The hook URL names the API's address where it has its own, as Flow endpoints
// and ways-in do: one destination per webhook, whichever surface shows it.
test("the read URL is on the API's address when the install has one", async () => {
  const saved = process.env.FOLDRUN_PUBLIC_API_URL;
  process.env.FOLDRUN_PUBLIC_API_URL = "https://api.foldrun.example";
  try {
    const body = await (await get("publish", admin)).json();
    assert.equal(body.url, `https://api.foldrun.example${body.path}`);
  } finally {
    if (saved === undefined) delete process.env.FOLDRUN_PUBLIC_API_URL;
    else process.env.FOLDRUN_PUBLIC_API_URL = saved;
  }
});

test("header-only addresses require the current flow token or an authorized project key", async () => {
  const { webhookHeaderPath, webhookToken, rotateWebhook } = await import("@/lib/webhook");
  const inbound = await import("../app/v1/inbound/[id]/route.ts");
  const flow = "mailroom";
  const details = await (await get(flow, admin)).json();
  const path = details.headerPath;
  assert.equal(path, webhookHeaderPath(TENANT, "desk", flow, "email"));
  const post = (address: string, headers: Record<string, string> = {}) => {
    const req = new NextRequest(new URL(address, "http://localhost"), { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: '{"from":"sender@example.test","text":"hello"}' });
    return inbound.POST(req, { params: Promise.resolve({ id: req.nextUrl.pathname.split("/").pop()! }) });
  };
  assert.equal((await post(path)).status, 401);
  const token = webhookToken(TENANT, "desk", flow);
  assert.equal(details.token, token);
  assert.equal((await post(path, { "x-foldrun-token": details.token })).status, 200);
  const other = await createApiKey(TENANT, "side", "o@example.test", undefined, "editor", ["side"]);
  assert.equal((await post(path, { authorization: "Bearer " + other.key })).status, 403);
  assert.equal((await post(path, { authorization: "Bearer " + editor })).status, 200);
  const secret = webhookPath(TENANT, "desk", flow, "email");
  const rotated = rotateWebhook(TENANT, "desk", flow, "email");
  assert.equal((await post(path, { authorization: "Bearer " + editor })).status, 401);
  assert.equal((await post(secret, { "x-foldrun-token": webhookToken(TENANT, "desk", flow) })).status, 401);
  assert.equal((await post(rotated)).status, 200);
  assert.equal((await post(rotated.replace("email_", "webhook_"))).status, 401);
});
