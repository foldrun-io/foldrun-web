// GET/PUT /v1/organization/agents-md — the account's own AGENTS.md, whole (cloudhost,
// 11 Nov 2026): who may read and write it, the deploy's checks, ifMatch.
//
//   node --import ./tests/register.mjs --test tests/account-agents-md-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-account-agents-md-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const route = (await import("../app/v1/organization/agents-md/route.ts")) as unknown as {
  GET: (req: InstanceType<typeof NextRequest>) => Promise<Response>;
  PUT: (req: InstanceType<typeof NextRequest>) => Promise<Response>;
};
const account = (await import("../app/v1/organization/defaults/route.ts")) as unknown as {
  GET: (req: InstanceType<typeof NextRequest>) => Promise<Response>;
  PATCH: (req: InstanceType<typeof NextRequest>) => Promise<Response>;
};

const T = "acme";
fs.mkdirSync(path.join(DATA, T, "workspaces", "desk"), { recursive: true });
fs.writeFileSync(path.join(DATA, T, "workspaces", "desk", "AGENTS.md"), "---\nname: desk\n---\n");
const { key: admin } = await createApiKey(T, "admin", "o@acme.test", undefined, "admin");
const { key: editor } = await createApiKey(T, "editor", "o@acme.test", undefined, "editor");
const { key: viewer } = await createApiKey(T, "viewer", "o@acme.test", undefined, "viewer");
const { key: scopedAdmin } = await createApiKey(T, "scoped", "o@acme.test", undefined, "admin", ["desk"]);

