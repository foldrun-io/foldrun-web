// What a member or key limited to some workspaces reads of the ACCOUNT
// (owner decision and review, 30 Oct 2026):
//  - GET /v1/organization/defaults and GET /v1/organization/jobs: that notify: and telemetry:
//    are set, never the webhook URL, the collector, its headers or a token;
//  - GET /v1/organization/api: not the account's API use (who calls what);
//  - GET /v1/avatars/workspace/<ws>: only a workspace it may open;
//  - GET /v1/me/onboarding: no other workspace's name;
//  - GET /v1/organization/usage: not the wallet's ledger or the waivers;
//  - GET /v1/projects/<ws>/vocabulary: the workspace's secret names, not
//    the account's (as GET /v1/secrets lists them); and the names of the
//    account library's skills and types, likewise (FOL-237);
//  - GET /v1/projects/<ws>/hooks: the library's hooks only when one is
//    turned on for that workspace (FOL-237).
// A caller with every workspace reads all of it, as before.
//
//   node --import ./tests/register.mjs --test tests/scoped-account-facts.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-scoped-facts-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_SECRET_KEY = "scoped-facts-test-key";
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const HOOK = "https://hooks.slack.com/services/T000/B000/sekrit-token";
const COLLECTOR = "https://otel.example.com/v1/traces";
const files: Record<string, string> = {
  "acme/AGENTS.md": `---\nname: acme\nnotify:\n  url: ${HOOK}\n  email: ops@acme.test\n  events: [failed]\ntelemetry:\n  otlp: ${COLLECTOR}\n  headers:\n    authorization: \${OTEL_TOKEN}\nalerts:\n  failure_rate: 30%\n---\n`,
  "acme/workspaces/aaa-hidden/AGENTS.md": "---\nname: aaa-hidden\n---\n",
  "acme/workspaces/mine/AGENTS.md": "---\nname: mine\n---\n",
};
for (const [p, body] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(DATA, p)), { recursive: true });
  fs.writeFileSync(path.join(DATA, p), body);
}

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { setSecret } = await import("../../foldrun-core/src/secrets.ts");
const { setAvatar } = await import("@/platform/avatars");
const accountRoute = await import("../app/v1/organization/defaults/route.ts");
const jobsRoute = await import("../app/v1/organization/jobs/route.ts");
const apiRoute = await import("../app/v1/organization/api/route.ts");
const avatarRoute = await import("../app/v1/avatars/[kind]/[id]/route.ts");
const onboardingRoute = await import("../app/v1/me/onboarding/route.ts");
const usageRoute = await import("../app/v1/organization/usage/route.ts");
const vocabularyRoute = await import("../app/v1/projects/[workspace]/vocabulary/route.ts");

const { key: everyWs } = await createApiKey("acme", "all", "admin@acme.test", undefined, "admin");
const { key: oneWs } = await createApiKey("acme", "one desk", "desk@acme.test", undefined, "viewer", ["mine"]);

const call = (key: string, url: string) => new NextRequest(`http://x${url}`, { headers: { authorization: `Bearer ${key}` } });
const text = async (res: Response) => {
  assert.equal(res.status, 200, `${res.status}`);
  return res.text();
};

test("GET /v1/organization/defaults: a scoped caller learns notify and telemetry are set, never where they go", async () => {
  const full = JSON.parse(await text(await accountRoute.GET(call(everyWs, "/v1/organization/defaults")))) as { defaults: { notify: { url: string }; telemetry: { endpoint: string } } };
  assert.equal(full.defaults.notify.url, HOOK);
  assert.equal(full.defaults.telemetry.endpoint, COLLECTOR);

  const body = await text(await accountRoute.GET(call(oneWs, "/v1/organization/defaults")));
  assert.doesNotMatch(body, /sekrit|hooks\.slack|otel\.example|OTEL_TOKEN|authorization/);
  const scoped = JSON.parse(body) as { defaults: { notify: { hidden?: boolean; url?: string; events: string[] }; telemetry: { hidden?: boolean }; alerts: unknown } };
  assert.equal(scoped.defaults.notify.hidden, true);
  assert.equal(scoped.defaults.notify.url, undefined);
  assert.deepEqual(scoped.defaults.notify.events, ["failed"]);
  assert.equal(scoped.defaults.telemetry.hidden, true);
  assert.ok(scoped.defaults.alerts, "alerts are thresholds, no destination: still shown");
});

