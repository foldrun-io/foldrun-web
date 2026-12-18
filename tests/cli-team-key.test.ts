// A sign-in for another team from this machine's own (FOL-689): POST /v1/cli/organization.
// File mode.
//
//   node --import ./tests/register.mjs --test tests/cli-team-key.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-team-key-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RESEND_API_KEY = "re_test";
process.env.FOLDRUN_CLI_CROSS_TEAM = "1";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_TRUST_PROXY;

const U = await import("../server/users.ts");
const { createApiKey, listApiKeys, revokeApiKey } = await import("../server/auth.ts");
const { saveWorkspace, templateFiles } = await import("@/lib/store.ts");
const route = await import("../app/v1/cli/organization/route.ts");
const meRoute = await import("../app/v1/me/route.ts");

const PW = "a long and unusual passphrase 42!";
const BASE = "http://localhost:3900";

// ana owns ana-co; bo owns shop and invited ana as an editor of one project.
const ana = await U.createUser("ana@teamkey.test", PW, "ana-co", { request: "free" });
const bo = await U.createUser("bo@teamkey.test", PW, "shop", { request: "free" });
const cy = await U.createUser("cy@teamkey.test", PW, "cy-co", { request: "free" });
for (const u of [ana, bo, cy]) await U.setEmailVerified(u.id);
saveWorkspace("shop", "desk", templateFiles("home"));
saveWorkspace("shop", "vault", templateFiles("home"));
const token = (await U.mintInvite("shop", "editor", { email: ana.email, workspaces: ["desk"], by: bo })).token;
await U.joinAccount(token, ana.id);

const cliKey = async (tenant: string, email: string, user: string, opts: { origin?: "cli-login"; days?: number } = { origin: "cli-login" }) =>
  createApiKey(tenant, "cli · laptop", email, undefined, "admin", null, {
    ...(opts.origin ? { origin: opts.origin } : {}),
    expiresAt: new Date(Date.now() + (opts.days ?? 90) * 86_400_000),
    personBound: { credential: { user } as never },
  });
