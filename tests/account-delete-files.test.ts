// Deleting an account without a database (FOL-574): keys.json and users.json are at the data root, outside
// the account's folder, and the delete runs in a process of its own. Its keys must stop working, a key for
// one of its people must not be minted after it, and the web server's own writes (a key's last use) must
// not put back what the delete removed.
//
//   node --import ./tests/register.mjs --test tests/account-delete-files.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-account-delete-files-"));
process.env.FOLDRUN_DATA = root;
delete process.env.FOLDRUN_DATABASE_URL;

const keysFile = path.join(root, "keys.json");
const ids = () => (JSON.parse(fs.readFileSync(keysFile, "utf8")) as Array<{ id: string; tenant: string }>).map((k) => `${k.tenant}/${k.id}`);

test("no database: a deleted account's keys are refused, and its name is not given again", async () => {
  const { createApiKey, apiKeyFor } = await import("../server/auth.ts");
  const { deleteTenant } = await import("@/platform/tenant-delete.ts");
  fs.mkdirSync(path.join(root, "gone"), { recursive: true });
  const { key } = await createApiKey("gone", "ci", undefined, undefined, "editor");
  const { key: otherKey } = await createApiKey("stays", "ci", undefined, undefined, "editor");
  assert.equal((await apiKeyFor(key))?.tenant, "gone");

  await deleteTenant("gone", { confirm: "gone", by: "test" });
  assert.equal(await apiKeyFor(key), null, "refused after the delete");
  assert.equal((await apiKeyFor(otherKey))?.tenant, "stays", "another account's key still works");
  assert.ok(ids().every((k) => !k.startsWith("gone/")), "nothing of its keys is left in keys.json");

  // Its name is retired: no key and no account is made under it again (Codex, FOL-574).
  await assert.rejects(() => createApiKey("gone", "ci", undefined, undefined, "editor"), (err: Error & { status?: number }) => err.status === 409);
  assert.equal(await apiKeyFor(key), null);
});

