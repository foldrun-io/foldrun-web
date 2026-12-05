// POST /v1/workspaces/<ws>/assets: `kind: state` makes state/<name>.<format>, and every
// create answers with the new thing's dashboard page (owner, 5 Dec 2026: each kind has
// a list, its own page and a create button).
//
//   node --import ./tests/register.mjs --test tests/assets-state.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-assets-state-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { workspaceDir } = await import("@/lib/store");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string }> }) => Promise<Response>;
const assets = (await import("../app/v1/workspaces/[workspace]/assets/route.ts")) as unknown as { POST: Handler };

const { key } = await createApiKey("acme", "ed", "ed@acme.test", undefined, "editor", null);
fs.mkdirSync(path.join(workspaceDir("acme", "desk"), "agents/writer"), { recursive: true });
fs.writeFileSync(path.join(workspaceDir("acme", "desk"), "agents/writer/agent.md"), "---\nname: writer\n---\nWrites.\n");
const ctx = { params: Promise.resolve({ workspace: "desk" }) };
const create = (body: unknown) =>
  assets.POST(new NextRequest("http://x/v1/workspaces/desk/assets", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), ctx);
const file = (rel: string) => path.join(workspaceDir("acme", "desk"), rel);

test("kind state writes state/<name>.<format> and links its page", async () => {
  const r = await create({ kind: "state", name: "cursor" });
  assert.equal(r.status, 200, await r.clone().text());
  const body = (await r.json()) as { path: string; dashboard: string };
  assert.equal(body.path, "state/cursor.json");
  assert.equal(fs.readFileSync(file("state/cursor.json"), "utf8"), "{}\n");
  assert.equal(body.dashboard, "/dashboard/desk/assets?kind=state&open=state%2Fcursor.json&tenant=acme");
  const csv = await create({ kind: "state", name: "seen", template: "csv" });
  assert.equal(csv.status, 200);
  assert.ok(fs.existsSync(file("state/seen.csv")));
});

test("a state file that exists is refused, never replaced", async () => {
  fs.writeFileSync(file("state/cursor.json"), '{"n":1}\n');
  const r = await create({ kind: "state", name: "cursor" });
  assert.equal(r.status, 409);
  assert.equal(fs.readFileSync(file("state/cursor.json"), "utf8"), '{"n":1}\n');
});

test("a state file is the project's: no agent, and only the offered formats", async () => {
  assert.equal((await create({ kind: "state", name: "a", agent: "writer" })).status, 400);
  for (const template of ["jsonl", "constructor", ["csv"], "../x"]) {
    assert.equal((await create({ kind: "state", name: "b", template })).status, 400, JSON.stringify(template));
  }
  assert.equal(fs.existsSync(file("state/b.csv")), false);
});

test("a document's create links its page; agents, flows and evals keep their own", async () => {
  const skill = (await (await create({ kind: "skills", name: "house-style" })).json()) as { dashboard?: string };
  assert.match(skill.dashboard ?? "", /^\/dashboard\/desk\/assets\?kind=skills&open=skills%2Fhouse-style%2FSKILL\.md/);
  const agent = (await (await create({ kind: "agents", name: "editor" })).json()) as { dashboard?: string };
  assert.equal(agent.dashboard, undefined);
});
