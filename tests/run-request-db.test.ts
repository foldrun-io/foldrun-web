// A start's request id (FOL-482), on Postgres: the request row is written
// before the run, so the same id is the same run on every pod and a deleted
// run's id is 410, never a fresh run. Scenarios shared with
// run-request-route.test.ts.
//
//   FOLDRUN_TEST_DATABASE_URL=… node --import ./tests/register.mjs --test tests/run-request-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const skip = url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres";
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-request-db-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const TENANT = `rrdb${Date.now().toString(36)}`;
if (!url) {
  test("request ids on Postgres", { skip }, () => {});
} else {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  // Run records in the database too, as the platform has them (index.ts).
  const { pgRecords } = await import("@/platform/records-pg.ts");
  const { registerPlatform } = await import("@/lib/platform.ts");
  registerPlatform({ records: pgRecords({ routed: false }) });
  fs.mkdirSync(path.join(process.env.FOLDRUN_DATA, TENANT, "workspaces", "desk"), { recursive: true });
  const { runRequestScenarios } = await import("./run-request-scenarios.ts");
  await runRequestScenarios((name, fn) => test(name, fn), TENANT);
  await dbOnlyScenarios();
}

async function dbOnlyScenarios() {
  const { NextRequest } = await import("next/server");
  const { createApiKey } = await import("../server/auth.ts");
  const { db } = await import("@/platform/db.ts");
  const rr = await import("@/platform/run-requests.ts");
  const { newRunId } = await import("@/lib/runner");
  const { readRun, deleteRun, renameWorkspace } = await import("@/lib/store");
  const agentRun = await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts");
  const key = (await createApiKey(TENANT, "ci2", undefined, undefined, "admin")).key;
  const start = (ws: string, body: unknown) =>
    agentRun.POST(
      new NextRequest(`https://app.example.test/v1/projects/${ws}/agents/coder/run`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ workspace: ws, agent: "coder" }) },
    );
  const age = (request: string, ms: number) => db()!.query(`UPDATE run_requests SET created_at = now() - ($2 || ' milliseconds')::interval WHERE tenant=$1 AND request=$3`, [TENANT, String(ms), request]);
  const who = { flow: "adhoc:coder", contextId: null, test: false, customer: null };

  await test("a reservation whose start stopped before its run is made under its own id, at once; then replayed", async () => {
    const request = "req-recover-000001";
    const id = newRunId();
    await rr.reserveRequest(TENANT, "desk", request, id, who);
    assert.equal(readRun(TENANT, "desk", id), null);
    const rec = await start("desk", { task: "p", request });
    assert.equal(rec.status, 200, await rec.clone().text());
    assert.equal((await rec.json()).runId, id, "the run id its row names");
    assert.equal((await rr.requestRow(TENANT, "desk", request))?.made, true);
    const again = await (await start("desk", { task: "p", request })).json();
    assert.equal(again.runId, id);
    assert.equal(again.replayed, true);
  });

  await test("a start that died after its session messages were bound, before its run: made again, it carries them; no other turn may (FOL-467)", async () => {
    const { sendSessionMessage, claimSessionMessages, bindSessionMessages } = await import("@/platform/session-messages");
    const request = "req-recover-000002";
    const id = newRunId();
    await rr.reserveRequest(TENANT, "desk", request, id, { ...who, contextId: "code-died" });
    const m = await sendSessionMessage({ tenant: TENANT, workspace: "desk", context: "code-died", sender: "key:k", senderName: "Ana", text: "the port is 8080" });
    await claimSessionMessages(TENANT, "desk", "code-died", [m.id], "claim-died");
    await bindSessionMessages(TENANT, "claim-died", id, 1);
    const other = await start("desk", { task: "p", context: "code-died", messages: [m.id] });
    assert.equal(other.status, 409, "another turn is refused");
    const rec = await start("desk", { task: "p", context: "code-died", messages: [m.id], request });
    assert.equal(rec.status, 200, await rec.clone().text());
    assert.equal((await rec.json()).runId, id);
    assert.deepEqual(readRun(TENANT, "desk", id)!.sessionMessages?.map((x) => x.id), [m.id]);
  });

  await test("a stale holder of the request lock cannot write the run once another took the lock over", async () => {
    const { requestLockName } = await import("@/platform/run-lookup.ts");
    const { writeRun } = await import("@/lib/store");
    const { createFlowRun } = await import("@/lib/runner");
    const request = "req-fence-0000001";
    const name = requestLockName(TENANT, "desk", request);
    // createFlowRun writes its record; the stale holder writes a copy of it
    // under an id nothing wrote yet.
    const made = createFlowRun(TENANT, "desk", [{ agent: "coder", instruction: "x", group: 1, optional: false }], "adhoc:coder", "queued", [], null, {}, undefined, undefined, undefined, undefined, undefined, undefined, undefined, request);
    const run = { ...made, id: newRunId() };
    await rr.reserveRequest(TENANT, "desk", request, run.id, who);
    let releaseRefused = false;
    let stale: Promise<unknown> | undefined;
    let release!: () => void;
    const paused = new Promise<void>((r) => (release = r));
    // The first holder takes the lock and stalls; a second takes it over (the
    // first's connection was lost); the first then wakes and writes.
    const first = rr.withRequestLock(TENANT, "desk", request, async () => {
      await paused;
      // Its refusal path: it would release the row the takeover now owns.
      await rr.releaseRequest(TENANT, "desk", request, run.id).catch((e) => (releaseRefused = /taken over/.test(String(e?.message))));
      writeRun(TENANT, "desk", run);
    });
    await new Promise((r) => setTimeout(r, 50));
    await db()!.query(`UPDATE lock_fences SET token = token + 1 WHERE name = $1`, [name]);
    release();
    stale = first;
    await assert.rejects(stale as Promise<unknown>, /taken over/);
    assert.equal(readRun(TENANT, "desk", run.id), null, "the stale write was refused");
    assert.ok(releaseRefused, "the stale release was refused");
    assert.equal((await rr.requestRow(TENANT, "desk", request))?.runId, run.id, "the row stands for the start that took over");
  });

  await test("a run made but never marked (the start died after queueing it), then deleted: a retry is 410, nothing new", async () => {
    const { createFlowRun } = await import("@/lib/runner");
    const request = "req-unmarked-00001";
    const id = newRunId();
    await rr.reserveRequest(TENANT, "desk", request, id, who);
    createFlowRun(TENANT, "desk", [{ agent: "coder", instruction: "x", group: 1, optional: false }], "adhoc:coder", "queued", [], null, {}, undefined, undefined, undefined, undefined, undefined, undefined, id, request);
    assert.equal((await rr.requestRow(TENANT, "desk", request))?.made, false, "the mark was lost");
    deleteRun(TENANT, "desk", id);
    const r = await start("desk", { task: "x", request });
    assert.equal(r.status, 410, await r.clone().text());
    assert.equal(readRun(TENANT, "desk", id), null, "not made again");
  });

  await test("a start the queue undid before queueing frees its request id in the same delete, and a retry then starts", async () => {
    const { createFlowRun } = await import("@/lib/runner");
    const request = "req-undone-000001";
    const id = newRunId();
    await rr.reserveRequest(TENANT, "desk", request, id, who);
    createFlowRun(TENANT, "desk", [{ agent: "coder", instruction: "x", group: 1, optional: false }], "adhoc:coder", "queued", [], null, {}, undefined, undefined, undefined, undefined, undefined, undefined, id, request);
    // The queue's own rollback (a staging failure): the record and the
    // reservation go in one transaction; nothing else is needed after it.
    deleteRun(TENANT, "desk", id, { pruned: true, undone: true });
    assert.equal(await rr.requestRow(TENANT, "desk", request), null);
    const r = await start("desk", { task: "x", request });
    assert.equal(r.status, 200, await r.clone().text());
    assert.notEqual((await r.json()).runId, id);
  });

  await test("a renamed project keeps its request ids; a deleted project's go with it", async () => {
    const { workspaceDir } = await import("@/lib/store");
    const fs = (await import("node:fs")).default;
    const path = (await import("node:path")).default;
    const src = workspaceDir(TENANT, "desk");
    const ws = "moving";
    fs.cpSync(path.join(src, "agents"), path.join(path.dirname(src), ws, "agents"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(src), ws, "AGENTS.md"), `---\nname: ${ws}\n---\n`);
    const request = "req-rename-000001";
    const a = await (await start(ws, { task: "r", request })).json();
    renameWorkspace(TENANT, ws, "moved");
    const b = await start("moved", { task: "r", request });
    assert.equal(b.status, 200, await b.clone().text());
    assert.equal((await b.json()).runId, a.runId);
    assert.equal(await rr.requestRow(TENANT, ws, request), null, "nothing left under the old name");
  });

  await test("pruning keeps a row while its run is kept, and drops it once the run is gone", async () => {
    const request = "req-prune-0000001";
    const a = await (await start("desk", { task: "q", request })).json();
    await age(request, 200 * 86_400_000);
    const exists = (t: string, w: string, id: string) => readRun(t, w, id) !== null;
    await rr.pruneRunRequests(Date.now() - 90 * 86_400_000, exists);
    assert.ok(await rr.requestRow(TENANT, "desk", request), "its run is still kept");
    deleteRun(TENANT, "desk", a.runId);
    await rr.pruneRunRequests(Date.now() - 90 * 86_400_000, exists);
    assert.equal(await rr.requestRow(TENANT, "desk", request), null);
  });
}
