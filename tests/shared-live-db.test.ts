// The shared session's stream hub on Postgres (FOL-690, server/shared-live.ts),
// end to end with the platform's real finisher and startSharedRun: a viewer
// gets the state (running turn, the waiting one), the running turn's words
// and tool lines as its run record grows (never a tool's output or a note),
// and when the run ends the waiting turn starts once, as its own run paid by
// its sender, and the state says so — with no read of anything by hand.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/shared-live-db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres", timeout: 60_000 };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-shared-live-db-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
delete process.env.FOLDRUN_RESEND_API_KEY;
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const until = async (what: string, ok: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("a viewer follows the running turn live, and the waiting turn starts once when it ends", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  // A shared turn's run is written in the database with its job (FOL-690, Codex r2): the records are there.
  const { registerPlatform } = await import("@/lib/platform");
  const { pgRecords } = await import("@/platform/records-pg");
  registerPlatform({ records: pgRecords({ routed: false }) });
  const users = await import("../server/users.ts");
  const { workspaceDir, writeRun, readRun } = await import("@/lib/store");
  const { reserveSharedTurn, readSharedAgent, SHARED_AGENT_NAME } = await import("@/platform/shared-agent");
  const { sharedHub } = await import("../server/shared-live.ts");
  const stamp = Date.now().toString(36);
  const tenant = `live${stamp}`;
  const W = "desk";
  const owner = await users.createUser(`owner@${tenant}.test`, "a password long enough here 1", tenant, { request: "free" });
  const ed = await users.createUser(`ed@${tenant}.test`, "a password long enough here 2", tenant, { joining: true, role: "editor" });
  fs.mkdirSync(path.join(workspaceDir(tenant, W), "agents", SHARED_AGENT_NAME), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir(tenant, W), "agents", SHARED_AGENT_NAME, "agent.md"), "---\nname: coder\n---\nYou code.\n");

  // Ed's turn runs (its run record written as the worker would), the owner's waits.
  const first = await reserveSharedTurn(tenant, W, { author: ed.id, prompt: "add a README", runId: `run-${stamp}-1` });
  const runId = first.turn.runId!;
  const run = {
    id: runId,
    flow: "adhoc:coder",
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    context: { id: "shared", key: "k", shared: true },
    steps: [{ agent: "coder", instruction: "x", group: 1, status: "running", events: [] as Record<string, unknown>[] }],
  };
  writeRun(tenant, W, run as never);
  const waiting = await reserveSharedTurn(tenant, W, { author: owner.id, prompt: "then add tests", runId: "unused" });
  assert.equal(waiting.queued, true);

  const states: { busy: { turn: string; by: string } | null; waiting: { turn: string; by: string; mine: boolean }[]; turns: { id: string; status: string }[] }[] = [];
  const lines: { turn: string; seq: number; kind: string; text?: string; tool?: string; ok?: boolean }[] = [];
  const hub = sharedHub(tenant, W);
  await hub.ready;
  const leave = hub.subscribe({ reader: owner.id, state: (v) => void states.push(v as never), live: (l) => void lines.push(l) }, null);
  try {
    await until("the first state", () => states.length > 0);
    assert.equal(states[0]!.busy?.turn, first.turn.id);
    assert.deepEqual(states[0]!.waiting.map((w) => [w.turn, w.mine]), [[waiting.turn.id, true]]);
    assert.equal(states[0]!.busy?.by, ed.email, "named (the email: no name given)");

    // The run grows: words, a tool call with its output, a note.
    run.steps[0]!.events.push(
      { t: "1", type: "info", text: "note: cost so far $0.01" },
      { t: "2", type: "text", text: "Writing README.md" },
      { t: "3", type: "tool", text: "Write", call: "c1", io: { input: "SECRET-INPUT" } },
      { t: "4", type: "tool", text: "Write", call: "c1", ms: 3, io: { output: "SECRET-OUTPUT" } },
    );
    writeRun(tenant, W, run as never);
    await until("three live lines", () => lines.length >= 3);
    assert.deepEqual(lines.map((l) => [l.turn, l.seq, l.kind]), [
      [first.turn.id, 1, "text"],
      [first.turn.id, 2, "tool"],
      [first.turn.id, 3, "tool_end"],
    ]);
    assert.ok(!JSON.stringify(lines).includes("SECRET") && !JSON.stringify(lines).includes("cost"));

    // A second viewer resuming after seq 2 gets only what came after.
    const resumed: { seq: number }[] = [];
    const leave2 = hub.subscribe({ reader: ed.id, state: () => {}, live: (l) => void resumed.push(l) }, { turn: first.turn.id, seq: 2 });
    await until("the resumed line", () => resumed.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(resumed.map((l) => l.seq), [3]);
    leave2();

    // The run ends: the hub finishes the turn, and the owner's waiting turn starts, once, as its own run.
    run.status = "completed";
    (run as Record<string, unknown>).finishedAt = new Date().toISOString();
    run.steps[0]!.status = "completed";
    run.steps[0]!.events.push({ t: "5", type: "text", text: "README written." });
    (run.steps[0] as Record<string, unknown>).result = "README written.";
    writeRun(tenant, W, run as never);
    await until("the owner's turn running", () => states.at(-1)?.busy?.turn === waiting.turn.id);
    const last = states.at(-1)!;
    assert.equal(last.waiting.length, 0);
    assert.equal(last.turns.find((t) => t.id === first.turn.id)?.status, "done");
    const s = await readSharedAgent(tenant, W);
    // The turn holds the agent from the write that started it; its run record is made just after (startSharedRun).
    await until("the started turn's run", () => readRun(tenant, W, s.busy!.runId) !== null);
    const started = readRun(tenant, W, s.busy!.runId)!;
    assert.equal(started.payer, owner.id, "paid by its sender");
    assert.equal(started.context?.shared, true);
    assert.match(started.steps[0]!.instruction ?? "", new RegExp(`sent by owner@${tenant}\\.test`));
  } finally {
    leave();
    // Let the started turn's enqueue (its queue row) finish before the pool goes.
    await new Promise((r) => setTimeout(r, 1000));
    const { stopListening } = await import("@/platform/pg-listen");
    await stopListening();
    const { db } = await import("@/platform/db.ts");
    await db()?.end();
  }
});
