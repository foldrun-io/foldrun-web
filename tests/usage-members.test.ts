// GET /v1/organization/usage/members (FOL-596): an owner or admin sees every member's spend and what is unattributed;
// anyone else only their own line.
//
//   node --import ./tests/register.mjs --test tests/usage-members.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-usage-members-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { createApiKey } = await import("../server/auth.ts");
const { createUser } = await import("../server/users.ts");
const { append } = await import("@/platform/ledger");
const route = await import("../app/v1/organization/usage/members/route.ts");

const tenant = "members-co";
const owner = await createUser("owner@members.test", "a long and unusual passphrase 42!", tenant, { request: "free" });
const now = new Date().toISOString();
await append(tenant, { t: now, kind: "adjustment", reason: "usage", usd: -2, payer: owner.id, key: "m1" } as never);
await append(tenant, { t: now, kind: "adjustment", reason: "usage", usd: -5, payer: "someone-else", key: "m2" } as never);
await append(tenant, { t: now, kind: "adjustment", reason: "usage", usd: -1, key: "m3" } as never);

const key = async (role: "viewer" | "admin", workspaces: string[] | null = null) => (await createApiKey(tenant, "k", owner.email, undefined, role, workspaces)).key;
const get = (k: string | null) => route.GET(new NextRequest("http://localhost/v1/organization/usage/members", { headers: k ? { authorization: `Bearer ${k}` } : {} }));

test("no key is refused", async () => {
  assert.equal((await get(null)).status, 401);
});

test("an admin with every project sees the team and the unattributed line", async () => {
  const r = await get(await key("admin"));
  assert.equal(r.status, 200, await r.clone().text());
  const b = (await r.json()) as { scope: string; members: { member: string | null; usd: number }[] };
  assert.equal(b.scope, "organization");
  assert.deepEqual(b.members.map((m) => [m.member, m.usd]), [["someone-else", 5], [owner.id, 2], [null, 1]]);
});

test("a viewer sees only their own line", async () => {
  const r = await get(await key("viewer"));
  assert.equal(r.status, 200, await r.clone().text());
  const b = (await r.json()) as { scope: string; members: { member: string | null; usd: number }[] };
  assert.equal(b.scope, "own");
  assert.ok(b.members.every((m) => m.member === owner.id), JSON.stringify(b.members));
});
