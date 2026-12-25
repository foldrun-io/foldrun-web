// Dev round, 25 Dec 2026: a misspelt `projects` made a key for every project,
// an unknown role an editor's key, and deleting what is not there said ok.
//
//   node --import ./tests/register.mjs --test tests/refuse-what-is-not-there.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-refuse-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { createApiKey, listApiKeys } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
const keys = (await import("../app/v1/keys/route.ts")) as unknown as { POST: (r: Req) => Promise<Response> };
const secrets = (await import("../app/v1/secrets/route.ts")) as unknown as { PUT: (r: Req) => Promise<Response>; DELETE: (r: Req) => Promise<Response> };
const source = (await import("../app/v1/projects/[workspace]/source/route.ts")) as unknown as { DELETE: (r: Req, c: { params: Promise<{ workspace: string }> }) => Promise<Response> };
const library = await import("../server/team-shelf.ts");

const { createUser } = await import("../server/users.ts");
const T = "refuse-co";
await createUser("a@acme.test", "correct-horse-battery-9", T, { request: "free" });
const ws = path.join(DATA, T, "workspaces", "desk");
fs.mkdirSync(path.join(ws, "knowledge"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "knowledge", "house.md"), "# House style\n");
const { key: admin } = await createApiKey(T, "admin", "a@acme.test", undefined, "admin", null);
const req = (url: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const desk = { params: Promise.resolve({ workspace: "desk" }) };

test("a key with a misspelt field or an unknown role is refused, and none is made", async () => {
  const before = (await listApiKeys(T)).length;
  for (const [body, says] of [
    [{ label: "x", role: "viewer", projcts: ["desk"] }, /projcts is not a field/],
    [{ label: "x", role: "bogus" }, /viewer, editor or admin/],
    [{ label: "x", role: "owner" }, /viewer, editor or admin/],
    [{ label: "x", role: 1 }, /viewer, editor or admin/],
  ] as const) {
    const res = await keys.POST(req("/v1/keys", "POST", body));
    assert.equal(res.status, 400);
    assert.match(await res.text(), says);
  }
  assert.equal((await listApiKeys(T)).length, before);
  // What the dashboard and the CLI send still makes one.
  const made = await keys.POST(req("/v1/keys", "POST", { tenant: T, label: "x", role: "viewer", expires: "90d", workspaces: ["desk"] }));
  assert.equal(made.status, 200, await made.clone().text());
  assert.equal(((await made.json()) as { role: string }).role, "viewer");
});

test("deleting a file or a secret answers 404 when there is none, 200 when there was", async () => {
  const file = (p: string) => source.DELETE(req("/v1/projects/desk/source", "DELETE", { path: p }), desk);
  assert.equal((await file("knowledge/nope.md")).status, 404);
  assert.equal((await file("knowledge/house.md")).status, 200);
  assert.equal((await file("knowledge/house.md")).status, 404);
  const shelf = (p: string) => library.DELETE(req("/v1/organization/knowledge", "DELETE", { path: p }), "knowledge");
  assert.equal((await shelf("nope.md")).status, 404);
  const secret = (name: string) => secrets.DELETE(req("/v1/secrets", "DELETE", { name }));
  assert.equal((await secret("NOPE")).status, 404);
  const put = await secrets.PUT(req("/v1/secrets", "PUT", { name: "CRM_TOKEN", value: "v-123456" }));
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal((await secret("CRM_TOKEN")).status, 200);
  assert.equal((await secret("CRM_TOKEN")).status, 404);
});

test("a secret with a field nobody reads is refused, and nothing is saved", async () => {
  const res = await secrets.PUT(req("/v1/secrets", "PUT", { name: "SHEET", type: "api", value: "https://docs.example.com/x" }));
  assert.equal(res.status, 400);
  assert.match(await res.text(), /type is not a field of a secret/);
  assert.equal((await secrets.DELETE(req("/v1/secrets", "DELETE", { name: "SHEET" }))).status, 404);
});