const url = "http://localhost/v1/organization/agents-md";
const get = (key: string) => route.GET(new NextRequest(url, { headers: { authorization: `Bearer ${key}` } }));
const put = (key: string, body: unknown) =>
  route.PUT(new NextRequest(url, { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
const onDisk = () => (fs.existsSync(path.join(DATA, T, "AGENTS.md")) ? fs.readFileSync(path.join(DATA, T, "AGENTS.md"), "utf8") : null);

const GOOD = "---\nmodel: openai/gpt-5.5\neffort: high\ntimezone: Asia/Tehran\n---\n\n# Shared context\n\nEvery agent here answers in Persian: «می‌شود».\n";

test("an admin of every workspace writes the whole file; GET reads it back; the settings route sees its keys", async () => {
  const empty = await (await get(admin)).json();
  assert.deepEqual(empty, { content: "", sha256: null, exists: false });
  const r = await put(admin, { content: GOOD, ifMatch: null });
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.equal(onDisk(), GOOD);
  const back = await (await get(viewer)).json();
  assert.equal(back.content, GOOD, "an unscoped viewer may read it");
  assert.equal(back.sha256, body.sha256);
  const defaults = await (await account.GET(new NextRequest("http://localhost/v1/organization/defaults", { headers: { authorization: `Bearer ${admin}` } }))).json();
  assert.equal(defaults.defaults.model, "openai/gpt-5.5");
  assert.equal(defaults.defaults.effort, "high");
  assert.equal(defaults.defaults.timezone, "Asia/Tehran", "PATCH /v1/organization/defaults's view reads the same file");
  const again = await (await put(admin, { content: GOOD })).json();
  assert.equal(again.unchanged, true);
});

test("who may not: an editor, a viewer, anyone scoped to some workspaces", async () => {
  assert.equal((await put(editor, { content: GOOD })).status, 403);
  assert.equal((await put(viewer, { content: GOOD })).status, 403);
  assert.equal((await put(scopedAdmin, { content: GOOD })).status, 403, "it is every workspace's");
  assert.equal((await get(scopedAdmin)).status, 403, "and it can name notify and telemetry targets for all of them");
});

test("a file a deploy would refuse writes nothing (422 with the issues); a stale ifMatch is a 409", async () => {
  const before = onDisk();
  const bad = await put(admin, { content: "---\ntimezone: [not, a, zone\n---\nbroken\n" });
  assert.equal(bad.status, 422);
  const b = await bad.json();
  assert.ok(b.issues.length >= 1);
  assert.match(b.error, /nothing was written — .+/, "the reasons are in the message the editor shows");
  assert.equal(onDisk(), before, "nothing written");
  assert.equal((await put(admin, { content: GOOD + "x\n", ifMatch: "0".repeat(64) })).status, 409);
  assert.equal((await put(admin, { content: GOOD + "x\n", ifMatch: null })).status, 409, "null means you saw no file; there is one");
  assert.equal((await put(admin, { content: 5 })).status, 400);
  assert.equal(onDisk(), before);
});

test("team defaults PATCH validates, sets and clears model and effort in AGENTS.md", async () => {
  const patch = (body: unknown) => account.PATCH(new NextRequest("http://localhost/v1/organization/defaults", {
    method: "PATCH", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  assert.equal((await put(admin, { content: GOOD })).status, 200);
  assert.equal((await patch({ model: "fast", effort: "low" })).status, 400);
  assert.equal((await patch({ model: "haiku", effort: "unlimited" })).status, 400);
  assert.equal(onDisk(), GOOD);
  const changed = await patch({ model: "@preset/name", effort: "quick" });
  assert.equal(changed.status, 200);
  const { defaults } = await changed.json();
  assert.equal(defaults.model, "@preset/name");
  assert.equal(defaults.effort, "quick");
  assert.match(onDisk()!, /^model: ['"]@preset\/name['"]$/m);
  assert.match(onDisk()!, /effort: quick\n/);
  const cleared = await (await patch({ model: null })).json();
  assert.equal(cleared.defaults.model, null);
  assert.equal(cleared.defaults.effort, "quick");
  assert.doesNotMatch(onDisk()!, /^model:/m);
});

test("project settings PATCH writes the defaults to the project's own AGENTS.md", async () => {
  const { PATCH } = await import("../app/v1/projects/[workspace]/route.ts");
  const before = onDisk();
  const response = await PATCH(new NextRequest("http://localhost/v1/projects/desk", {
    method: "PATCH", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "meta-llama/Llama-3.3-70B-Instruct", effort: "low" }),
  }), { params: Promise.resolve({ workspace: "desk" }) });
  assert.equal(response.status, 200, await response.clone().text());
  const { defaults } = await response.json();
  assert.equal(defaults.model, "meta-llama/Llama-3.3-70B-Instruct");
  assert.equal(defaults.effort, "low");
  assert.equal(onDisk(), before);
  const project = fs.readFileSync(path.join(DATA, T, "workspaces", "desk", "AGENTS.md"), "utf8");
  assert.match(project, /^model: meta-llama\/Llama-3\.3-70B-Instruct$/m);
  assert.match(project, /^effort: low$/m);
});

test("defaults PATCH carries legacy policy and instructions into AGENTS.md at both scopes", async () => {
  const { PATCH } = await import("../app/v1/projects/[workspace]/route.ts");
  const accountDir = path.join(DATA, T);
  const projectDir = path.join(accountDir, "workspaces", "legacy");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.unlinkSync(path.join(accountDir, "AGENTS.md"));
  const legacy = "---\n# Keep this policy\nbudget: 60\nnetwork_enforce: true\n---\n\nFollow the desk rules.\n";
  for (const dir of [accountDir, projectDir]) fs.writeFileSync(path.join(dir, "project.md"), legacy);
  const request = (route: string, body: unknown) => new NextRequest(`http://localhost${route}`, {
    method: "PATCH", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const team = await account.PATCH(request("/v1/organization/defaults", { model: "haiku" }));
  assert.equal(team.status, 200, await team.clone().text());
  const project = await PATCH(request("/v1/projects/legacy", { effort: "high" }), {
    params: Promise.resolve({ workspace: "legacy" }),
  });
  assert.equal(project.status, 200, await project.clone().text());
  assert.equal(onDisk(), legacy.replace("network_enforce: true\n", "network_enforce: true\nmodel: haiku\n"));
  assert.equal(fs.readFileSync(path.join(projectDir, "AGENTS.md"), "utf8"),
    legacy.replace("network_enforce: true\n", "network_enforce: true\neffort: high\n"));
});
