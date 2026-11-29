// Deleting an account ends its API keys, through the same lookup every request makes (FOL-490, FOL-572).
// Before, a deleted account's key still answered 200 (seen on dev, 29 Nov 2026), and a later account given
// the same name would have been opened by it.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/account-delete-keys-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-account-delete-keys-"));
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

// The lookup may answer from this process's key cache; the delete's announcement drops the entry on
// commit. Asked a few times so a notification on its way is not read as a live key.
async function refused(apiKeyFor: (k: string) => Promise<unknown>, key: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if ((await apiKeyFor(key)) === null) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

test("a deleted account's keys are refused by the request lookup, and stay refused when the name is given again", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { createApiKey, apiKeyFor } = await import("../server/auth.ts");
  const { deleteTenant } = await import("@/platform/tenant-delete.ts");
  const tenant = `accdel${Date.now()}`;
  const other = `${tenant}x`;
  const { key } = await createApiKey(tenant, "ci", undefined, undefined, "editor");
  const { key: otherKey } = await createApiKey(other, "ci", undefined, undefined, "editor");
  assert.equal((await apiKeyFor(key))?.tenant, tenant, "live before the delete (and now in this process's cache)");

  await deleteTenant(tenant, { confirm: tenant, by: "test" });
  assert.ok(await refused(apiKeyFor, key), "refused after the delete");
  assert.equal((await apiKeyFor(otherKey))?.tenant, other, "another account's key still works");

  // The same name, a new account: the old key opens nothing, the new one works.
  const { key: fresh } = await createApiKey(tenant, "ci", undefined, undefined, "editor");
  assert.equal((await apiKeyFor(fresh))?.tenant, tenant);
  assert.equal(await apiKeyFor(key), null, "the old key does not open the new account of the same name");
});
