// Gateway keys (10 Nov 2026): a key for a coding agent's ANTHROPIC_BASE_URL.
// Minted by an account admin with a limit of its own; it opens the gateway
// door and no /v1 route.
//
//   node --import ./tests/register.mjs --test tests/gateway-keys.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-gateway-keys-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey, listApiKeys, resolveTenant } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (req: Req) => Promise<Response> };

const admin = (await createApiKey("acme", "admin", undefined, undefined, "admin")).key;
const editor = (await createApiKey("acme", "ed", undefined, undefined, "editor")).key;
const json = (key: string) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" });
async function mint(by: string, body: Record<string, unknown>, version?: string) {
  const res = await keysRoute.POST(new NextRequest("https://app.example.test/v1/keys", { method: "POST", headers: { ...json(by), ...(version ? { "Foldrun-Version": version } : {}) }, body: JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

test("current and older pins refuse gateway key creation and name modelAccess", async () => {
  const g = { purpose: "gateway", capUsd: 20 };
  const before = (await listApiKeys("acme")).length;
  assert.equal((await mint(editor, g)).status, 403, "minting needs keys:manage");
  for (const version of [undefined, "2026-10-01", "2026-12-24", "2026-12-25"]) {
    const result = await mint(admin, g, version);
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "gateway_key_retired");
    assert.match(result.body.error, /Move any top-level "capUsd", "dailyUsd", and "walletUsd" into "modelAccess"/);
    assert.match(result.body.error, /"modelAccess": \{\} only for a key without per-key spending limits/);
    assert.equal(result.body.key, undefined);
  }
  assert.equal((await listApiKeys("acme")).length, before);
});

test("a gateway key opens no /v1 route: the funnel refuses it, whatever it asks for", async () => {
  // Written as the database row the mint makes (this suite runs without one).
  const { key, record } = await createApiKey("acme", "claude code", undefined, undefined, "viewer");
  const file = path.join(DATA, "keys.json");
  const rows = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>[];
  const row = rows.find((r) => r.id === record.id)!;
  row.purpose = "gateway";
  row.gateway = { capUsd: 20, dailyUsd: null };
  fs.writeFileSync(file, JSON.stringify(rows));
  const res = await resolveTenant(new NextRequest("https://app.example.test/v1/projects", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal(res.tenant, null);
  assert.ok(!res.tenant && res.status === 403 && /gateway key/.test(res.message));
  const rotate = await import("../app/v1/keys/[id]/rotate/route.ts");
  const answer = await rotate.POST(new NextRequest(`https://app.example.test/v1/keys/${record.id}/rotate`, { method: "POST", headers: json(admin), body: "{}" }), { params: Promise.resolve({ id: record.id }) });
  assert.equal(answer.status, 400);
  assert.match((await answer.json()).error, /modelAccess/);
  assert.equal((await listApiKeys("acme")).find((k) => k.id === record.id)?.revokedAt, null);
});

test("a gateway key's model map is checked: tiers only, served providers, priced models, Claude-only on a login key", async () => {
  const { checkModels } = await import("../server/gateway-keys.ts");
  const priced = (p: string, m: string) => (p === "openai" && m === "gpt-6") || (p === "anthropic" && m.startsWith("claude-"));
  assert.deepEqual(checkModels({ sonnet: "openai/gpt-6" }, false, priced), { models: { sonnet: "openai/gpt-6" } });
  assert.deepEqual(checkModels({ sonnet: "" }, false, priced), { models: null }, "an empty tier is no tier");
  assert.deepEqual(checkModels(null, false, priced), { models: null });
  for (const bad of [{ turbo: "openai/gpt-6" }, { sonnet: "nope/x" }, { sonnet: "openai/gpt-unpriced" }, [], "x", { sonnet: 5 }]) {
    assert.ok("error" in checkModels(bad, false, priced), JSON.stringify(bad));
  }
  assert.ok("error" in checkModels({ sonnet: "openai/gpt-6" }, true, priced), "a login key is Claude-only");
  assert.deepEqual(checkModels({ opus: "claude-opus-5-5" }, true, priced), { models: { opus: "claude-opus-5-5" } });
});

test("a key minted with projects has only the requested scope", async () => {
  fs.mkdirSync(path.join(DATA, "acme/workspaces/desk"), { recursive: true });
  fs.mkdirSync(path.join(DATA, "acme/workspaces/other"), { recursive: true });
  const minted = await mint(admin, { projects: ["desk"] });
  assert.equal(minted.status, 200, JSON.stringify(minted.body));
  assert.deepEqual(minted.body.workspaces, ["desk"]);
  const noProjects = await mint(admin, { role: "viewer", projects: [] });
  assert.equal(noProjects.status, 200, JSON.stringify(noProjects.body));
  assert.equal(noProjects.body.role, "viewer");
  assert.deepEqual(noProjects.body.workspaces, []);
  assert.equal((await mint(admin, { projects: "desk" })).status, 400);
  assert.equal((await mint(admin, { projects: [17] })).status, 400);
  assert.equal((await mint(admin, { projects: ["missing"] })).status, 400);
});
