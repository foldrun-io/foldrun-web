// Database work per call (FOL-476, plan: foldrun-infra docs/database-scaling-plan.md §3).
// Each test sends one call through the real funnel and counts the statements
// it put on Postgres; the number is the contract, so a change that adds a
// query to a hot path fails here.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/query-counts-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-query-counts-"));
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_PG_LISTEN = "off";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_RESEND_API_KEY = "re_test"; // joining a second account asks for the install's own sender
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { countQueries } = await import("./query-counter.ts");
const { NextRequest } = await import("next/server");

async function setup() {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const auth = await import("../server/auth.ts");
  const users = await import("../server/users.ts");
  const tenant = `qc${Date.now()}`;
  const me = await users.createUser(`${tenant}@qc.test`, "correct horse battery 9", tenant, { request: "free" });
  await users.setEmailVerified(me.id);
  const { key } = await auth.createApiKey(tenant, "ci", me.email, undefined, "editor");
  const cookie = `${users.SESSION_COOKIE}=${(await users.mintSession((await users.findUserById(me.id))!)).value}`;
  const keyReq = (p = "/v1/projects") => new NextRequest(`http://x${p}`, { headers: { authorization: `Bearer ${key}` } });
  const cookieReq = (p = "/v1/projects") => new NextRequest(`http://x${p}`, { headers: { cookie } });
  return { auth, users, tenant, keyReq, cookieReq };
}

test("a call on a known API key sends no statement", opts, async () => {
  const { auth, keyReq } = await setup();
  await auth.resolveTenant(keyReq()); // the first call reads the key
  const { result, queries } = await countQueries(() => auth.resolveTenant(keyReq()));
  assert.ok(result.tenant);
  assert.deepEqual(queries, [], "before FOL-476 this was 1 (a hash lookup on every call)");
});

test("a browser call reads the session and the person once", opts, async () => {
  const { auth, cookieReq } = await setup();
  await auth.resolveTenant(cookieReq());
  const { result, queries } = await countQueries(() => auth.resolveTenant(cookieReq()));
  assert.ok(result.tenant);
  assert.equal(queries.length, 1, `before FOL-476 this was 5 (an update, three reads of every person, a second look at the session); now: ${queries.join(" | ")}`);
  assert.match(queries[0], /from "sessions" inner join "users"/);
});

test("the role and workspaces the session read carries are the ones the full read gives, owner, member and joined", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const U = await import("../server/users.ts");
  const n = Date.now();
  const A = `eqa${n}`, B = `eqb${n}`;
  const PW = "correct horse battery 9";
  const ownerA = await U.createUser(`o@${A}.test`, PW, A, { request: "free" });
  const ownerB = await U.createUser(`o@${B}.test`, PW, B, { request: "free" });
  const editor = await U.createUser(`e@${A}.test`, PW, A, { joining: true, role: "editor" });
  const viewer = await U.createUser(`v@${A}.test`, PW, A, { joining: true, role: "viewer", workspaces: ["desk"] });
  const admin = await U.createUser(`a@${A}.test`, PW, A, { joining: true, role: "admin" });
  for (const u of [ownerA, ownerB]) await U.setEmailVerified(u.id);
  // ownerA joins B as an editor limited to one project.
  await U.joinAccount((await U.mintInvite(B, "editor", { email: ownerA.email, workspaces: ["desk"], by: { id: ownerB.id, email: ownerB.email } })).token, ownerA.id);
  assert.deepEqual((await U.findMember(B, { id: ownerA.id }))?.workspaces, ["desk"]);
  assert.deepEqual(await U.allowedWorkspaces(B, ownerA.id), ["desk"]);
  const stays: [string, string][] = [[A, ownerA.id], [A, editor.id], [A, viewer.id], [A, admin.id], [B, ownerB.id], [B, ownerA.id]];
  const seen: string[] = [];
  for (const [tenant, id] of stays) {
    const cookie = `${U.SESSION_COOKIE}=${(await U.mintSession((await U.findMember(tenant, { id }))!)).value}`;
    const session = await U.verifySession(cookie.split("=")[1]);
    assert.ok(session?.session?.standing, "the read carried a standing");
    assert.equal(session.session!.standing!.role, await U.roleOfUser(tenant, id), `role of ${id} in ${tenant}`);
    assert.deepEqual(session.session!.standing!.workspaces, await U.allowedWorkspaces(tenant, id), `workspaces of ${id} in ${tenant}`);
    seen.push(session.session!.standing!.role);
  }
  assert.deepEqual(seen, ["owner", "editor", "viewer", "admin", "owner", "editor"]);
});

test("answering an agent's question resolves its caller once, on a key or on a session", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const auth = await import("../server/auth.ts");
  const users = await import("../server/users.ts");
  const answerRoute = await import("../app/v1/projects/[workspace]/runs/[runId]/answer/route.ts");
  const { writeRun } = await import("../../foldrun-core/src/store.ts");
  const { postQuestion } = await import("../../foldrun-platform/src/operator-store.ts");
  const tenant = `ans${Date.now()}`;
  const me = await users.createUser(`${tenant}@qc.test`, "correct horse battery 9", tenant, { request: "free" });
  await users.setEmailVerified(me.id);
  const ws = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces/desk");
  fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  const { key } = await auth.createApiKey(tenant, "ci", me.email, undefined, "editor");
  const cookie = `${users.SESSION_COOKIE}=${(await users.mintSession((await users.findUserById(me.id))!)).value}`;
  const open = async (id: string) => {
    writeRun(tenant, "desk", { id, flow: "daily", status: "running", startedAt: new Date().toISOString(), finishedAt: null, steps: [{ agent: "writer", instruction: "draft", group: 1, optional: false, status: "running", events: [], result: null, costUsd: 0 }] });
    return postQuestion(tenant, id, { question: "9 or 10?", options: ["9", "10"] });
  };
  const answer = (runId: string, questionId: string, headers: Record<string, string>) =>
    answerRoute.POST(
      new NextRequest(`http://x/v1/projects/desk/runs/${runId}/answer`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": `k-${runId}`, ...headers }, body: JSON.stringify({ question: questionId, answer: "10" }) }),
      { params: Promise.resolve({ workspace: "desk", runId }) },
    );
  const who = (queries: string[]) => queries.filter((q) => /from "(api_keys|sessions)"|from "users"/.test(q));

  const k0 = await open("run-k0");
  await answer("run-k0", k0.id, { authorization: `Bearer ${key}` }); // the key is now known to this pod
  const k = await open("run-k1");
  const byKey = await countQueries(() => answer("run-k1", k.id, { authorization: `Bearer ${key}` }));
  assert.equal(byKey.result.status, 200);
  assert.deepEqual(who(byKey.queries), [], "an answer on a known key looks nobody up (before FOL-476: 3)");

  const s0 = await open("run-s0");
  await answer("run-s0", s0.id, { cookie });
  const s = await open("run-s1");
  const bySession = await countQueries(() => answer("run-s1", s.id, { cookie }));
  assert.equal(bySession.result.status, 200);
  assert.equal(who(bySession.queries).length, 1, `one read resolves the person (before FOL-476: 10); statements: ${who(bySession.queries).join(" | ").slice(0, 300)}`);
});
