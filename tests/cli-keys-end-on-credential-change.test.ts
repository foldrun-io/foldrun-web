// A password reset, a password change and turning on the second factor each
// end the person's `foldrun login` keys (FOL-237): a key a stolen session
// approved renews itself and would outlive all three. Keys made by hand (CI,
// an app) and other people's login keys are left alone, and turning the
// factor off ends nothing. The apps they connected (OAuth grants) go with
// the same three changes.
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

test("the apps a person connected end with the same changes; another person's stay", async () => {
  const { registerMachineClient, listGrants } = await import("../server/mcp-oauth.ts");
  const connect = async (userId: string, email: string) =>
    (await registerMachineClient({ tenant, userId, stay: null, email, origin: "https://app.example.test", name: "job", role: "viewer", workspaces: null, readOnly: true, auth: "client_secret_post" })).grant;
  const standing = async (id: string) => !(await listGrants(tenant, { all: true })).find((g) => g.id === id)?.revokedAt;
  const theirs = await connect(other.id, other.email);

  const a = await connect(owner.id, owner.email);
  await changePassword(owner.id, "a third long and unusual passphrase 44!", "a fourth long and unusual passphrase 45!");
  assert.equal(await standing(a), false, "a password change ends their connected apps");
  assert.equal(await standing(theirs), true, "another person's app stays");

  const b = await connect(owner.id, owner.email);
  await setMfa(owner.id, null);
  assert.equal(await standing(b), true, "turning the factor off ends nothing");
  await setMfa(owner.id, { secret: "JBSWY3DPEHPK3PXP", backupHashes: ["a", "b"] });
  assert.equal(await standing(b), false, "turning it on does");

  const c = await connect(owner.id, owner.email);
  const me = (await findUserById(owner.id))!;
  assert.ok(await redeemReset({ u: me.id, h: hashFingerprint(me.hash), e: me.email, g: String(me.recoveryGen ?? 0) }, "a fifth long and unusual passphrase 46!"));
  assert.equal(await standing(c), false, "a password reset does");
  assert.equal(await standing(theirs), true);
});

test("a key a login key minted — and one that key minted — ends with the same changes; a key made by hand does not (FOL-237)", async () => {
  const { NextRequest } = await import("next/server");
  const keysRoute = await import("../app/v1/keys/route.ts");
  const mint = async (bearer: string, label: string, role: string) => {
    const res = await keysRoute.POST(new NextRequest("http://x/v1/keys", { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify({ label, role }) }));
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as { key: string; id: string };
  };
  const me = (await findUserById(owner.id))!;
  const cli = await createApiKey(tenant, "cli · desk", me.email, undefined, "admin", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) });
  const child = await mint(cli.key, "made by the login key", "admin");
  const grandchild = await mint(child.key, "made by that key", "editor");
  const byHand = await manual();
  const origins = Object.fromEntries((await listApiKeys(tenant)).map((k) => [k.id, k.origin ?? null]));
  assert.equal(origins[child.id], "cli-minted");
  assert.equal(origins[grandchild.id], "cli-minted", "the mark follows a descendant");
  assert.equal(origins[byHand.record.id], null, "a key made by hand carries no mark");

  const rotated = await (await import("../app/v1/keys/[id]/rotate/route.ts")).POST(
    new NextRequest(`http://x/v1/keys/${grandchild.id}/rotate`, { method: "POST", headers: { authorization: `Bearer ${child.key}`, "content-type": "application/json" }, body: "{}" }),
    { params: Promise.resolve({ id: grandchild.id }) },
  );
  assert.equal(rotated.status, 200, await rotated.clone().text());
  const next = ((await rotated.json()) as { id: string }).id;
  assert.equal((await listApiKeys(tenant)).find((k) => k.id === next)?.origin, "cli-minted", "a rotation keeps the mark");

  const { cliKeysEnded } = await changePassword(owner.id, "a fifth long and unusual passphrase 46!", "a sixth long and unusual passphrase 47!");
  assert.deepEqual(new Set(cliKeysEnded), new Set([cli.record.id, child.id, next]), "the login key, what it made and what that made");
  assert.equal(await live(child.id), false);
  assert.equal(await live(next), false);
  assert.equal(await live(byHand.record.id), true, "a key made by hand stays");
});
