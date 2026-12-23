import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import type { PlanLimitsAnswer } from "@/platform/plan-limits";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-move-route-"));
process.env.FOLDRUN_DATA = data;
process.env.FOLDRUN_SECRET_KEY = "project-move-route-test";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;

const { mintSession, SESSION_COOKIE, readUsersFile } = await import("../server/users.ts");
const { createApiKey } = await import("../server/auth.ts");
const { proxy } = await import("../proxy.ts");
const { canShowProjectMove } = await import("../server/project-move.ts");
const { GET } = await import("../app/v1/projects/[workspace]/move/targets/route.ts");
const { POST } = await import("../app/v1/projects/[workspace]/move/route.ts");

const at = new Date(Date.now() - 1_000).toISOString();
const person = (id: string, tenant: string, role: "viewer" | "admin" | "owner", workspaces: string[] | null = null) =>
  ({ id, tenant, role, owner: role === "owner", workspaces, email: `${id}@example.test`, hash: `hash-${id}`, salt: "test", createdAt: at });
const owner = person("owner", "source", "owner", ["other"]);
const viewer = person("viewer", "source", "viewer");
const scoped = person("scoped", "source", "admin", ["desk"]);
const members = [
  { ...owner, also: [{ id: "stay-target", tenant: "target", role: "admin", createdAt: at },
    { id: "stay-view", tenant: "viewer-destination", role: "viewer", createdAt: at },
    { id: "stay-scoped", tenant: "scoped-destination", role: "admin", workspaces: ["other"], createdAt: at }] },
  viewer, scoped, person("target-owner", "target", "owner"), person("stranger", "foreign", "owner"),
  person("viewer-destination-owner", "viewer-destination", "owner"), person("scoped-destination-owner", "scoped-destination", "owner"),
];
const usersFile = path.join(data, "users.json");
fs.writeFileSync(usersFile, JSON.stringify(members));
const dir = path.join(data, "source", "projects", "desk");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), "Source text");
fs.writeFileSync(path.join(dir, "secrets.json"), JSON.stringify({ MOVE_TOKEN: { value: "private-vault-value" } }));
fs.mkdirSync(path.join(data, "target", "workspaces", "existing"), { recursive: true });

const params = { params: Promise.resolve({ workspace: "desk" }) };
const url = "https://example.test/v1/projects/desk/move";
const cookie = async (user: typeof owner) => ({ cookie: `${SESSION_COOKIE}=${(await mintSession(user)).value}` });
const targets = (headers: Record<string, string>, query = "") =>
  GET(new NextRequest(`${url}/targets?q=${query}`, { headers }), params);
const preview = (headers: Record<string, string>, organizationId = "target", enabled: unknown = true) =>
  POST(new NextRequest(url, { method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ to: { organizationId }, preview: enabled }) }), params);

test("the routes refuse non-admins, scoped admins and hand-minted keys", async () => {
  const ordinary = await createApiKey("source", "ordinary", owner.email, undefined, "admin");
  const keysFile = path.join(data, "keys.json");
  const keysBefore = fs.readFileSync(keysFile, "utf8");
  for (const [headers, expected] of [[await cookie(viewer), 403], [await cookie(scoped), 403],
    [{ authorization: `Bearer ${ordinary.key}` }, 401]] as const) {
    assert.equal((await targets(headers)).status, expected);
    assert.equal((await preview(headers)).status, expected);
  }
  assert.equal(fs.readFileSync(keysFile, "utf8"), keysBefore);
});

