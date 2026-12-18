// /v1/organization/model: an account brings its own model key. The key is
// stored in the account vault, shown only by its last four characters. The
// key may be an API key or a Claude login token (the account's own
// subscription). Admin only to change.
//
//   node --import ./tests/register.mjs --test tests/account-model-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Own model keys are what these tests are about: allowed here (models.byok,
// off by default since 22 Nov 2026; tests/byok-off.test.ts has it off).
process.env.FOLDRUN_BYOK = "1";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-model-route-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
const { NextRequest } = await import("next/server");
const route = await import("../app/v1/organization/model/route.ts");
const { createApiKey } = await import("../server/auth.ts");
const { registerPlatform, platform } = await import("@/lib/platform");
const { getSecret } = await import("@/lib/secrets");

const { key: admin } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
const { key: viewer } = await createApiKey("acme", "ro", "ro@acme.test", undefined, "viewer", null);
const h = (k: string) => ({ authorization: `Bearer ${k}`, "content-type": "application/json" });
const get = (k = admin) => route.GET(new NextRequest("http://x/v1/organization/model", { headers: h(k) }));
const put = (body: object, k = admin) => route.PUT(new NextRequest("http://x/v1/organization/model", { method: "PUT", headers: h(k), body: JSON.stringify(body) }));
const del = (k = admin) => route.DELETE(new NextRequest("http://x/v1/organization/model", { method: "DELETE", headers: h(k) }));

// acme is a customer: not one of the operator's accounts.
const prev = platform.platformKeyAllowed;
registerPlatform({ platformKeyAllowed: (t) => t !== "acme" });
test.after(() => registerPlatform({ platformKeyAllowed: prev }));

test("a customer with no key: runs are refused until one is set", async () => {
  const r = await (await get()).json();
  assert.deepEqual({ set: r.set, runsOn: r.runsOn, platformKeyAllowed: r.platformKeyAllowed }, { set: false, runsOn: "none", platformKeyAllowed: false });
});

test("a Claude login token is stored (the account's own subscription); an API key for a preset is stored, shown only by its last four", async () => {
  const login = await put({ provider: "anthropic", apiKey: "sk-ant-oat01-a-login-token-xxxx" });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).keyHint, "…xxxx");
  assert.equal(getSecret("acme", "FOLDRUN_MODEL_API_KEY")?.value, "sk-ant-oat01-a-login-token-xxxx");

  const ok = await put({ provider: "openrouter", apiKey: "sk-or-v1-the-customers-key-9876" });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.runsOn, "organization");
  assert.equal(body.provider, "openrouter");
  assert.equal(body.baseUrl, "https://openrouter.ai/api");
  assert.equal(body.keyHint, "…9876");
  assert.doesNotMatch(JSON.stringify(body), /the-customers-key/, "the key is never returned");
  assert.equal(getSecret("acme", "FOLDRUN_MODEL_API_KEY")?.value, "sk-or-v1-the-customers-key-9876");
  assert.doesNotMatch(JSON.stringify(await (await get()).json()), /the-customers-key/);
});

test("a custom endpoint needs an https base URL; an unknown preset is named", async () => {
  assert.equal((await put({ provider: "custom", apiKey: "k-123456789" })).status, 400);
  assert.equal((await put({ provider: "custom", apiKey: "k-123456789", baseUrl: "http://plain.example.com/v1" })).status, 400);
  const unknown = await put({ provider: "nope", apiKey: "k-123456789" });
  assert.match((await unknown.json()).error, /unknown provider "nope"/);
  const custom = await put({ provider: "custom", apiKey: "k-123456789", baseUrl: "https://llm.example.com/v1", format: "openai" });
  const b = await custom.json();
  assert.deepEqual({ provider: b.provider, baseUrl: b.baseUrl, format: b.format }, { provider: "custom", baseUrl: "https://llm.example.com/v1", format: "openai" });
});

test("only an admin may change it; anyone in the account may read it", async () => {
  assert.equal((await put({ provider: "anthropic", apiKey: "sk-ant-api03-x-1111" }, viewer)).status, 403);
  assert.equal((await del(viewer)).status, 403);
  assert.equal((await get(viewer)).status, 200);
});

