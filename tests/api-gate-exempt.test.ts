// The rate limit must not stand between a person and signing out, or a
// monitor and the health check: those routes are neither counted nor
// refused, even when the caller's (or the account's) bucket is empty.
//
//   node --import ./tests/register.mjs --test tests/api-gate-exempt.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-gate-exempt-"));
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_API_RATE_LIMIT;

const { createApiKey } = await import("../server/auth.ts");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { apiGate, resetApiGateCaches, TIERS, ACCOUNT_MULTIPLE } = await import("../server/api-limits.ts");

const req = (method: string, p: string, headers: Record<string, string>) => new NextRequest(`http://localhost:3900${p}`, { method, headers });

test("health, status and version answer a caller whose read bucket is empty", async () => {
  resetApiGateCaches();
  const { key } = await createApiKey("exempt-r", "ci", undefined, undefined, "editor");
  const auth = { authorization: `Bearer ${key}` };
  for (let i = 0; i < TIERS.none.read; i++) await apiGate(req("GET", "/v1/workspaces/w/runs", auth));
  assert.ok((await apiGate(req("GET", "/v1/workspaces/w/runs", auth))).refuse, "the bucket is empty");
  for (const p of ["/v1/healthz", "/v1/status", "/v1/status/history", "/v1/version"]) {
    assert.equal((await apiGate(req("GET", p, auth))).refuse, undefined, `${p} is not rate limited`);
  }
});

test("signing out works when the account's write bucket is spent", async () => {
  resetApiGateCaches();
  const tenant = "exempt-w";
  const user = await createUser("owner@exempt.test", "a long and unusual passphrase 42!", tenant, { request: "free" });
  const { value } = await mintSession(user);
  const cookie = { cookie: `${SESSION_COOKIE}=${value}` };
  const keys = await Promise.all(Array.from({ length: ACCOUNT_MULTIPLE }, (_, i) => createApiKey(tenant, `k${i}`, undefined, undefined, "editor")));
  for (const { key } of keys) for (let i = 0; i < TIERS.none.write; i++) await apiGate(req("POST", "/v1/keys", { authorization: `Bearer ${key}` }));
  assert.ok((await apiGate(req("POST", "/v1/workspaces/w/deploy", cookie))).refuse, "the account's writes are spent");
  assert.equal((await apiGate(req("POST", "/v1/auth/logout", cookie))).refuse, undefined, "sign-out is not refused");
});

test("plan limits' API rate (FOL-713 step 6, slice 5): the base times the plan's multiple; none, the size's tier as before", async () => {
  const { rateOf, limitsFor } = await import("../server/api-limits.ts");
  assert.deepEqual(rateOf("pro", 3), { read: TIERS.none.read * 3, write: TIERS.none.write * 3 });
  assert.deepEqual(rateOf("max", 10), { read: TIERS.none.read * 10, write: TIERS.none.write * 10 });
  assert.deepEqual(rateOf("pro", null), TIERS.pro, "limits off: the size's own tier");
  assert.deepEqual(rateOf("none", 1.5), { read: Math.floor(TIERS.none.read * 1.5), write: Math.floor(TIERS.none.write * 1.5) });
  const l = limitsFor("pro", 3);
  assert.equal(l.multiple, 3);
  assert.equal(l.perAccount.read, TIERS.none.read * 3 * ACCOUNT_MULTIPLE);
  assert.equal("multiple" in limitsFor("pro"), false, "added only while plan limits hold");
});