test("a current admin can preview by session or their login key without enumerating other organizations", async () => {
  const headers = await cookie(owner);
  const listed = await targets(headers, "get");
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { organizations: [{ id: "target", name: "target" }] });
  assert.deepEqual(await (await targets(headers, "foreign")).json(), { organizations: [] });
  assert.deepEqual(await (await targets(headers)).json(), { organizations: [{ id: "target", name: "target" }] });
  const refused = await preview(headers, "foreign");
  assert.equal(refused.status, 403);
  const body = await refused.json();
  assert.deepEqual(await (await preview(headers, "made-up")).json(), body);
  assert.deepEqual(await (await preview(headers, "scoped-destination")).json(), body);
  assert.doesNotMatch(JSON.stringify(body), /foreign|made-up|scoped-destination/);

  const cli = await createApiKey("source", "cli", owner.email, undefined, "admin", null, { origin: "cli-login" });
  const cliHeaders = { authorization: `Bearer ${cli.key}` };
  assert.equal((await targets(cliHeaders)).status, 200);
  const res = await preview(cliHeaders);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const report = await res.json();
  assert.deepEqual(Object.keys(report).sort(), ["blockers", "capacity", "impact"]);
  assert.equal(report.capacity.projects.used, 1);
  assert.equal(report.impact.find((row: { kind: string }) => row.kind === "vault_secrets")?.names[0], "MOVE_TOKEN");
  assert.doesNotMatch(JSON.stringify(report), /private-vault-value|Source text/);

  const send = await preview(headers, "target", "true");
  assert.equal(send.status, 404);
  assert.match(JSON.stringify(await send.json()), /feature_off/);

  const people = readUsersFile();
  fs.writeFileSync(usersFile, JSON.stringify(people.map((person) => person.id === owner.id ? { ...person, also: [] } : person)));
  try {
    assert.deepEqual(await (await targets(headers)).json(), { organizations: [] });
    assert.deepEqual(await (await preview(headers)).json(), body);
  } finally {
    fs.writeFileSync(usersFile, JSON.stringify(people));
  }
});

test("destination capacity uses the existing project override and storage allowance", async (t) => {
  const { platform, registerPlatform } = await import("@/lib/platform");
  const { billing } = await import("@/platform/billing");
  const edition = platform.edition;
  registerPlatform({ edition: () => "hosted" });
  t.after(() => registerPlatform({ edition }));
  const port = billing();
  let on = true;
  const { PLAN_LIMITS } = await import("@/platform/plan-limits");
  const wallet = { ...Object.fromEntries(PLAN_LIMITS.map(({ name }) => [name, null])), projects: 99, storage_gb: 0 } as PlanLimitsAnswer["table"]["wallet"];
  const plan: PlanLimitsAnswer = {
    on, tier: "wallet", table: { wallet, starter: wallet, pro: wallet, max: wallet, ultra: wallet },
    projectsOverride: 1, forSale: [], planUrl: null,
  };
  const initial = port.planLimits;
  port.planLimits = async (tenant) => {
    assert.equal(tenant, "target");
    return { ...plan, on };
  };
  t.after(() => { port.planLimits = initial; });
  t.mock.method(port, "plan", async (tenant: string) => {
    assert.equal(tenant, "target");
    return { workspaces: 2, storageGb: 1 };
  });
  const archives = path.join(data, "source", "snapshots.json");
  fs.writeFileSync(archives, JSON.stringify([{ workspace: "desk", compressedBytes: 2 ** 30 }]));
  t.after(() => fs.unlinkSync(archives));
  const headers = await cookie(owner);
  const limited = await preview(headers);
  assert.equal(limited.status, 200);
  const before = (await limited.json()).capacity;
  assert.deepEqual(before.projects, { used: 1, limit: 1, fits: false, nameAvailable: true });
  assert.equal(before.storage.includedBytes, 0);
  assert.equal(before.storage.withinAllowance, false);

  on = false;
  const fallback = await preview(headers);
  assert.equal(fallback.status, 200);
  const report = await fallback.json();
  const after = report.capacity;
  assert.deepEqual(after.projects, { used: 1, limit: 2, fits: true, nameAvailable: true });
  assert.equal(after.storage.includedBytes, 2 ** 30);
  assert.equal(after.storage.incomingBytes, Buffer.byteLength("Source text"));
  assert.equal(after.storage.withinAllowance, true);
  assert.equal(report.impact.find(({ kind }: { kind: string }) => kind === "snapshots")?.bytes, 2 ** 30);
});