test("DELETE removes it, and the account is back to no key", async () => {
  const r = await (await del()).json();
  assert.equal(r.set, false);
  assert.equal(r.runsOn, "none");
  for (const n of ["FOLDRUN_MODEL_API_KEY", "FOLDRUN_MODEL_PROVIDER", "FOLDRUN_MODEL_BASE_URL", "FOLDRUN_MODEL_FORMAT"]) {
    assert.equal(getSecret("acme", n), null, n);
  }
});

test("an operator's account may store a login token (its own subscription)", async () => {
  registerPlatform({ platformKeyAllowed: () => true });
  try {
    const r = await put({ provider: "anthropic", apiKey: "sk-ant-oat01-operators-own-login" });
    assert.equal(r.status, 200);
  } finally {
    registerPlatform({ platformKeyAllowed: (t) => t !== "acme" });
    await del();
  }
});

test("vocabulary offers models its supply can resolve when the catalogue is unavailable", async (t) => {
  const vocab = await import("../app/v1/projects/[workspace]/vocabulary/route.ts");
  const root = path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/blog");
  fs.mkdirSync(path.join(root, "agents/writer"), { recursive: true });
  fs.writeFileSync(path.join(root, "agents/writer/agent.md"), "Write.");
  const projectFile = path.join(root, "project.md");
  const accountFile = path.join(process.env.FOLDRUN_DATA!, "acme", "project.md");
  const { familyCompletions } = await import("../server/model-completions.ts");
  const families = familyCompletions().map((m) => m.id);
  const read = async () => {
    const req = new NextRequest("http://x/v1/projects/blog/vocabulary", { headers: h(admin) });
    const res = await vocab.GET(req, { params: Promise.resolve({ workspace: "blog" }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.agents, ["writer"]);
    assert.ok(Array.isArray(body.models), "vocabulary always serializes its models array");
    return body.models.map((m: { id: string }) => m.id);
  };
  const calls: string[] = [];
  const publicList = "https://openrouter.ai/api/v1/models";
  t.mock.method(platform, "fetchUntrusted", async (url: string) => {
    calls.push(url);
    if (url === "https://account.example/v1/models") return Response.json({ data: [{ id: "account-model" }] });
    if (url === "https://project.example/v1/models") return Response.json({ data: [{ id: "project-model" }] });
    return new Response(null, { status: 401 });
  });
  assert.deepEqual(await read(), []);
  registerPlatform({ platformKeyAllowed: () => true });
  try {
    assert.deepEqual(await read(), families);
    const own = platform.ownModelKeys;
    registerPlatform({ ownModelKeys: () => false });
    try {
      fs.writeFileSync(projectFile, "---\nprovider:\n  name: anthropic\n---");
      assert.deepEqual(await read(), [], "the runner refuses a written provider when own keys are off");
      fs.unlinkSync(projectFile);
      assert.deepEqual(await read(), families);
    } finally {
      registerPlatform({ ownModelKeys: own });
    }
  } finally {
    registerPlatform({ platformKeyAllowed: (t) => t !== "acme" });
  }
  const configured = await put({ provider: "openrouter", apiKey: "fixture-key" });
  assert.equal(configured.status, 200);
  try {
    assert.deepEqual(await read(), [], "OpenRouter needs its own model IDs");
    assert.deepEqual(calls, [publicList]);
    fs.writeFileSync(accountFile, "---\nprovider:\n  format: openai\n  base_url: https://account.example/v1\n---");
    assert.deepEqual(await read(), ["account-model"]);
    fs.writeFileSync(projectFile, "---\nprovider:\n  format: responses\n  base_url: https://project.example/v1\n---");
    assert.deepEqual(await read(), ["project-model"]);
    assert.deepEqual(calls, [publicList, "https://account.example/v1/models", "https://project.example/v1/models"]);
    fs.writeFileSync(projectFile, "---\nprovider:\n  format: openai\n  base_url: https://private.example/v1\n---");
    assert.deepEqual(await read(), []);
    assert.equal(calls.at(-1), "https://private.example/v1/models");
    fs.writeFileSync(projectFile, "---\nprovider:\n  name: openai\n  models: {sonnet: configured-model}\n---");
    const tried = calls.length;
    assert.deepEqual(await read(), ["configured-model"]);
    fs.unlinkSync(projectFile);
    fs.unlinkSync(accountFile);
    assert.equal((await put({ provider: "openai", apiKey: "fixture-key" })).status, 200);
    assert.deepEqual(await read(), []);
    assert.equal(calls.length, tried, "no anonymous request to OpenAI's authenticated listing");
    assert.equal((await put({ provider: "anthropic", apiKey: "fixture-key" })).status, 200);
    assert.deepEqual(await read(), families);
  } finally {
    await del();
  }
});

test("Settings shares one catalogue read even when vocabulary has cached completions", async () => {
  const { cachedModelCompletions, editorModelCompletions, resetModelCompletionsCacheForTests, settingsModelCatalogue } = await import("../server/model-completions.ts");
  const { foldrunModelsView } = await import("@/platform/model-choice");
  const modelSupply = platform.modelSupply;
  registerPlatform({ modelSupply: () => ({ kind: "foldrun", provider: "anthropic", tiers: {} }) });
  resetModelCompletionsCacheForTests();
  try {
    let reads = 0;
    const model = {
      id: "anthropic/claude-sonnet-5-5", provider: "anthropic", providerTitle: "Anthropic", model: "claude-sonnet-5-5",
      inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: null, cacheWritePerMTok: null,
      available: true, covered: false, api: { available: true, covered: false },
    } as const;
    const load = await settingsModelCatalogue("acme", async (tenant) => {
      reads++;
      assert.equal(tenant, "acme");
      return {
        ...await foldrunModelsView(tenant),
        refused: null,
        catalog: [model],
      };
    });
    const cached = await cachedModelCompletions("acme", async (tenant) => ({
      ...await foldrunModelsView(tenant), catalog: [{ ...model, available: false, topUp: true }],
    }));
    assert.equal(cached[0]?.facts.state, "topup");
    assert.equal(reads, 0);
    const completions = await editorModelCompletions("acme", undefined, load);
    const catalogue = await load();
    assert.deepEqual(completions?.map(({ id }) => id), catalogue.catalog.map(({ id }) => id));
    assert.match(completions?.[0]?.hint ?? "", /top-ups$/);
    assert.equal(reads, 1);
  } finally {
    registerPlatform({ modelSupply });
    resetModelCompletionsCacheForTests();
  }
});

test("older vocabulary pins keep the shared arrays their editors read", async () => {
  const { GET } = await import("../app/v1/projects/[workspace]/vocabulary/route.ts");
  const { AGENT_LOCAL_VERSION, RESOLVED_VERSION_HEADER, releasedVersions } = await import("../server/api-version.ts");
  const root = path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/pinned");
  for (const file of ["agents/writer/agent.md", "scripts/shared.py", "agents/writer/scripts/private.py", "agents/writer/skills/edit/SKILL.md", "skills/manual/SKILL.md"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file.endsWith("SKILL.md") ? "---\ndescription: Review\ndisable-model-invocation: true\n---" : "");
  }
  const read = async (version?: string) => {
    const headers = { ...h(admin), ...(version && { [RESOLVED_VERSION_HEADER]: version }) };
    const res = await GET(new NextRequest("http://x/v1/projects/pinned/vocabulary", { headers }), { params: Promise.resolve({ workspace: "pinned" }) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const current = await read();
  assert.ok(!("scripts" in current));
  assert.deepEqual(current.skills, []);
  assert.deepEqual(current.agentLocal, [{ agent: "writer", skills: [{ name: "edit", modelMayStart: false }] }]);
  for (const version of releasedVersions().filter((v) => v < AGENT_LOCAL_VERSION)) {
    const old = await read(version);
    assert.deepEqual(old.scripts, []);
    assert.deepEqual(old.skills, ["edit", "manual"]);
  }
});