test("GET /v1/organization/jobs: the same for the four jobs' account values", async () => {
  const full = await text(await jobsRoute.GET(call(everyWs, "/v1/organization/jobs")));
  assert.match(full, /sekrit-token/);
  assert.match(full, /otel\.example\.com/);
  const body = await text(await jobsRoute.GET(call(oneWs, "/v1/organization/jobs?workspace=mine")));
  assert.doesNotMatch(body, /sekrit|hooks\.slack|otel\.example|OTEL_TOKEN/);
  const fields = (JSON.parse(body) as { jobs: { fields: { key: string; organization: unknown }[] }[] }).jobs.flatMap((j) => j.fields);
  assert.deepEqual(fields.find((f) => f.key === "telemetry")?.organization, { hidden: true });
  assert.deepEqual(fields.find((f) => f.key === "notify")?.organization, { email: "ops@acme.test", events: ["failed"], hidden: true });
});

test("GET /v1/organization/api: the account's API use only to a caller with every workspace", async () => {
  const full = JSON.parse(await text(await apiRoute.GET(call(everyWs, "/v1/organization/api")))) as { usageHidden?: boolean };
  assert.equal(full.usageHidden, undefined);
  const scoped = JSON.parse(await text(await apiRoute.GET(call(oneWs, "/v1/organization/api")))) as { usage: unknown; usageHidden?: boolean; version: unknown };
  assert.equal(scoped.usage, null);
  assert.equal(scoped.usageHidden, true);
  assert.ok(scoped.version, "the version and limits are still answered");
});

test("GET /v1/avatars/workspace/<ws>: only a workspace the caller may open", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  setAvatar("acme", "workspace", "aaa-hidden", png);
  setAvatar("acme", "workspace", "mine", png);
  const get = (key: string, id: string) => avatarRoute.GET(call(key, `/v1/avatars/workspace/${id}`), { params: Promise.resolve({ kind: "workspace", id }) });
  assert.equal((await get(oneWs, "aaa-hidden")).status, 403);
  assert.equal((await get(oneWs, "nothing-here")).status, 403, "the same answer whether or not it has a picture");
  assert.equal((await get(oneWs, "mine")).status, 200);
  assert.equal((await get(everyWs, "aaa-hidden")).status, 200);
});

