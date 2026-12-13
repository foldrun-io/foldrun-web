// A shared-agent turn is a door like any other (FOL-788): the project's `on: run.before` hook is asked before the turn
// is reserved, so a refusal is a 403 start_refused with no turn waiting and no run, and an allowed turn is taken.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/shared-agent-start-hook-db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres", timeout: 90_000 };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-shared-start-hook-"));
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

test("a refused run.before hook stops a shared-agent turn before it is reserved; an allowed one waits", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  const { registerPlatform } = await import("@/lib/platform");
  const { pgRecords } = await import("@/platform/records-pg");
  registerPlatform({ records: pgRecords({ routed: false }) });
  const users = await import("../server/users.ts");
  const { NextRequest } = await import("next/server");
  const { workspaceDir, writeRun } = await import("@/lib/store");
  const { reserveSharedTurn, readSharedAgent, SHARED_AGENT_NAME } = await import("@/platform/shared-agent");
  const shared = await import("../app/v1/workspaces/[workspace]/shared-agent/route.ts");

  const team = `hk${Date.now().toString(36)}`;
  const bo = await users.createUser(`bo@${team}.test`, "a password long enough here 1", team, { request: "free" });
  await users.setEmailVerified(bo.id);
  const dir = workspaceDir(team, "desk");
  fs.mkdirSync(path.join(dir, "agents", SHARED_AGENT_NAME), { recursive: true });
  fs.writeFileSync(path.join(dir, "agents", SHARED_AGENT_NAME, "agent.md"), `---\nname: coder\nhooks: [policy]\n---\nYou code.\n`);
  fs.mkdirSync(path.join(dir, "hooks", "policy"), { recursive: true });
  fs.writeFileSync(path.join(dir, "hooks", "policy", "hook.md"), "---\non: run.before\n---\n");
  fs.writeFileSync(path.join(dir, "hooks", "policy", "run.mjs"), `export default (s) => s.task.includes("forbidden") ? { refuse: "no forbidden work via " + s.door } : { allow: true };\n`);

  // A turn already runs, so an allowed one queues (202) instead of starting a pod.
  const runId = `run-${team}`;
  writeRun(team, "desk", {
    id: runId, flow: "adhoc:coder", status: "running", startedAt: new Date().toISOString(), finishedAt: null,
    context: { id: "shared", key: "k", shared: true },
    steps: [{ agent: "coder", instruction: "x", group: 1, optional: false, status: "running", events: [], costUsd: null }],
  } as never);
  await reserveSharedTurn(team, "desk", { author: bo.id, prompt: "first", runId });

  const session = await users.mintSession(bo, null, {});
  const send = (prompt: string) =>
    shared.POST(
      new NextRequest(`${ORIGIN}/v1/workspaces/desk/shared-agent`, {
        method: "POST",
        headers: { cookie: `${users.SESSION_COOKIE}=${session.value}`, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
      }),
      { params: Promise.resolve({ workspace: "desk" }) },
    );
  const waiting = async () => (await readSharedAgent(team, "desk", 20)).waiting.length;

  const refused = await send("do forbidden work");
  const body = await refused.json();
  assert.equal(refused.status, 403, JSON.stringify(body));
  assert.equal(body.code, "start_refused");
  assert.match(JSON.stringify(body), /no forbidden work via rest/);
  assert.equal(await waiting(), 0, "a refused turn is not reserved");

  const allowed = await send("do fine work");
  assert.equal(allowed.status, 202, await allowed.clone().text());
  assert.equal(await waiting(), 1);
});
