// A project's name is how a key, a member and an invite name it (FOL-237).
// Deleting a project must not hand its access to a new project of the same
// name, and a key or member left with no project must open NOTHING — never
// "every project". A rename carries them to the new name.
//
//   node --import ./tests/register.mjs --test tests/workspace-name-reuse.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-name-reuse-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_SECRET_KEY = "name-reuse-test-key";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_IN_PROCESS_ACK = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;

const TENANT = "reuse-co";
const mkWorkspace = (name: string) => {
  fs.mkdirSync(path.join(DATA, TENANT, "workspaces", name, "runs"), { recursive: true });
  fs.writeFileSync(path.join(DATA, TENANT, "workspaces", name, "AGENTS.md"), `---\nname: ${name}\n---\n`);
};
const { NextRequest } = await import("next/server");
const { createApiKey, listApiKeys, retargetKeyWorkspaces } = await import("../server/auth.ts");
const U = await import("../server/users.ts");
const wsRoute = await import("../app/v1/workspaces/[workspace]/route.ts");
const runsRoute = await import("../app/v1/workspaces/[workspace]/runs/route.ts");

const PW = "a long and unusual passphrase 42!";
const owner = await U.createUser("owner@reuse.test", PW, TENANT, { request: "free" });
for (const w of ["desk", "keep"]) mkWorkspace(w);
const ana = await U.createUser("ana@reuse.test", PW, TENANT, { joining: true, role: "editor" });
const bob = await U.createUser("bob@reuse.test", PW, TENANT, { joining: true, role: "editor" });
await U.setMemberScope(TENANT, ana.id, ["desk"], owner.id);
await U.setMemberScope(TENANT, bob.id, ["desk", "keep"], owner.id);

const { key: admin } = await createApiKey(TENANT, "admin", owner.email, undefined, "admin");
const { key: onlyDesk, record: onlyDeskRec } = await createApiKey(TENANT, "only desk", owner.email, undefined, "editor", ["desk"]);
const { key: both } = await createApiKey(TENANT, "desk+keep", owner.email, undefined, "editor", ["desk", "keep"]);
const { key: everything } = await createApiKey(TENANT, "all", owner.email, undefined, "editor", null);
const flows = { a2a: { workspace: "desk", flows: ["f"], maxTasks: 1 } };
const { record: a2aRec } = await createApiKey(TENANT, "a2a desk", owner.email, undefined, "viewer", ["desk"], { a2a: flows.a2a });

const call = (k: string, ws: string) => runsRoute.GET(new NextRequest(`http://x/v1/workspaces/${ws}/runs`, { headers: { authorization: `Bearer ${k}` } }), { params: Promise.resolve({ workspace: ws }) });
const workspacesOf = async (id: string) => (await U.listMembers(TENANT)).find((m) => m.id === id)?.workspaces;
const keyScope = async (id: string) => (await listApiKeys(TENANT)).find((k) => k.id === id);

test("deleting a project takes its name off keys, members and invites; none left means none, never all", async () => {
  await U.mintInvite(TENANT, "editor", { email: "new@reuse.test", workspaces: ["desk"], by: owner });
  await U.mintInvite(TENANT, "editor", { email: "other@reuse.test", workspaces: ["keep"], by: owner });
  assert.equal((await call(onlyDesk, "desk")).status, 200, "before: its project opens");

  const del = await wsRoute.DELETE(new NextRequest(`http://x/v1/workspaces/desk`, { method: "DELETE", headers: { authorization: `Bearer ${admin}` } }), { params: Promise.resolve({ workspace: "desk" }) });
  assert.equal(del.status, 200, await del.clone().text());

  assert.deepEqual((await keyScope(onlyDeskRec.id))?.workspaces, [], "emptied, not null");
  assert.deepEqual(await workspacesOf(ana.id), [], "a member who had only it has none, not all");
  assert.deepEqual(await workspacesOf(bob.id), ["keep"]);
  assert.equal((await keyScope(a2aRec.id))?.revokedAt != null, true, "an A2A key for it is revoked");
  const pending = (await U.listInvites(TENANT, { scope: null })).filter((i) => i.status === "pending");
  assert.deepEqual(pending.map((i) => i.email), ["other@reuse.test"], "an invite naming it is revoked");

  mkWorkspace("desk"); // a new project of the same name
  assert.equal((await call(onlyDesk, "desk")).status, 403, "the old key does not open the new project");
  assert.equal((await call(onlyDesk, "keep")).status, 403, "and an emptied list opens no other project either");
  assert.equal((await call(both, "desk")).status, 403);
  assert.equal((await call(both, "keep")).status, 200, "a key's other project is untouched");
  assert.equal((await call(everything, "desk")).status, 200, "a key for every project still opens it");
});

test("a rename carries keys and members to the new name", async () => {
  mkWorkspace("lab");
  const { record } = await createApiKey(TENANT, "lab key", owner.email, undefined, "editor", ["lab", "keep"]);
  await U.setMemberScope(TENANT, ana.id, ["lab"], owner.id);
  await retargetKeyWorkspaces(TENANT, "lab", "lab2");
  await U.retargetMemberWorkspaces(TENANT, "lab", "lab2");
  assert.deepEqual((await keyScope(record.id))?.workspaces, ["lab2", "keep"]);
  assert.deepEqual(await workspacesOf(ana.id), ["lab2"]);
  const all = (await listApiKeys(TENANT)).find((k) => k.label === "all")!;
  assert.equal(all.workspaces ?? null, null, "a key for every project is never narrowed");
});