const post = (key: string, body: unknown) =>
  route.POST(new NextRequest(`${BASE}/v1/cli/organization`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
const me = async (key: string) => (await meRoute.GET(new NextRequest(`${BASE}/v1/me`, { headers: { authorization: `Bearer ${key}` } }))).json() as Promise<{ organization: string; role: string; workspaces: string[] | null }>;

test("a person's own sign-in gets one for another team they are in, at their standing there", async () => {
  const { key, record } = await cliKey("ana-co", ana.email, ana.id, { origin: "cli-login", days: 10 });
  const r = await post(key, { organization: "shop", hostname: "ana-mac" });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(r.headers.get("cache-control"), "no-store");
  const got = (await r.json()) as { key: string; organization: string; role: string; workspaces: string[] | null; expiresAt: string };
  assert.equal(got.organization, "shop");
  assert.equal(got.role, "editor", "shop's invite, not ana-co's ownership");
  assert.deepEqual(got.workspaces, ["desk"]);
  assert.ok(Date.parse(got.expiresAt) <= Date.parse(record.expiresAt!), "starts with no more time than the asking key has left");
  const there = await me(got.key);
  assert.equal(there.organization, "shop");
  assert.equal(there.role, "editor");
  const minted = (await listApiKeys("shop")).find((k) => k.label.includes("ana-mac"));
  assert.equal(minted?.origin, "cli-login", "it is that person's sign-in there");
  assert.match(minted!.label, /from ana-co/);
});

test("refused: a team they are not in, their own team, a key made by hand, a revoked key", async () => {
  const { key, record } = await cliKey("ana-co", ana.email, ana.id);
  const notIn = await post(key, { organization: "cy-co" });
  assert.equal(notIn.status, 404);
  const none = await post(key, { organization: "no-such-team" });
  assert.equal(none.status, 404, "one answer for not in and not there");
  assert.equal((await none.json()).error, (await (await post(key, { organization: "cy-co" })).json()).error);
  assert.equal((await post(key, { organization: "ana-co" })).status, 400);
  assert.equal((await post(key, { organization: "../x" })).status, 400);

  const byHand = await cliKey("ana-co", ana.email, ana.id, {});
  assert.equal((await post(byHand.key, { organization: "shop" })).status, 401);

  await revokeApiKey("ana-co", record.id);
  assert.equal((await post(key, { organization: "shop" })).status, 401);
});

test("the asking key must still stand under the lock: one revoked mid-way mints nothing", async () => {
  const { record } = await cliKey("ana-co", ana.email, ana.id);
  const { mintTeamKey } = await import("../server/cli-login.ts");
  // As if the request was authorized, then the key revoked before the mint.
  const before = (await listApiKeys("shop")).length;
  await revokeApiKey("ana-co", record.id);
  await assert.rejects(mintTeamKey({ tenant: "ana-co", keyId: record.id, userId: ana.id, email: ana.email }, "shop", "x"), /no longer stands|sign in again/);
  assert.equal((await listApiKeys("shop")).length, before);
});

test("removed from the organization: no key, and the ones already minted end with the removal", async () => {
  const { key } = await cliKey("ana-co", ana.email, ana.id);
  const got = (await (await post(key, { organization: "shop" })).json()) as { key: string };
  assert.equal((await me(got.key)).organization, "shop");
  await U.removeMember("shop", ana.id, bo.id);
  const r = await me(got.key);
  assert.notEqual((r as { organization?: string }).organization, "shop", "the shop key no longer opens shop");
  assert.equal((await post(key, { organization: "shop" })).status, 404);
});

test("a password change ends the sign-ins in every team", async () => {
  const token2 = (await U.mintInvite("cy-co", "viewer", { email: ana.email, workspaces: null, by: cy })).token;
  await U.joinAccount(token2, ana.id);
  const { key } = await cliKey("ana-co", ana.email, ana.id);
  const got = (await (await post(key, { organization: "cy-co" })).json()) as { key: string };
  assert.equal((await me(got.key)).organization, "cy-co");
  await U.changePassword(ana.id, PW, PW + " and more");
  assert.notEqual(((await me(got.key)) as { organization?: string }).organization, "cy-co");
});

test("under the people lock: another team's key stands only while live, a sign-in, and its maker still a member there", async () => {
  const mint = (credential: unknown) =>
    createApiKey("shop2", "cli · x", ana.email, undefined, "editor", null, { origin: "cli-login", personBound: { credential: credential as never } });
  const dee = await U.createUser("dee@teamkey.test", PW, "shop2", { request: "free" });
  await U.setEmailVerified(dee.id);
  await U.joinAccount((await U.mintInvite("shop2", "editor", { email: ana.email, workspaces: null, by: dee })).token, ana.id);
  const live = await cliKey("ana-co", ana.email, ana.id);
  await mint({ key: live.record.id, keyTenant: "ana-co", user: ana.id }); // stands
  const byHand = await cliKey("ana-co", ana.email, ana.id, {});
  await assert.rejects(mint({ key: byHand.record.id, keyTenant: "ana-co", user: ana.id }), /no longer stands/, "not a sign-in");
  await assert.rejects(mint({ key: live.record.id, keyTenant: "ana-co", user: dee.id }), /no longer stands|not a member of this organization/, "another person");
  await revokeApiKey("ana-co", live.record.id);
  await assert.rejects(mint({ key: live.record.id, keyTenant: "ana-co", user: ana.id }), /no longer stands/, "revoked");
});

test("off by default: one sign-in cannot mint into another team without the switch (FOL-689 gate)", async () => {
  const { key } = await cliKey("ana-co", ana.email, ana.id);
  const before = (await listApiKeys("shop")).length;
  delete process.env.FOLDRUN_CLI_CROSS_TEAM;
  try {
    const r = await post(key, { organization: "shop", hostname: "stolen" });
    assert.equal(r.status, 403, await r.clone().text());
    assert.match((await r.json()).error, /foldrun login/);
    assert.equal((await listApiKeys("shop")).length, before, "nothing was minted");
    // Same-team use is not touched: the key still reads its own team.
    assert.equal((await me(key)).organization, "ana-co");
  } finally {
    process.env.FOLDRUN_CLI_CROSS_TEAM = "1";
  }
});