test("GET /v1/me/onboarding: a scoped caller's steps name only its own workspaces", async () => {
  const full = await text(await onboardingRoute.GET(call(everyWs, "/v1/me/onboarding")));
  assert.match(full, /aaa-hidden/, "the account's first workspace, to a caller with all");
  const scoped = await text(await onboardingRoute.GET(call(oneWs, "/v1/me/onboarding")));
  assert.doesNotMatch(scoped, /aaa-hidden/);
  assert.match(scoped, /\/dashboard\/mine\//);
});

test("GET /v1/organization/usage: the ledger and the waivers only to a caller with every workspace", async () => {
  const full = JSON.parse(await text(await usageRoute.GET(call(everyWs, "/v1/organization/usage")))) as { ledger: unknown; waived: unknown };
  assert.ok(full.ledger && typeof full.ledger === "object");
  assert.ok(Array.isArray(full.waived));
  const scoped = JSON.parse(await text(await usageRoute.GET(call(oneWs, "/v1/organization/usage")))) as { ledger: unknown; waived: unknown; workspaces: { workspace: string }[] };
  assert.equal(scoped.ledger, null);
  assert.equal(scoped.waived, null);
  assert.deepEqual(scoped.workspaces.map((w) => w.workspace), ["mine"]);
});

test("GET …/vocabulary: the account's secret names only to a caller with every workspace", async () => {
  setSecret("acme", "STRIPE_LIVE_KEY", "sk_live_x");
  setSecret("acme", "DESK_TOKEN", "t", "mine");
  const vocab = async (key: string) =>
    JSON.parse(await text(await vocabularyRoute.GET(call(key, "/v1/projects/mine/vocabulary"), { params: Promise.resolve({ workspace: "mine" }) }))) as { secrets: string[] };
  assert.deepEqual((await vocab(everyWs)).secrets.sort(), ["DESK_TOKEN", "STRIPE_LIVE_KEY"]);
  assert.deepEqual((await vocab(oneWs)).secrets, ["DESK_TOKEN"]);
});

test("GET …/vocabulary and …/hooks: the account library's names only to a caller with every workspace (FOL-237)", async () => {
  const lib = path.join(DATA, "acme", "library");
  fs.mkdirSync(path.join(lib, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(lib, "scripts", "library-only.sh"), "echo hi\n");
  fs.mkdirSync(path.join(lib, "skills", "lib-skill"), { recursive: true });
  fs.writeFileSync(path.join(lib, "skills", "lib-skill", "SKILL.md"), "---\nname: lib-skill\ndescription: x\n---\nbody\n");
  for (const [root, name] of [[lib, "lib-hook-unused"], [lib, "lib-hook-used"], [path.join(DATA, "acme", "workspaces", "mine"), "own-hook"]] as const) {
    fs.mkdirSync(path.join(root, "hooks", name), { recursive: true });
    fs.writeFileSync(path.join(root, "hooks", name, "hook.md"), `---\nname: ${name}\non: tool.before\n---\n`);
    fs.writeFileSync(path.join(root, "hooks", name, "run.mjs"), "process.stdout.write('{}')\n");
  }
  fs.writeFileSync(path.join(DATA, "acme", "workspaces", "mine", "AGENTS.md"), "---\nname: mine\nhooks: [lib-hook-used]\n---\n");
  const vocab = async (key: string) =>
    JSON.parse(await text(await vocabularyRoute.GET(call(key, "/v1/projects/mine/vocabulary"), { params: Promise.resolve({ workspace: "mine" }) }))) as { skills: string[]; hooks: { name: string; on: string }[] };
  const wide = await vocab(everyWs);
  assert.ok(!("scripts" in wide));
  assert.ok(wide.skills.includes("lib-skill"));
  assert.deepEqual(wide.hooks.map((h) => h.name), ["lib-hook-unused", "lib-hook-used", "own-hook"]);
  const narrow = await vocab(oneWs);
  assert.ok(!("scripts" in narrow));
  assert.ok(!narrow.skills.includes("lib-skill"), "no library skill");
  assert.deepEqual(narrow.hooks, [{ name: "own-hook", on: "tool.before" }]);

  const hooksRoute = await import("../app/v1/projects/[workspace]/hooks/route.ts");
  const hooks = async (key: string) =>
    (JSON.parse(await text(await hooksRoute.GET(call(key, "/v1/projects/mine/hooks"), { params: Promise.resolve({ workspace: "mine" }) }))) as { hooks: { name: string }[] }).hooks.map((h) => h.name).sort();
  assert.deepEqual(await hooks(everyWs), ["lib-hook-unused", "lib-hook-used", "own-hook"]);
  assert.deepEqual(await hooks(oneWs), ["lib-hook-used", "own-hook"]);
});

// Not a scope read, but the same review (30 Oct 2026): erasing a run's
// record is project:manage (an admin), not run:start (an editor) — an
// editor could wipe the trail of a run they started.
test("DELETE …/runs/<id>: an editor is refused, an admin passes the gate", async () => {
  const runRoute = await import("../app/v1/projects/[workspace]/runs/[runId]/route.ts");
  const { key: editor } = await createApiKey("acme", "ed", "ed@acme.test", undefined, "editor");
  const del = (key: string) =>
    runRoute.DELETE(new NextRequest("http://x/v1/projects/mine/runs/run-nope", { method: "DELETE", headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: "mine", runId: "run-nope" }) });
  const refused = await del(editor);
  assert.equal(refused.status, 403);
  assert.match(((await refused.json()) as { error: string }).error, /admin/);
  assert.equal((await del(everyWs)).status, 404, "past the gate: there is no such run");
});
