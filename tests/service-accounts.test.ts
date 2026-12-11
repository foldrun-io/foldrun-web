// Service accounts (In/Out S2, FOL-787): a project's own identity for a
// partner's A2A keys. Managed by a person who manages the project (signed in
// or their own `foldrun login` key), never an API key made by hand; its keys
// outlive the person who issued them; disabling the account revokes them;
// they live at most 90 days.
//
//   node --import ./tests/register.mjs --test tests/service-accounts.test.ts
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun node --import … (the same, on Postgres)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-service-accounts-"));
process.env.FOLDRUN_DATA = DATA;
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_RUN_ISOLATION = "k8s"; // a second team on one install needs the sandbox its steps run in
process.env.FOLDRUN_OPEN_SIGNUP = "1"; // a shared database already has an account (CI): this one still opens
// With FOLDRUN_TEST_DATABASE_URL the same tests run against Postgres (row locks, the 0109 table).
const dbUrl = process.env.FOLDRUN_TEST_DATABASE_URL;
if (dbUrl) {
  const u = new URL(dbUrl);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://app.example.test";

const { NextRequest } = await import("next/server");
const { createApiKey, listApiKeys, revokeKeysBeyond, resolveA2aKey, keyStands } = await import("../server/auth.ts");
const U = await import("../server/users.ts");
type Req = InstanceType<typeof NextRequest>;
type Handler<P> = (req: Req, ctx: { params: Promise<P> }) => Promise<Response>;
const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (r: Req) => Promise<Response>; GET: (r: Req) => Promise<Response>; DELETE: (r: Req) => Promise<Response> };
const rotateRoute = (await import("../app/v1/keys/[id]/rotate/route.ts")) as { POST: Handler<{ id: string }> };
const saRoute = (await import("../app/v1/workspaces/[workspace]/service-accounts/route.ts")) as { GET: Handler<{ workspace: string }>; POST: Handler<{ workspace: string }> };
const oneRoute = (await import("../app/v1/workspaces/[workspace]/service-accounts/[id]/route.ts")) as { PATCH: Handler<{ workspace: string; id: string }>; DELETE: Handler<{ workspace: string; id: string }> };

if (dbUrl) await (await import("@/platform/db.ts")).migrate();
const tenant = dbUrl ? `sa${Date.now()}` : "sa-co";
const PW = "a long and unusual passphrase 42!";
const owner = await U.createUser(`owner@${tenant}.test`, PW, tenant, { request: "free" });
const ed = await U.createUser(`admin2@${tenant}.test`, PW, tenant, { joining: true, role: "admin" });
void ed;

