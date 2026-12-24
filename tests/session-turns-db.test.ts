// A koder session's own cloud turn and its grants, through the routes, with the database (FOL-466): `session: true` on
// …/agents/<agent>/run admits only the session's owner (never a test, a service key or another person), answers
// session.replies on every shape; …/sessions/<context>/trust is the owner's alone; a message's `outside` is reported.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/session-turns-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-session-turns-db-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
// Two people, a second account on the database: as the hosted sandbox (no run is driven here: the worker is off).
process.env.FOLDRUN_RUN_ISOLATION = "k8s";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const TENANT = `stdb${Date.now().toString(36)}`;

test("session: true admits the session's owner only; replies are confirmed on every answer; trust is the owner's", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { NextRequest } = await import("next/server");
  const { createApiKey } = await import("../server/auth.ts");
  const { createUser } = await import("../server/users.ts");
  const PW = "a long and unusual passphrase 42!";
  const ana = await createUser(`ana@${TENANT}.test`, PW, TENANT, { request: "free" });
  const bob = await createUser(`bob@${TENANT}.test`, PW, TENANT, { joining: true, role: "editor" });
  const ws = path.join(DATA, TENANT, "workspaces", "desk");
  fs.mkdirSync(path.join(ws, "agents", "coder"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  fs.writeFileSync(path.join(ws, "agents", "coder", "agent.md"), "---\nname: coder\n---\nYou code.\n");

  const login = async (email: string) => (await createApiKey(TENANT, "cli · laptop", email, undefined, "editor", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) })).key;
  const anaKey = await login(ana.email);
  const bobKey = await login(bob.email);
  const service = (await createApiKey(TENANT, "ci", ana.email, undefined, "editor")).key;
  const run = await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts");
  const owner = await import("../app/v1/projects/[workspace]/sessions/[context]/owner/route.ts");
  type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string; context: string }> }) => Promise<Response>;
  const trust = (await import("../app/v1/projects/[workspace]/sessions/[context]/trust/route.ts")) as unknown as { GET: Handler; POST: Handler; DELETE: Handler };
  const messages = await import("../app/v1/projects/[workspace]/sessions/[context]/messages/route.ts");
  const { sessionTurnOf } = await import("@/platform/session-turns");
  const { readRun } = await import("@/lib/store");

  const req = (method: string, key: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`https://app.example.test${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const sp = (context: string) => ({ params: Promise.resolve({ workspace: "desk", context }) });
  const rp = { params: Promise.resolve({ workspace: "desk", agent: "coder" }) };
  const start = (key: string, body: unknown, headers?: Record<string, string>) => run.POST(req("POST", key, "/v1/projects/desk/agents/coder/run", body, headers), rp);

  assert.equal((await owner.POST(req("POST", anaKey, "/v1/projects/desk/sessions/code-ana1/owner"), sp("code-ana1"))).status, 201);
  assert.equal((await owner.POST(req("POST", anaKey, "/v1/projects/desk/sessions/code-ana2/owner"), sp("code-ana2"))).status, 201);
  assert.equal((await owner.POST(req("POST", bobKey, "/v1/projects/desk/sessions/code-bob1/owner"), sp("code-bob1"))).status, 201);

  // Refused before any run is made.
  assert.equal((await start(anaKey, { task: "x", session: true })).status, 400, "no context");
  assert.equal((await start(anaKey, { task: "x", context: "code-ana1", replies: "platform" })).status, 400, "replies without session");
  assert.equal((await start(anaKey, { task: "x", context: "code-ana1", session: "yes" })).status, 400);
  assert.equal((await start(anaKey, { task: "x", context: "code-ana1", session: true, test: true })).status, 400, "a test run is never the session's turn");
  assert.equal((await start(bobKey, { task: "x", context: "code-ana1", session: true })).status, 403, "another person's session");
  assert.equal((await start(service, { task: "x", context: "code-ana1", session: true })).status, 403, "a service key is no person");
  assert.equal((await start(anaKey, { task: "x", context: "code-unregistered", session: true })).status, 409);

  const ok = await start(anaKey, { task: "go", context: "code-ana1", session: true, replies: "platform", outside: false, request: "req-fol466-0001" });
  assert.equal(ok.status, 200, await ok.clone().text());
  const body = await ok.json();
  assert.deepEqual(body.session, { turn: true, replies: "platform" });
  const rec = readRun(TENANT, "desk", body.runId)!;
  assert.equal(rec.context?.session, true);
  const turn = (await sessionTurnOf(TENANT, body.runId))!;
  assert.deepEqual({ owner: turn.owner, context: turn.context, replies: turn.replies, startOutside: turn.startOutside }, { owner: ana.id, context: "code-ana1", replies: "platform", startOutside: false });
  // A replay under the same request id says the same.
  const again = await (await start(anaKey, { task: "go", context: "code-ana1", session: true, replies: "platform", outside: false, request: "req-fol466-0001" })).json();
  assert.equal(again.runId, body.runId);
  assert.deepEqual(again.session, { turn: true, replies: "platform" });
  // One live turn per session: a second, while the first has not ended, is refused.
  const second = await start(anaKey, { task: "go again", context: "code-ana1", session: true });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, "session_busy");
  // Only its owner speaks to the running turn as the person.
  const msgRoute = (await import("../app/v1/projects/[workspace]/runs/[runId]/message/route.ts")) as unknown as { POST: (r: unknown, c: unknown) => Promise<Response> };
  const { writeRun } = await import("@/lib/store");
  writeRun(TENANT, "desk", { ...rec, status: "running", steps: rec.steps.map((st) => ({ ...st, status: "running" })) });
  const steer = (key: string) => msgRoute.POST(req("POST", key, `/v1/projects/desk/runs/${body.runId}/message`, { text: "do it differently" }), { params: Promise.resolve({ workspace: "desk", runId: body.runId }) });
  assert.equal((await steer(bobKey)).status, 403, "another editor");
  assert.equal((await steer(service)).status, 403, "a service key");
  assert.equal((await steer(anaKey)).status, 200, "its owner");
  writeRun(TENANT, "desk", { ...rec, status: "completed" });
  // An ordinary turn of the same session is no session turn, and says nothing of one.
  const plain = await (await start(anaKey, { task: "go", context: "code-ana1" })).json();
  assert.equal(plain.session, undefined);
  assert.equal(readRun(TENANT, "desk", plain.runId)!.context?.session, undefined);
  assert.equal(await sessionTurnOf(TENANT, plain.runId), null);

  // Trust: the owner's alone.
  const T = (ctx: string, q = "") => `/v1/projects/desk/sessions/${ctx}/trust${q}`;
  assert.equal((await trust.POST(req("POST", bobKey, T("code-ana1"), { with: "code-bob1" }), sp("code-ana1"))).status, 403);
  assert.equal((await trust.POST(req("POST", service, T("code-ana1"), { with: "code-bob1" }), sp("code-ana1"))).status, 403);
  assert.equal((await trust.GET(req("GET", bobKey, T("code-ana1")), sp("code-ana1"))).status, 403, "nor read by another");
  assert.equal((await trust.POST(req("POST", anaKey, T("code-legacy"), { with: "code-bob1" }), sp("code-legacy"))).status, 409);
  assert.equal((await trust.POST(req("POST", anaKey, T("code-ana1"), { with: "code-ana1" }), sp("code-ana1"))).status, 400);
  assert.equal((await trust.POST(req("POST", anaKey, T("code-ana1"), { with: "code-bob1", direction: "sideways" }), sp("code-ana1"))).status, 400);
  const granted = await (await trust.POST(req("POST", anaKey, T("code-ana1"), { with: "code-ana2" }), sp("code-ana1"))).json();
  assert.deepEqual(granted.grants.map((g: { direction: string; with: string }) => `${g.direction}:${g.with}`).sort(), ["in:code-ana2", "out:code-ana2"]);
  const left = await (await trust.DELETE(req("DELETE", anaKey, T("code-ana1", "?with=code-ana2&direction=in")), sp("code-ana1"))).json();
  assert.equal(left.revoked, 1);
  assert.deepEqual(left.grants.map((g: { direction: string }) => g.direction), ["out"]);

  // A message's outside is the sender's report: false only when said, and only from a session.
  const M = (ctx: string) => `/v1/projects/desk/sessions/${ctx}/messages`;
  assert.equal((await messages.POST(req("POST", anaKey, M("code-ana1"), { text: "x", outside: "no" }), sp("code-ana1"))).status, 400);
  assert.equal((await messages.POST(req("POST", anaKey, M("code-ana1"), { text: "x", outside: false }), sp("code-ana1"))).status, 400, "no session, no clean report");
  const clean = await (await messages.POST(req("POST", anaKey, M("code-ana1"), { text: "x", from: "code-ana2", outside: false }), sp("code-ana1"))).json();
  assert.equal(clean.message.outside, false);
  const unsaid = await (await messages.POST(req("POST", anaKey, M("code-ana1"), { text: "y", from: "code-ana2" }), sp("code-ana1"))).json();
  assert.equal(unsaid.message.outside, true);
  // From an id nobody registered, a clean report is not kept: a later registration must not make it eligible.
  const legacy = await (await messages.POST(req("POST", anaKey, M("code-ana1"), { text: "z", from: "code-later", outside: false }), sp("code-ana1"))).json();
  assert.equal(legacy.message.outside, true);
  // A registered session's waiting messages are its owner's to include, and never in a test run.
  assert.equal((await start(bobKey, { task: "x", context: "code-ana1", messages: [clean.message.id] })).status, 403);
  assert.equal((await start(anaKey, { task: "x", context: "code-ana1", messages: [clean.message.id], test: true })).status, 400);
  const waiting = await (await messages.GET(req("GET", anaKey, `${M("code-ana1")}?waiting=1`), sp("code-ana1"))).json();
  assert.ok(waiting.messages.some((m: { id: string }) => m.id === clean.message.id), "the refused starts claimed nothing");

  // The sender is told the truth (FOL-611): whose yes it waits for and until when; refused, and nothing stored, when nobody could read it.
  assert.deepEqual(clean.delivery, { state: "waiting", for: { name: ana.email, you: true }, until: new Date(Date.parse(clean.message.at) + 30 * 86_400_000).toISOString() });
  const toAna = await (await messages.POST(req("POST", bobKey, M("code-ana1"), { text: "hi", from: "code-bob1" }), sp("code-ana1"))).json();
  assert.deepEqual(toAna.delivery.for, { name: ana.email, you: false });
  // An outside agent's return address, known once it has sent; a reply to it waits for whoever continues it.
  await messages.POST(req("POST", bobKey, M("code-ana1"), { text: "hi", from: "claude-desk-k3x9" }), sp("code-ana1"));
  const reply = await messages.POST(req("POST", anaKey, M("claude-desk-k3x9"), { text: "hello" }), sp("claude-desk-k3x9"));
  assert.equal(reply.status, 201);
  assert.equal((await reply.json()).delivery.for, null);
  // One that is nowhere, one in another project and one of another organization are refused in the same words.
  const { registerSession } = await import("@/platform/code-sessions");
  await registerSession({ tenant: TENANT, workspace: "secret-plans", context: "code-hid1", owner: ana.id });
  await registerSession({ tenant: `${TENANT}x`, workspace: "desk", context: "code-hid2", owner: "someone" });
  const words = new Set<string>();
  for (const id of ["code-non1", "code-hid1", "code-hid2"]) {
    const no = await messages.POST(req("POST", bobKey, M(id), { text: "anyone?", from: "code-bob1" }), sp(id));
    assert.equal(no.status, 404, id);
    const said = await no.json();
    assert.equal(said.code ?? said.error?.code, "session_unknown");
    words.add(JSON.stringify({ ...said, request_id: undefined }).replaceAll(id, "X"));
    assert.deepEqual((await (await messages.GET(req("GET", bobKey, M(id)), sp(id))).json()).messages, [], "nothing stored");
  }
  assert.equal(words.size, 1, [...words].join("\n"));
  // The project's sessions, laptop-only ones too, with whose they are (FOL-437); none of another project.
  const sessions = await import("../app/v1/projects/[workspace]/sessions/route.ts");
  const list = await (await sessions.GET(req("GET", bobKey, "/v1/projects/desk/sessions"), { params: Promise.resolve({ workspace: "desk" }) })).json();
  assert.deepEqual(list.registered.map((x: { context: string; by: string; mine: boolean }) => [x.context, x.by, x.mine]).sort(), [["code-ana1", ana.email, false], ["code-ana2", ana.email, false], ["code-bob1", bob.email, true]]);
  const { db } = await import("@/platform/db.ts");
  await db()!.query("DELETE FROM code_sessions WHERE tenant = ANY($1)", [[TENANT, `${TENANT}x`]]);
});
