// Who joined the shared session and "since you last looked" (FOL-688), through the routes, on Postgres:
// POST …/shared-agent/seen marks a look and, with join, the person's one join; sending a turn is a join too;
// every member reads the joins by name, never an id; GET /v1/me/shared lists, from a person's own sign-in of
// one team, the shared sessions of every team they are in and may read, with what others did since they last
// looked; a project outside their scope, a key made by hand, and a team they were removed from get nothing.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/shared-seen-db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres", timeout: 90_000 };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-shared-seen-db-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION = "k8s";
process.env.FOLDRUN_RESEND_API_KEY = "re_test";
delete process.env.FOLDRUN_REDIS_URL;
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const ORIGIN = "http://localhost:3900";

test("joins, looks and the overview across a person's teams, through the routes", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { registerPlatform } = await import("@/lib/platform");
  const { pgRecords } = await import("@/platform/records-pg");
  registerPlatform({ records: pgRecords({ routed: false }) });
  const users = await import("../server/users.ts");
  const { createApiKey } = await import("../server/auth.ts");
  const { NextRequest } = await import("next/server");
  const { workspaceDir, writeRun } = await import("@/lib/store");
  const { reserveSharedTurn, SHARED_AGENT_NAME } = await import("@/platform/shared-agent");
  const seen = await import("../app/v1/projects/[workspace]/shared-agent/seen/route.ts");
  const shared = await import("../app/v1/projects/[workspace]/shared-agent/route.ts");
  const mine = await import("../app/v1/me/shared/route.ts");

  const stamp = Date.now().toString(36);
  const shop = `shop${stamp}`;
  const own = `ana${stamp}`;
  const PW = "a password long enough here 1";
  const bo = await users.createUser(`bo@${shop}.test`, PW, shop, { request: "free" });
  const ana = await users.createUser(`ana@${own}.test`, PW, own, { request: "free" });
  for (const u of [bo, ana]) await users.setEmailVerified(u.id);
  for (const [t, ws] of [[shop, "desk"], [shop, "vault"], [own, "home"]] as const) {
    fs.mkdirSync(path.join(workspaceDir(t, ws), "agents", SHARED_AGENT_NAME), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir(t, ws), "agents", SHARED_AGENT_NAME, "agent.md"), "---\nname: coder\n---\nYou code.\n");
  }
  // Ana is an editor of Bo's team, for desk only.
  await users.joinAccount((await users.mintInvite(shop, "editor", { email: ana.email, workspaces: ["desk"], by: bo })).token, ana.id);

  const cliKey = async (tenant: string, who: { id: string; email: string }, role: "admin" | "editor", scope: string[] | null) =>
    (
      await createApiKey(tenant, "cli · laptop", who.email, undefined, role, scope, {
        origin: "cli-login",
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        personBound: { credential: { user: who.id } as never },
      })
    ).key;
  const anaShop = await cliKey(shop, ana, "editor", ["desk"]);
  const anaOwn = await cliKey(own, ana, "admin", null);
  const boDash = await users.mintSession(bo, null, {});
  const byHand = (await createApiKey(shop, "ci", bo.email, undefined, "admin", null, {})).key;

  const params = (ws: string) => ({ params: Promise.resolve({ workspace: ws }) });
  const auth = (cred: { key?: string; cookie?: string }): Record<string, string> =>
    cred.key ? { authorization: `Bearer ${cred.key}` } : { cookie: `${users.SESSION_COOKIE}=${cred.cookie}`, origin: ORIGIN };
  const look = (ws: string, cred: { key?: string; cookie?: string }, body: unknown = {}) =>
    seen.POST(new NextRequest(`${ORIGIN}/v1/projects/${ws}/shared-agent/seen`, { method: "POST", headers: { ...auth(cred), "content-type": "application/json" }, body: JSON.stringify(body) }), params(ws));
  const read = async (ws: string, cred: { key?: string; cookie?: string }) => {
    const r = await shared.GET(new NextRequest(`${ORIGIN}/v1/projects/${ws}/shared-agent`, { headers: auth(cred) }), params(ws));
    return { status: r.status, text: await r.text() };
  };
  const overview = async (cred: { key?: string; cookie?: string }) => {
    const r = await mine.GET(new NextRequest(`${ORIGIN}/v1/me/shared`, { headers: auth(cred) }));
    return { status: r.status, body: (await r.json()) as { sessions?: { organization: string; project: string; current: boolean; unseen: number; unseenBy: string[]; busy: { by: string } | null }[] } };
  };

  // A look is not a join; the first entry is, once.
  const first = await look("desk", { key: anaShop });
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(((await first.json()) as { joined: boolean }).joined, false);
  const join = (await (await look("desk", { key: anaShop }, { join: true })).json()) as { joined: boolean; seenBefore: string | null };
  assert.equal(join.joined, true);
  assert.ok(join.seenBefore, "the look before is answered");
  assert.equal(((await (await look("desk", { key: anaShop }, { join: true })).json()) as { joined: boolean }).joined, false);
  assert.equal((await look("desk", { key: anaShop }, { join: "yes" })).status, 400);

  // Bo, any member, reads Ana's join by her address (she gave no name), never by her id.
  const state = await read("desk", { cookie: boDash.value });
  assert.equal(state.status, 200, state.text);
  const members = (JSON.parse(state.text) as { members: { by: string; mine: boolean; at: string }[] }).members;
  assert.deepEqual(members.map((m) => [m.by, m.mine]), [[ana.email, false]]);
  assert.ok(!state.text.includes(ana.id), "no member's id in the answer");

  // Outside her scope, by a key made by hand: refused, nothing written.
  assert.equal((await look("vault", { key: anaShop }, { join: true })).status, 403);
  assert.ok([401, 403].includes((await look("desk", { key: byHand }, { join: true })).status));
  assert.ok([401, 403].includes((await overview({ key: byHand })).status));

  // Bo holds the agent with a running turn; his queued second send... is Bo's; sending is a join.
  const runId = `run-${stamp}`;
  writeRun(shop, "desk", {
    id: runId, flow: "adhoc:coder", status: "running", startedAt: new Date().toISOString(), finishedAt: null,
    context: { id: "shared", key: "k", shared: true },
    steps: [{ agent: "coder", instruction: "x", group: 1, optional: false, status: "running", events: [], costUsd: null }],
  } as never);
  await reserveSharedTurn(shop, "desk", { author: bo.id, prompt: "bo's first", runId });
  // Activity in vault too, which Ana may not read.
  await reserveSharedTurn(shop, "vault", { author: bo.id, prompt: "vault work", runId: `run-v-${stamp}` });
  const sent = await shared.POST(
    new NextRequest(`${ORIGIN}/v1/projects/desk/shared-agent`, {
      method: "POST",
      headers: { ...auth({ cookie: boDash.value }), "content-type": "application/json", "idempotency-key": `k-${stamp}` },
      body: JSON.stringify({ prompt: "bo's second" }),
    }),
    params("desk"),
  );
  assert.equal(sent.status, 202, await sent.clone().text());
  const after = JSON.parse((await read("desk", { key: anaShop })).text) as { members: { by: string; mine: boolean }[] };
  assert.deepEqual(after.members.map((m) => [m.by, m.mine]), [[ana.email, true], [bo.email, false]], "the sender joined, after Ana");

  // From Ana's sign-in of her OWN team: Bo's team's desk is listed (not current), with what Bo did since she looked;
  // vault (outside her scope) is not, nor her own team's project with nothing in it.
  const o = await overview({ key: anaOwn });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const rows = o.body.sessions!;
  assert.deepEqual(rows.map((r) => `${r.organization}/${r.project}`), [`${shop}/desk`]);
  assert.equal(rows[0]!.current, false);
  assert.equal(rows[0]!.busy?.by, bo.email);
  assert.ok(rows[0]!.unseen >= 2, `Bo's turns and his join: ${rows[0]!.unseen}`);
  assert.deepEqual(rows[0]!.unseenBy, [bo.email]);
  assert.ok(!JSON.stringify(o.body).includes(bo.id), "no id in the overview");
  // Bo's own actions are not news to Bo, and his send was a look: Ana's earlier join is not new to him either.
  const forBo = (await overview({ cookie: boDash.value })).body.sessions!;
  assert.deepEqual(forBo.find((r) => r.project === "desk")?.unseenBy, []);
  assert.equal(forBo.find((r) => r.project === "desk")?.unseen, 0);
  assert.equal(forBo.find((r) => r.project === "desk")?.current, true);

  // Removed from Bo's team: it is gone from her overview.
  assert.ok(await users.removeMember(shop, ana.id, bo.id));
  assert.deepEqual((await overview({ key: anaOwn })).body.sessions, []);
});
