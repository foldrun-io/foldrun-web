// A password reset, a password change and turning on the second factor each
// end the person's `foldrun login` keys (FOL-237): a key a stolen session
// approved renews itself and would outlive all three. Keys made by hand (CI,
// an app) and other people's login keys are left alone, and turning the
// factor off ends nothing.
//
//   node --import ./tests/register.mjs --test tests/cli-keys-end-on-credential-change.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-cli-keys-end-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { createApiKey, listApiKeys } = await import("../server/auth.ts");
const { createUser, changePassword, setMfa, redeemReset, findUserById } = await import("../server/users.ts");
const { hashFingerprint } = await import("../server/auth-tokens.ts");

const PW = "a long and unusual passphrase 42!";
const NEXT = "another long and unusual passphrase 43!";
const tenant = "keys-end-co";
const owner = await createUser("owner@keys-end.test", PW, tenant, { request: "free" });
const other = await createUser("editor@keys-end.test", PW, tenant, { joining: true, role: "editor" });

const login = (email: string) =>
  createApiKey(tenant, "cli · laptop", email, undefined, "admin", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) });
const manual = () => createApiKey(tenant, "ci", owner.email, undefined, "admin", null);
const live = async (id: string) => !(await listApiKeys(tenant)).find((k) => k.id === id)?.revokedAt;

async function setup() {
  const cli = await login(owner.email);
  const theirs = await login(other.email);
  const ci = await manual();
  return { cli: cli.record.id, theirs: theirs.record.id, ci: ci.record.id };
}

test("a password change ends the person's login keys only", async () => {
  const k = await setup();
  const { cliKeysEnded } = await changePassword(owner.id, PW, NEXT);
  assert.deepEqual(cliKeysEnded, [k.cli]);
  assert.equal(await live(k.cli), false);
  assert.equal(await live(k.ci), true, "a key made by hand stays");
  assert.equal(await live(k.theirs), true, "another person's login key stays");
});

test("turning the second factor on ends them; turning it off does not", async () => {
  const k = await setup();
  assert.deepEqual((await setMfa(owner.id, null)).cliKeysEnded, []);
  assert.equal(await live(k.cli), true);
  const { cliKeysEnded } = await setMfa(owner.id, { secret: "JBSWY3DPEHPK3PXP", backupHashes: ["a", "b"] });
  assert.deepEqual(cliKeysEnded, [k.cli]);
  assert.equal(await live(k.cli), false);
  assert.equal(await live(k.ci), true);
  assert.equal(await live(k.theirs), true);
});

test("a password reset ends them", async () => {
  const k = await setup();
  const me = (await findUserById(owner.id))!;
  const done = await redeemReset({ u: me.id, h: hashFingerprint(me.hash), e: me.email, g: String(me.recoveryGen ?? 0) }, "a third long and unusual passphrase 44!");
  assert.ok(done, "the reset went through");
  assert.equal(await live(k.cli), false);
  assert.equal(await live(k.ci), true);
  assert.equal(await live(k.theirs), true);
});