test("no database: a key for a person of a deleted account is refused once the delete has run", async () => {
  const { createApiKey } = await import("../server/auth.ts");
  const { deleteTenant } = await import("@/platform/tenant-delete.ts");
  fs.mkdirSync(path.join(root, "team"), { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(root, "users.json"),
    JSON.stringify([{ id: "p1", tenant: "team", email: "p1@x.test", createdAt: at, owner: true, role: "owner", emailVerifiedAt: at, hash: "h", salt: "s" }]),
  );
  // Before: their key is minted.
  await createApiKey("team", "laptop", "p1@x.test", undefined, "editor", null, { personBound: {} });
  await deleteTenant("team", { confirm: "team", by: "test" });
  await assert.rejects(
    () => createApiKey("team", "laptop", "p1@x.test", undefined, "editor", null, { personBound: {} }),
    { status: 403, message: "that person is not a member of this organization" },
    "the delete removed them under the lock the mint takes",
  );
  assert.ok(ids().every((k) => !k.startsWith("team/")));
});

test("a key minted by a key that names no person is refused once that key's account is deleted (Codex, FOL-574)", async () => {
  const { createApiKey } = await import("../server/auth.ts");
  const { deleteTenant } = await import("@/platform/tenant-delete.ts");
  fs.mkdirSync(path.join(root, "bykey"), { recursive: true });
  const { record } = await createApiKey("bykey", "ci", undefined, undefined, "admin");
  // What the keys route passes for a `key:<label>` caller: no person, the key it came with.
  const asKey = { personBound: { credential: { key: record.id }, permission: "keys:manage" as const } };
  await createApiKey("bykey", "child", "key:ci", undefined, "editor", null, asKey);
  await deleteTenant("bykey", { confirm: "bykey", by: "test" });
  await assert.rejects(() => createApiKey("bykey", "child", "key:ci", undefined, "editor", null, asKey), (err: Error & { status?: number }) => err.status === 409);
  assert.ok(ids().every((k) => !k.startsWith("bykey/")), "nothing minted for it after the delete");
});

test("no database: a sign-up cannot take a deleted account's name", async () => {
  const { createUser } = await import("../server/users.ts");
  const prev = process.env.FOLDRUN_OPEN_SIGNUP;
  process.env.FOLDRUN_OPEN_SIGNUP = "1"; // open, so a refusal is about the name
  try {
    await assert.rejects(() => createUser("new@x.test", "a long enough password 1!", "gone", { request: "free" } as never), /that organization name is taken/);
    await createUser("new2@x.test", "a long enough password 1!", "fresh", { request: "free" } as never); // and open it is
  } finally {
    if (prev === undefined) delete process.env.FOLDRUN_OPEN_SIGNUP;
    else process.env.FOLDRUN_OPEN_SIGNUP = prev;
  }
});

test("an install's own folder is never an account: no setup key and no sign-up for it", async () => {
  const { createApiKey } = await import("../server/auth.ts");
  await assert.rejects(() => createApiKey("operator", "setup", undefined, undefined, "admin", null, { setup: true }), (err: Error & { status?: number }) => err.status === 409);
  const { createUser } = await import("../server/users.ts");
  const prev = process.env.FOLDRUN_OPEN_SIGNUP;
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  try {
    await assert.rejects(() => createUser("st@x.test", "a long enough password 1!", "status", { request: "free" } as never), /that organization name is taken/);
  } finally {
    if (prev === undefined) delete process.env.FOLDRUN_OPEN_SIGNUP;
    else process.env.FOLDRUN_OPEN_SIGNUP = prev;
  }
});

test("no database: a machine client registered after its account was deleted puts nothing back (Codex, FOL-574)", async () => {
  const { registerMachineClient } = await import("../server/mcp-oauth.ts");
  const { deleteTenant } = await import("@/platform/tenant-delete.ts");
  fs.mkdirSync(path.join(root, "bots"), { recursive: true });
  const input = { tenant: "bots", userId: "u", stay: null, email: "b@x.test", origin: "http://localhost:3900", name: "ci bot", role: "editor" as const, workspaces: null, readOnly: true, auth: "client_secret_basic" as const };
  await registerMachineClient(input); // works while the account is there
  await deleteTenant("bots", { confirm: "bots", by: "test" });
  await assert.rejects(() => registerMachineClient(input), (err: Error & { status?: number }) => err.status === 404);
  assert.ok(!fs.existsSync(path.join(root, "bots")), "its folder is not made again");
  const clients = fs.existsSync(path.join(root, ".mcp-oauth-clients.json")) ? JSON.parse(fs.readFileSync(path.join(root, ".mcp-oauth-clients.json"), "utf8")) : {};
  assert.ok(Object.values(clients).every((c) => (c as { tenant?: string }).tenant !== "bots"), "no client of it left or put back");
});

test("no database: once an account was deleted, the install stays set up with no person left: no setup door (Codex, FOL-574)", async () => {
  const { hasUsers } = await import("../server/users.ts");
  fs.writeFileSync(path.join(root, "users.json"), "[]");
  assert.equal(await hasUsers(), true, "a deleted account's name is on record, so the first-sign-up door and the setup key mint stay shut");
});

test("no database: a mint the setup door let in is refused once someone has signed up (Codex, FOL-574)", async () => {
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-setup-mint-"));
  const prev = process.env.FOLDRUN_DATA;
  process.env.FOLDRUN_DATA = fresh;
  try {
    const { createApiKey } = await import("../server/auth.ts");
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(fresh, "users.json"), JSON.stringify([{ id: "f1", tenant: "first", email: "f@x.test", createdAt: at, owner: true, role: "owner", emailVerifiedAt: at, hash: "h", salt: "s" }]));
    await assert.rejects(() => createApiKey("first", "setup", undefined, undefined, "admin", null, { setup: true }), (err: Error & { status?: number }) => err.status === 409);
    assert.ok(!fs.existsSync(path.join(fresh, "keys.json")), "no key written");
    fs.writeFileSync(path.join(fresh, "users.json"), "[]");
    await createApiKey("first", "setup", undefined, undefined, "admin", null, { setup: true }); // a fresh install's door is open
  } finally {
    process.env.FOLDRUN_DATA = prev;
    fs.rmSync(fresh, { recursive: true, force: true });
  }
});
