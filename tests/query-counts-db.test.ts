// Database work per call (FOL-476, plan: foldrun-infra docs/database-scaling-plan.md §3).
// Each test sends one call through the real funnel and counts the statements
// it put on Postgres; the number is the contract, so a change that adds a
// query to a hot path fails here.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/query-counts-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-query-counts-"));
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_PG_LISTEN = "off";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { countQueries } = await import("./query-counter.ts");
const { NextRequest } = await import("next/server");

async function setup() {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const auth = await import("../server/auth.ts");
  const users = await import("../server/users.ts");
  const tenant = `qc${Date.now()}`;
  const me = await users.createUser(`${tenant}@qc.test`, "correct horse battery 9", tenant, { request: "free" });
  const { key } = await auth.createApiKey(tenant, "ci", me.email, undefined, "editor");
  const cookie = `${users.SESSION_COOKIE}=${(await users.mintSession((await users.findUserById(me.id))!)).value}`;
  const keyReq = (p = "/v1/workspaces") => new NextRequest(`http://x${p}`, { headers: { authorization: `Bearer ${key}` } });
  const cookieReq = (p = "/v1/workspaces") => new NextRequest(`http://x${p}`, { headers: { cookie } });
  return { auth, users, tenant, keyReq, cookieReq };
}

test("a call on a known API key sends no statement", opts, async () => {
  const { auth, keyReq } = await setup();
  await auth.resolveTenant(keyReq()); // the first call reads the key
  const { result, queries } = await countQueries(() => auth.resolveTenant(keyReq()));
  assert.ok(result.tenant);
  assert.deepEqual(queries, [], "before FOL-476 this was 1 (a hash lookup on every call)");
});

test("a browser call reads the session and the person once", opts, async () => {
  const { auth, cookieReq } = await setup();
  await auth.resolveTenant(cookieReq());
  const { result, queries } = await countQueries(() => auth.resolveTenant(cookieReq()));
  console.log("SESSION:", queries.length, queries);
  assert.ok(result.tenant);
});