for (const ws of ["desk", "other"]) {
  const dir = path.join(DATA, tenant, "workspaces", ws);
  fs.mkdirSync(path.join(dir, "agents/writer"), { recursive: true });
  fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${ws}\n---\n`);
  fs.writeFileSync(path.join(dir, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
  fs.writeFileSync(path.join(dir, "flows/leads.md"), "---\nname: leads\na2a:\n  publish: true\n---\n\n1. [[writer]] — find leads\n");
}

const cliKey = async (email: string) =>
  (await createApiKey(tenant, "cli · laptop", email, undefined, "admin", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000), personBound: {} })).key;
const ownerCli = await cliKey(owner.email);
const adminCli = await cliKey(`admin2@${tenant}.test`);
const handMade = (await createApiKey(tenant, "ci", owner.email, undefined, "admin", null)).key;

const H = (key: string) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" });
const B = "https://app.example.test";
async function call(p: Promise<Response>) {
  const r = await p;
  return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
const makeSa = (key: string, ws: string, name: string) =>
  call(saRoute.POST(new NextRequest(`${B}/v1/workspaces/${ws}/service-accounts`, { method: "POST", headers: H(key), body: JSON.stringify({ name }) }), { params: Promise.resolve({ workspace: ws }) }));
const listSa = (key: string, ws: string) => call(saRoute.GET(new NextRequest(`${B}/v1/workspaces/${ws}/service-accounts`, { headers: H(key) }), { params: Promise.resolve({ workspace: ws }) }));
const mint = (key: string, body: Record<string, unknown>) => call(keysRoute.POST(new NextRequest(`${B}/v1/keys`, { method: "POST", headers: H(key), body: JSON.stringify(body) })));
const a2a = (key: string) => resolveA2aKey({ headers: new Headers({ authorization: `Bearer ${key}` }) });

test("only a person who manages the project makes a service account", async () => {
  assert.equal((await makeSa(handMade, "desk", "partner")).status, 401, "an API key made by hand is refused");
  const made = await makeSa(ownerCli, "desk", "partner");
  assert.equal(made.status, 201);
  assert.match(made.body.serviceAccount.id, /^sa_/);
  assert.equal((await makeSa(ownerCli, "desk", "partner")).status, 409, "a name is once per project");
  assert.equal((await makeSa(ownerCli, "desk", "Bad Name")).status, 400);
  assert.equal((await listSa(handMade, "desk")).status, 401);
});

test("a service key outlives its issuer; disabling the account revokes it", async () => {
  const sa = (await makeSa(adminCli, "desk", "acme")).body.serviceAccount;
  const refused = await mint(handMade, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] });
  assert.equal(refused.status, 401, "only a person mints a service key");
  const other = await mint(adminCli, { serviceAccount: sa.id, workspace: "other", flows: ["leads"] });
  assert.equal(other.status, 404, "the account is of another project");
  const tooLong = await mint(adminCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"], expires: "365d" });
  assert.equal(tooLong.status, 400, "a service key lives at most 90 days");
  const m = await mint(adminCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const rec = (await listApiKeys(tenant)).find((k) => k.id === m.body.id)!;
  assert.equal(rec.a2a?.serviceAccount, sa.id);
  assert.ok(rec.a2a?.issuedById, "the issuer is kept by id");
  const days = (Date.parse(rec.expiresAt!) - Date.now()) / 86_400_000;
  assert.ok(days > 89 && days <= 90.01, `defaults to 90 days, got ${days}`);
  assert.equal((await a2a(m.body.key)).ok, true);

  // Not listed among the person's keys; not a person's credential.
  const mine = await call(keysRoute.GET(new NextRequest(`${B}/v1/keys`, { headers: H(ownerCli) })));
  assert.ok(!mine.body.keys.some((k: { id: string }) => k.id === rec.id));
  assert.equal(await keyStands(tenant, rec.id, `admin2@${tenant}.test`), false);
  assert.equal((await listSa(ownerCli, "desk")).body.serviceAccounts.find((s: { id: string }) => s.id === sa.id).keys.length, 1);

  // The issuer leaves: their keys end, the service key does not.
  await revokeKeysBeyond(tenant, `admin2@${tenant}.test`, null);
  assert.equal((await a2a(m.body.key)).ok, true, "the service key outlives its issuer");

  // Revoking or rotating it through the generic routes needs the project's manager, a person.
  const rev = await call(keysRoute.DELETE(new NextRequest(`${B}/v1/keys`, { method: "DELETE", headers: H(handMade), body: JSON.stringify({ id: rec.id }) })));
  assert.equal(rev.status, 401);
  const rot = await call(rotateRoute.POST(new NextRequest(`${B}/v1/keys/${rec.id}/rotate`, { method: "POST", headers: H(handMade), body: "{}" }), { params: Promise.resolve({ id: rec.id }) }));
  assert.equal(rot.status, 401);
  const rot2 = await call(rotateRoute.POST(new NextRequest(`${B}/v1/keys/${rec.id}/rotate`, { method: "POST", headers: H(ownerCli), body: "{}" }), { params: Promise.resolve({ id: rec.id }) }));
  assert.equal(rot2.status, 200, JSON.stringify(rot2.body));
  const next = (await listApiKeys(tenant)).find((k) => k.id === rot2.body.id)!;
  assert.equal(next.a2a?.serviceAccount, sa.id, "the rotated key keeps its account");

  // Disable: every key of the account ends at once, and no new one is made.
  const dis = await call(oneRoute.PATCH(new NextRequest(`${B}/v1/workspaces/desk/service-accounts/${sa.id}`, { method: "PATCH", headers: H(ownerCli), body: JSON.stringify({ disabled: true }) }), { params: Promise.resolve({ workspace: "desk", id: sa.id }) }));
  assert.equal(dis.status, 200);
  assert.equal((await a2a(rot2.body.key)).ok, false);
  assert.equal((await mint(ownerCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] })).status, 409);
  const del = await call(oneRoute.DELETE(new NextRequest(`${B}/v1/workspaces/desk/service-accounts/${sa.id}`, { method: "DELETE", headers: H(ownerCli) }), { params: Promise.resolve({ workspace: "desk", id: sa.id }) }));
  assert.equal(del.status, 200);
  assert.ok(!(await listSa(ownerCli, "desk")).body.serviceAccounts.some((s: { id: string }) => s.id === sa.id));
});

test("a service account on a non-A2A key is refused", async () => {
  const sa = (await makeSa(ownerCli, "desk", "ci-bot")).body.serviceAccount;
  assert.equal((await mint(ownerCli, { serviceAccount: sa.id, workspace: "desk", purpose: "gateway" })).status, 400);
  await assert.rejects(createApiKey(tenant, "x", owner.email, undefined, "viewer", ["other"], { a2a: { workspace: "other", flows: ["leads"], maxTasks: 10, serviceAccount: sa.id } }), /disabled, deleted or of another project/);
});

test("a service account is only made for a project that exists", async () => {
  assert.equal((await makeSa(ownerCli, "nope", "partner")).status, 404);
});

test("the listing marks a rotated key in its grace, so it is not rotated again", async () => {
  const sa = (await makeSa(ownerCli, "desk", "rot")).body.serviceAccount;
  const m = await mint(ownerCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] });
  const r = await call(rotateRoute.POST(new NextRequest(`${B}/v1/keys/${m.body.id}/rotate`, { method: "POST", headers: H(ownerCli), body: JSON.stringify({ grace: "1h" }) }), { params: Promise.resolve({ id: m.body.id }) }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const keys = (await listSa(ownerCli, "desk")).body.serviceAccounts.find((s: { id: string }) => s.id === sa.id).keys;
  assert.equal(keys.find((k: { id: string }) => k.id === m.body.id).replacedBy, r.body.id);
});

test("a project's rename moves its service accounts; its delete ends them and their keys, and a new project of the name starts with none", async () => {
  const wsRoute = (await import("../app/v1/workspaces/[workspace]/route.ts")) as { PATCH: Handler<{ workspace: string }>; DELETE: Handler<{ workspace: string }> };
  const dir = path.join(DATA, tenant, "workspaces", "temp");
  const mk = () => {
    fs.mkdirSync(path.join(dir, "agents/writer"), { recursive: true });
    fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "---\nname: temp\n---\n");
    fs.writeFileSync(path.join(dir, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
    fs.writeFileSync(path.join(dir, "flows/leads.md"), "---\nname: leads\na2a:\n  publish: true\n---\n\n1. [[writer]] — find leads\n");
  };
  mk();
  const me = await cliKey(owner.email); // its own: an earlier test ends the owner's first one
  const made = await saRoute.POST(new NextRequest(`${B}/v1/workspaces/temp/service-accounts`, { method: "POST", headers: H(me), body: JSON.stringify({ name: "temp-partner" }) }), { params: Promise.resolve({ workspace: "temp" }) });
  assert.equal(made.status, 201, await made.clone().text());
  const sa = ((await made.json()) as { serviceAccount: { id: string } }).serviceAccount;
  const mint = await keysRoute.POST(new NextRequest(`${B}/v1/keys`, { method: "POST", headers: H(me), body: JSON.stringify({ serviceAccount: sa.id, workspace: "temp", flows: ["leads"], label: "p" }) }));
  assert.equal(mint.status, 200, await mint.clone().text());
  const key = ((await mint.json()) as { key: string }).key;

  const ren = await wsRoute.PATCH(new NextRequest(`${B}/v1/workspaces/temp`, { method: "PATCH", headers: H(me), body: JSON.stringify({ name: "temp2" }) }), { params: Promise.resolve({ workspace: "temp" }) });
  assert.equal(ren.status, 200, await ren.clone().text());
  const S = await import("../server/service-accounts.ts");
  assert.deepEqual((await S.listServiceAccounts(tenant, "temp2")).map((a) => a.id), [sa.id], "moved with the rename");
  assert.equal((await a2a(key)).ok, true, "its key still works after the rename");

  const del = await wsRoute.DELETE(new NextRequest(`${B}/v1/workspaces/temp2`, { method: "DELETE", headers: H(me) }), { params: Promise.resolve({ workspace: "temp2" }) });
  assert.equal(del.status, 200, await del.clone().text());
  assert.equal((await a2a(key)).ok, false, "its key stops with the project");
  mk(); // a new project of the old name
  assert.deepEqual(await S.listServiceAccounts(tenant, "temp"), []);
  assert.deepEqual(await S.listServiceAccounts(tenant, "temp2"), []);
  fs.rmSync(dir, { recursive: true, force: true });
});


test("deleting the account (tenant) erases its service accounts, tombstones included", { skip: dbUrl ? "the file sweep" : false }, async () => {
  const { sweepPeopleFiles } = await import("@/platform/tenant-delete.ts");
  const file = path.join(DATA, "service-accounts.json");
  assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).some((s: { tenant: string }) => s.tenant === tenant));
  sweepPeopleFiles(tenant);
  assert.ok(!JSON.parse(fs.readFileSync(file, "utf8")).some((s: { tenant: string }) => s.tenant === tenant));
});

test("a file install moving to Postgres keeps its accounts, ids and dates, and a re-import changes nothing", { skip: dbUrl ? false : "needs Postgres" }, async () => {
  const { importServiceAccountsDb } = await import("@/platform/service-accounts-db.ts");
  const { getServiceAccount } = await import("../server/service-accounts.ts");
  const row = { id: `sa_imp${Date.now()}`, tenant, workspace: "desk", name: "imported", description: null, createdAt: "2026-12-01T00:00:00.000Z", createdById: owner.id, createdByEmail: owner.email, disabledAt: "2026-12-02T00:00:00.000Z", deletedAt: null };
  assert.equal(await importServiceAccountsDb([row]), 1);
  assert.equal(await importServiceAccountsDb([{ ...row, disabledAt: null }]), 0, "a row already there is left alone");
  const got = await getServiceAccount(tenant, row.id);
  assert.equal(got?.createdAt, row.createdAt);
  assert.equal(got?.disabledAt, row.disabledAt, "a disabled account stays disabled");
});

const oneKey = (await import("../app/v1/keys/[id]/route.ts")) as { DELETE: Handler<{ id: string }> };
const dropKey = (key: string, id: string) => call(oneKey.DELETE(new NextRequest(`${B}/v1/keys/${id}`, { method: "DELETE", headers: H(key) }), { params: Promise.resolve({ id }) }));
const rotate = (key: string, id: string) => call(rotateRoute.POST(new NextRequest(`${B}/v1/keys/${id}/rotate`, { method: "POST", headers: H(key), body: "{}" }), { params: Promise.resolve({ id }) }));

/** A team of its own (the test above ends the shared one): an owner, a project "desk" with a published flow. */
async function team(prefix: string) {
  const t = `${prefix}${Date.now().toString(36)}`;
  const o = await U.createUser(`owner@${t}.test`, PW, t, { request: "free" });
  const dir = path.join(DATA, t, "workspaces", "desk");
  fs.mkdirSync(path.join(dir, "agents/writer"), { recursive: true });
  fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "---\nname: desk\n---\n");
  fs.writeFileSync(path.join(dir, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
  fs.writeFileSync(path.join(dir, "flows/leads.md"), "---\nname: leads\na2a:\n  publish: true\n---\n\n1. [[writer]] — find leads\n");
  const cli = async (email: string) =>
    (await createApiKey(t, "cli · laptop", email, undefined, "admin", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000), personBound: {} })).key;
  return { t, owner: o, ownerCli: await cli(o.email), cli };
}

test("a manager removed from the team can neither rotate nor revoke a service key, and the key keeps working", async () => {
  const A = await team("rm");
  const mgr = await U.createUser(`mgr@${A.t}.test`, PW, A.t, { joining: true, role: "admin" });
  const mgrCli = await A.cli(mgr.email);
  const sa = (await makeSa(mgrCli, "desk", "kept")).body.serviceAccount;
  assert.ok(sa?.id, "the manager made the account");
  const m = await mint(mgrCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] });
  assert.equal(m.status, 200, JSON.stringify(m.body));

  assert.ok(await U.removeMember(A.t, mgr.id, A.owner.id));
  const rot = await rotate(mgrCli, m.body.id);
  assert.ok(rot.status === 401 || rot.status === 403, `rotate by the removed manager: ${rot.status} ${JSON.stringify(rot.body)}`);
  const rev = await dropKey(mgrCli, m.body.id);
  assert.ok(rev.status === 401 || rev.status === 403, `revoke by the removed manager: ${rev.status} ${JSON.stringify(rev.body)}`);
  assert.ok((await mint(mgrCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] })).status >= 400, "nor mint another");
  assert.equal((await a2a(m.body.key)).ok, true, "the project's key is not the removed person's");
  // The project's own manager still can.
  assert.equal((await rotate(A.ownerCli, m.body.id)).status, 200);
});

test("another team's service account id is a 404 in every route, and nothing of it changes", async () => {
  const A = await team("ta");
  const B2 = await team("tb");
  const sa = (await makeSa(A.ownerCli, "desk", "mine-only")).body.serviceAccount;
  const k = await mint(A.ownerCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] });
  assert.equal(k.status, 200, JSON.stringify(k.body));

  const strangerCli = B2.ownerCli;
  const one = (method: "PATCH" | "DELETE", body?: unknown) =>
    call(oneRoute[method](new NextRequest(`${B}/v1/workspaces/desk/service-accounts/${sa.id}`, { method, headers: H(strangerCli), ...(body ? { body: JSON.stringify(body) } : {}) }), { params: Promise.resolve({ workspace: "desk", id: sa.id }) }));
  assert.equal((await mint(strangerCli, { serviceAccount: sa.id, workspace: "desk", flows: ["leads"] })).status, 404, "no key for another team's account");
  assert.equal((await one("PATCH", { disabled: true })).status, 404, "no disable");
  assert.equal((await one("PATCH", { name: "taken" })).status, 404, "no rename");
  assert.equal((await one("DELETE")).status, 404, "no delete");
  assert.equal((await dropKey(strangerCli, k.body.id)).status, 404, "nor its key through the keys route");
  assert.equal((await rotate(strangerCli, k.body.id)).status, 404, "nor a rotation");
  assert.deepEqual((await listSa(strangerCli, "desk")).body.serviceAccounts, [], "the stranger's own list is empty");

  const mineStill = (await listSa(A.ownerCli, "desk")).body.serviceAccounts.find((s: { id: string }) => s.id === sa.id);
  assert.equal(mineStill?.name, "mine-only");
  assert.equal(mineStill?.disabledAt ?? null, null);
  assert.equal((await a2a(k.body.key)).ok, true, "the key still works");
});
