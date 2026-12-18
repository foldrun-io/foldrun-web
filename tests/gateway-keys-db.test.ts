// Seed an older Claude Code key in Postgres to check its legacy grant and
// the modelAccess replacement for new keys.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/gateway-keys-db.test.ts

import test from "node:test";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-gateway-keys-db-"));
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;
// A price list, so a model map has something priced to point at (Part A5).
process.env.FOLDRUN_MODEL_PRICES = JSON.stringify({ "anthropic/claude-opus-5-5": [5, 25, 0.5, 6.25, 64000] });

test("older Claude Code keys keep their grants, and new keys use modelAccess", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { NextRequest } = await import("next/server");
  const { createApiKey, rotateApiKey, listApiKeys, resolveTenant } = await import("../server/auth.ts");
  const tenant = `gwdb${Date.now()}`;
  const { insertApiKeyDb } = await import("@/platform/api-keys-db");
  const key = `fr_gw_${crypto.randomBytes(24).toString("hex")}`;
  const record = {
    id: crypto.randomBytes(6).toString("hex"), tenant, label: "Claude Code", prefix: key.slice(0, 12),
    hash: crypto.createHash("sha256").update(key).digest("hex"),
    createdAt: new Date().toISOString(), revokedAt: null, expiresAt: null, workspaces: null,
    role: "viewer" as const, purpose: "gateway" as const, gateway: { capUsd: 20, dailyUsd: 5 },
  };
  await insertApiKeyDb(record);
  assert.match(key, /^fr_gw_[0-9a-f]{48}$/, "a gateway key says so (FOL-154)");
  assert.equal(record.purpose, "gateway");
  const row = (await listApiKeys(tenant)).find((k) => k.id === record.id)!;
  assert.deepEqual(row.gateway, { capUsd: 20, dailyUsd: 5 });
  const res = await resolveTenant(new NextRequest("https://app.example.test/v1/projects", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal(res.tenant, null);
  if (res.tenant === null) assert.ok(res.status === 403 && /gateway key/.test(res.message));
  // The mint route itself, against the table: limits in cents, the URL, the list's spend.
  process.env.FOLDRUN_GATEWAY_URL = "https://gateway.example.test/";
  const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (req: InstanceType<typeof NextRequest>) => Promise<Response>; GET: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
  const { key: admin } = await createApiKey(tenant, "admin", undefined, undefined, "admin");
  const post = async (body: object) => {
    const r = await keysRoute.POST(new NextRequest("https://app.example.test/v1/keys", { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: r.status, body: (await r.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const refused = await post({ purpose: "gateway", label: "laptop", capUsd: 12.345 });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /modelAccess/);
  assert.equal(refused.body.key, undefined);
  const ok = await post({ label: "laptop", modelAccess: { capUsd: 12.345, dailyUsd: 3 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.modelAccess.capUsd, 12.35);
  assert.equal(ok.body.gatewayUrl, "https://gateway.example.test");
  assert.equal((await post({ modelAccess: { capUsd: 0.001 } })).status, 400);
  const list = await (await keysRoute.GET(new NextRequest("https://app.example.test/v1/keys", { headers: { authorization: `Bearer ${admin}` } }))).json();
  assert.equal(list.gatewayUrl, "https://gateway.example.test");
  assert.equal(list.keys.find((k: { id: string }) => k.id === record.id).purpose, "gateway");

  // The model map (Part A5): set and cleared through PATCH /v1/keys/<id>.
  const idRoute = (await import("../app/v1/keys/[id]/route.ts")) as { PATCH: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ id: string }> }) => Promise<Response> };
  const patch = async (id: string, body: unknown) => {
    const r2 = await idRoute.PATCH(new NextRequest(`https://app.example.test/v1/keys/${id}`, { method: "PATCH", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    return { status: r2.status, body: (await r2.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const mapped = await patch(ok.body.id, { models: { opus: "claude-opus-5-5" } });
  // A model map points at foldrun's priced models, which only the hosted
  // build has (billing().modelPrice reads the price list). A build without
  // billing — the public edition GitHub CI tests — has no price list, so the
  // same map is refused; the hosted check (foldrun-admin scripts/check.sh)
  // runs the mapping itself.
  // By the build, not FOLDRUN_EDITION: scripts/check.sh runs the hosted
  // build without that variable set.
  const { billing, freeBilling } = await import("@/platform/billing");
  if (billing() === freeBilling) {
    assert.equal(mapped.status, 400, JSON.stringify(mapped.body));
    assert.match(String(mapped.body.error), /has no price on foldrun's models/);
  } else {
    assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
    const afterMap = (await (await keysRoute.GET(new NextRequest("https://app.example.test/v1/keys", { headers: { authorization: `Bearer ${admin}` } }))).json()) as { keys: { id: string; gateway?: { models?: Record<string, string>; capUsd: number | null } }[] };
    const gk = afterMap.keys.find((k) => k.id === ok.body.id)!;
    assert.deepEqual(gk.gateway?.models, { opus: "claude-opus-5-5" });
    assert.equal(gk.gateway?.capUsd, 12.35, "the limits are kept");
  }
  assert.equal((await patch(ok.body.id, { models: { sonnet: "nope/x" } })).status, 400);
  assert.equal((await patch(ok.body.id, { capUsd: 99 })).status, 400, "only models change here");
  assert.equal((await patch(record.id, { models: null })).status, 200, "a gateway key minted directly");
  const plain = (await createApiKey(tenant, "plain", undefined, undefined, "editor")).record;
  assert.equal((await patch(plain.id, { models: null })).status, 400, "not a gateway key");
  assert.equal((await patch(ok.body.id, { models: null })).status, 200);

  await assert.rejects(rotateApiKey(tenant, record.id, 0), /Create an API key with model access/);
});