test("the proxy leaves cold-cache key metadata unchanged for both move operations", async () => {
  const file = path.join(data, "keys.json");
  for (const [method, endpoint] of [["GET", url + "/targets"], ["POST", url]] as const) {
    const login = await createApiKey("source", `proxy-move-${method}`, owner.email, undefined, "admin", null, { origin: "cli-login" });
    const headers = { authorization: `Bearer ${login.key}` };
    const before = fs.readFileSync(file, "utf8");
    const forward = await proxy(new NextRequest(endpoint, { method, headers }));
    assert.equal(forward.status, 200);
    assert.equal(forward.headers.get("x-middleware-next"), "1");
    assert.equal((await (method === "GET" ? targets(headers) : preview(headers))).status, 200);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    await proxy(new NextRequest("https://example.test/v1/me", { headers }));
    assert.notEqual(fs.readFileSync(file, "utf8"), before, "the next ordinary request records key use");
  }
});

test("destination discovery honors explicit page identity and preserves legacy GET headers", async (t) => {
  const targetDesk = path.join(data, "target", "projects", "desk");
  fs.mkdirSync(targetDesk, { recursive: true });
  t.after(() => fs.rmdirSync(targetDesk));
  const headers = await cookie(members.find((person) => person.id === "target-owner")!);
  const baseline = await targets(headers);
  assert.equal(baseline.status, 200);
  for (const header of ["x-foldrun-organization", "x-foldrun-tenant"]) {
    const legacy = await targets({ ...headers, [header]: "source" });
    assert.equal(legacy.status, 200);
    assert.equal(await legacy.text(), await baseline.clone().text());
  }
  const response = await targets({ ...headers, "x-foldrun-account": "source" });
  assert.equal(response.status, 412);
  assert.match(await response.text(), /account_moved/);
  const stalePerson = await targets({ ...headers, "x-foldrun-account": "target", "x-foldrun-as": "owner" });
  assert.equal(stalePerson.status, 412);
  assert.match(await stalePerson.text(), /account_moved/);
  assert.equal((await targets({ ...headers, "x-foldrun-account": "target", "x-foldrun-as": "target-owner" })).status, 200);
});

test("destination discovery reads memberships once regardless of candidate count", async (t) => {
  const headers = await cookie(owner);
  let reads = 0;
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
    if (args[0] === usersFile) reads++;
    return read(...args);
  });
  assert.equal((await targets(headers, "foreign")).status, 200);
  const baseline = reads;
  assert.ok(baseline > 0);
  reads = 0;
  assert.deepEqual(await (await targets(headers)).json(), { organizations: [{ id: "target", name: "target" }] });
  assert.equal(reads, baseline);
});

test("destination ownership supersedes a stored scope", async (t) => {
  const before = fs.readFileSync(usersFile, "utf8");
  const people = JSON.parse(before) as typeof members;
  people.find((person) => person.id === "target-owner")!.owner = false;
  const sourceOwner = people.find((person) => person.id === owner.id);
  assert.ok(sourceOwner && "also" in sourceOwner);
  const membership = sourceOwner.also.find((stay) => stay.tenant === "target");
  assert.ok(membership);
  Object.assign(membership, { owner: true, workspaces: ["other"] });
  fs.writeFileSync(usersFile, JSON.stringify(people));
  t.after(() => fs.writeFileSync(usersFile, before));
  const headers = await cookie(owner);
  assert.deepEqual(await (await targets(headers)).json(), { organizations: [{ id: "target", name: "target" }] });
  assert.equal((await preview(headers)).status, 200);
});

test("occupied project paths do not count toward capacity or show as available", async () => {
  const headers = await cookie(owner);
  for (const layout of ["projects", "workspaces"]) {
    const occupied = path.join(data, "target", layout, "desk");
    fs.mkdirSync(path.dirname(occupied), { recursive: true });
    fs.writeFileSync(occupied, "occupied");
    try {
      const response = await preview(headers);
      assert.equal(response.status, 200);
      const { capacity } = await response.json();
      assert.equal(capacity.projects.used, 1);
      assert.equal(capacity.projects.nameAvailable, false);
    } finally {
      fs.unlinkSync(occupied);
    }
  }
});

test("the move card is visible for a signed-in owner and hidden in their support view", async () => {
  assert.equal(await canShowProjectMove("source", owner), true);
  assert.equal(await canShowProjectMove("source", { ...owner, viewAs: {
    id: "view", by: "operator", reason: "support", expiresAt: at,
  } }), false);
});
