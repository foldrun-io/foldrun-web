import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import { takeTurnsOnLiveDb } from "../../foldrun-platform/tests/live-db-lock.ts";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
takeTurnsOnLiveDb(url);

test("Postgres resumes provisioning, replays committed keys and restore requests, and fences writes during deletion", { skip: !url && "set FOLDRUN_TEST_DATABASE_URL" }, async t => {
  const endpoint = new URL(url!);
  process.env.FOLDRUN_DATABASE_PASSWORD = endpoint.password;
  endpoint.password = "";
  process.env.FOLDRUN_DATABASE_URL = endpoint.toString();
  process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "organization-atomicity-"));
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
  process.env.FOLDRUN_RUN_ISOLATION = "container";
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
  const { migrate, ormRequired } = await import("@/platform/db.ts");
  const { eq, schema } = await import("@/platform/orm");
  await migrate();
  const db = ormRequired();
  const tenant = "atomic-" + crypto.randomBytes(6).toString("hex");
  const email = tenant + "@example.test";
  const users = await import("../server/users.ts");
  const { beginCliLogin, decideCliLogin, pollCliLogin, acknowledgeCliLogin } = await import("../server/cli-login.ts");
  const { createApiKey, listApiKeys } = await import("../server/auth.ts");
  const { recordRestore, pendingRestoreNotices, claimRestoreNotice } = await import("../server/restore-notices.ts");
  const { requestReceipts } = await import("../server/idempotency.ts");
  const { domainMutation } = await import("../server/domain-receipt.ts");
  const home = path.join(process.env.FOLDRUN_DATA, tenant, "workspaces");
  const mkdir = fs.mkdirSync;
  const hook = t.mock.method(fs, "mkdirSync", (...args: Parameters<typeof mkdir>) => {
    if (args[0] === home) throw Error("interrupted provisioning");
    return Reflect.apply(mkdir, fs, args);
  });
  await assert.rejects(users.createUser(email, "an unusual fixture password 42!", tenant, { request: "free" }), /interrupted provisioning/);
  hook.mock.restore();
  const owner = await users.ownerOf(tenant);
  assert.ok(owner);
  await users.setEmailVerified(owner.id);
  await users.resumeSignupProvisioning();
  assert.ok(fs.existsSync(home));
  // Every Organization has its repository from signup on (owner, 22 Dec 2026).
  assert.equal((await db.select().from(schema.organizationRepos).where(eq(schema.organizationRepos.tenant, tenant))).length, 1);

  const login = await beginCliLogin("fixture");
  const person = { tenant, email, role: "owner" as const, workspaces: null };
  const before = (await listApiKeys(tenant)).length;
  const decisions = await Promise.all([1, 2].map(() => decideCliLogin(login.code, "approve", person)));
  assert.deepEqual(decisions.sort(), ["approved", "not-found"]);
  const first = await pollCliLogin(login.id, "device", true);
  assert.ok(first.status === "approved");
  assert.deepEqual(await pollCliLogin(login.id, "device", true), first);
  assert.equal((await listApiKeys(tenant)).length, before + 1);
  await db.update(schema.cliLogins).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.cliLogins.id, login.id));
  await (await import("../server/cli-login.ts")).sweepExpiredCliGrants();
  await acknowledgeCliLogin(login.id, first.grant.key);
  await assert.rejects(acknowledgeCliLogin(login.id, first.grant.key), { status: 409 });
  assert.equal((await pollCliLogin(login.id, "device", true)).status, "expired");

  const req = new Request("https://example.test/request");
  requestReceipts.set(req, { id: crypto.randomBytes(20).toString("hex"), fp: "fixture" });
  const mint = (fail: boolean) => domainMutation(req, tenant, async mutation => {
    const { record } = await createApiKey(tenant, "receipt", undefined, undefined, "admin", null, mutation);
    if (fail) throw Error("before receipt");
    return record.id;
  }, id => id);
  await assert.rejects(mint(true), /before receipt/);
  assert.equal((await listApiKeys(tenant)).length, before + 1);
  const [a, b] = await Promise.all([mint(false), mint(false)]);
  assert.equal(a.value, b.value);
  assert.notEqual(a.replay, b.replay);
  assert.equal((await listApiKeys(tenant)).length, before + 2);

  requestReceipts.set(req, { id: crypto.randomBytes(20).toString("hex"), fp: "restore" });
  const restore = () => recordRestore(req, { tenant, workspace: null, target: "yesterday", backupId: null, what: "runs", note: null, by: email });
  const restored = await restore();
  assert.equal((await restore()).value.id, restored.value.id);
  const claims = await Promise.all([claimRestoreNotice(restored.value), claimRestoreNotice(restored.value)]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal((await pendingRestoreNotices()).filter(r => r.tenant === tenant).length, 1);
  assert.equal((await db.select().from(schema.restoreRequests).where(eq(schema.restoreRequests.tenant, tenant))).length, 1);

  await db.insert(schema.organizationDeletions).values({ tenant, actor: email, phase: "cleanup" });
  requestReceipts.set(req, { id: crypto.randomBytes(20).toString("hex"), fp: "another restore" });
  await assert.rejects(restore(), (err: Error & { cause?: { code?: string } }) => err.cause?.code === "FR410");
  await db.delete(schema.organizationDeletions).where(eq(schema.organizationDeletions.tenant, tenant));
  await db.delete(schema.restoreRequests).where(eq(schema.restoreRequests.tenant, tenant));
  await (await import("@/platform/tenant-delete")).deleteTenant(tenant, { confirm: tenant, by: "test" });

  // A delete that stopped after the people and files were gone: the name is
  // taken like any other, not a database error, and is offered to nobody.
  const wanted = "half-" + crypto.randomBytes(6).toString("hex"), half = wanted + "-2", other = "someone@example.test";
  await db.insert(schema.organizationDeletions).values({ tenant: half, actor: email, phase: "cleanup" });
  await assert.rejects(users.createUser(other, "an unusual fixture password 42!", half, { request: "free" }), /^Error: that organization name is taken$/);
  assert.notEqual(await users.freeAccountNameFor(wanted, other), half);
  await db.delete(schema.organizationDeletions).where(eq(schema.organizationDeletions.tenant, half));
  assert.equal(await users.freeAccountNameFor(wanted, other), half, "free once the delete is done");
  fs.rmSync(process.env.FOLDRUN_DATA, { recursive: true, force: true });
});
