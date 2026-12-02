// The shared session's stream and send routes on Postgres (FOL-690, Codex r1):
// the stream is a person's (a console-audience session is refused, a support
// view is refused), a member removed while watching gets nothing after the
// next check, a hub closed while a read was in flight leaves no run watcher,
// and a retried queued send with the same Idempotency-Key says what the turn
// is now, not what it was.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --test tests/shared-stream-db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres", timeout: 90_000 };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-shared-stream-db-"));
process.env.FOLDRUN_SKIP_BREACH_CHECK = "1";
process.env.FOLDRUN_OPEN_SIGNUP = "1";
process.env.FOLDRUN_RUN_ISOLATION = "k8s";
delete process.env.FOLDRUN_RESEND_API_KEY;
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

const ORIGIN = "http://localhost:3900";
const W = "desk";

/** One pending read per reader: a read that lost a race to a timer is the next one used, so no chunk is dropped. */
const pendingReads = new WeakMap<ReadableStreamDefaultReader<Uint8Array>, Promise<ReadableStreamReadResult<Uint8Array>>>();
async function readOrNull(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number): Promise<ReadableStreamReadResult<Uint8Array> | null> {
  let p = pendingReads.get(reader);
  if (!p) {
    p = reader.read();
    pendingReads.set(reader, p);
  }
  const r = await Promise.race([p, new Promise<null>((res) => setTimeout(() => res(null), ms))]);
  if (r !== null) pendingReads.delete(reader);
  return r;
}

/** SSE frames of a response, as {event, data} (comments skipped), until `stop` says so or the deadline. */
async function frames(res: Response, stop: (all: { event: string; data: string }[]) => boolean, ms = 15_000) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const out: { event: string; data: string }[] = [];
  let buf = "";
  const end = Date.now() + ms;
  let closed = false;
  while (!stop(out) && Date.now() < end) {
    const r = await readOrNull(reader, 250);
    if (r === null) continue;
    if (r.done) {
      closed = true;
      break;
    }
    buf += dec.decode(r.value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data.push(line.slice(6));
      }
      if (data.length) out.push({ event, data: data.join("\n") });
    }
  }
  return { out, closed, reader };
}

test("the shared stream and send, as a person and only while a member (Codex r1)", opts, async () => {
  const { migrate } = await import("@/platform/db.ts");
  await migrate();
  // A shared turn's run is written in the database with its job (FOL-690, Codex r2): the records are there.
  const { registerPlatform } = await import("@/lib/platform");
  const { pgRecords } = await import("@/platform/records-pg");
  registerPlatform({ records: pgRecords({ routed: false }) });
  const users = await import("../server/users.ts");
  const { NextRequest } = await import("next/server");
  const { workspaceDir, writeRun, readRun } = await import("@/lib/store");
  const { reserveSharedTurn, readSharedAgent, SHARED_AGENT_NAME } = await import("@/platform/shared-agent");
  const { setStreamCheckMsForTests } = await import("../server/shared-access.ts");
  const { assertDashboardSession } = await import("../server/invite-reach.ts");
  const stream = await import("../app/v1/workspaces/[workspace]/shared-agent/stream/route.ts");
  const send = await import("../app/v1/workspaces/[workspace]/shared-agent/route.ts");
  const { finishShared } = await import("../server/shared-agent.ts");
  const stamp = Date.now().toString(36);
  const tenant = `strm${stamp}`;
  const owner = await users.createUser(`owner@${tenant}.test`, "a password long enough here 1", tenant, { request: "free" });
  const ed = await users.createUser(`ed@${tenant}.test`, "a password long enough here 2", tenant, { joining: true, role: "editor" });
  fs.mkdirSync(path.join(workspaceDir(tenant, W), "agents", SHARED_AGENT_NAME), { recursive: true });
  fs.writeFileSync(path.join(workspaceDir(tenant, W), "agents", SHARED_AGENT_NAME, "agent.md"), "---\nname: coder\n---\nYou code.\n");
  const params = { params: Promise.resolve({ workspace: W }) };
  const open = (cookie: string, signal?: AbortSignal) =>
    stream.GET(new NextRequest(`${ORIGIN}/v1/workspaces/${W}/shared-agent/stream`, { headers: { cookie: `${users.SESSION_COOKIE}=${cookie}` }, ...(signal ? { signal } : {}) }), params);
  const aborts: AbortController[] = [];
  try {
    // A session made for the operator console is no dashboard sign-in: refused before anything is read.
    const consoleSession = await users.mintSession(owner, null, { audience: "console" });
    const viaConsole = await open(consoleSession.value);
    assert.ok([401, 403].includes(viaConsole.status), `console session: ${viaConsole.status}`);
    assert.notEqual(viaConsole.headers.get("content-type"), "text/event-stream");
    // A support view (the hosted build's s1 token resolves to the owner, readOnly) is refused by the same check;
    // the public build has no live support view to sign in with, so the check itself is exercised.
    await assert.rejects(
      () => assertDashboardSession(new NextRequest(`${ORIGIN}/x`), { kind: "user", id: owner.id, name: "support:ops@foldrun.io", role: "owner", workspaces: null, readOnly: true }),
      /support view/,
    );
    // A dashboard session is a stream.
    const ownerDash = await users.mintSession(owner, null, {});
    const a0 = new AbortController();
    aborts.push(a0);
    const ok = await open(ownerDash.value, a0.signal);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type") ?? "", /text\/event-stream/);
    const first = await frames(ok, (all) => all.some((f) => f.event === "state"));
    assert.ok(first.out.some((f) => f.event === "state"));
    a0.abort();
    await first.reader.cancel().catch(() => {});

    // A member removed while watching: nothing after the next check, and the stream ends.
    setStreamCheckMsForTests(300);
    const edDash = await users.mintSession(ed, null, {});
    const a1 = new AbortController();
    aborts.push(a1);
    const edStream = await open(edDash.value, a1.signal);
    assert.equal(edStream.status, 200);
    const before = await frames(edStream, (all) => all.some((f) => f.event === "state"));
    assert.ok(before.out.length > 0);
    assert.ok(await users.removeMember(tenant, ed.id, owner.id));
    await new Promise((r) => setTimeout(r, 400));
    // The owner's turn: a new state for every viewer still allowed.
    const secret = "the owner's private prompt";
    const taken = await reserveSharedTurn(tenant, W, { author: owner.id, prompt: secret, runId: `run-${stamp}-o` });
    const after = await (async () => {
      const dec = new TextDecoder();
      let text = "";
      const end = Date.now() + 5_000;
      while (Date.now() < end) {
        const r = await readOrNull(before.reader, 250);
        if (r === null) continue;
        if (r.done) break;
        text += dec.decode(r.value, { stream: true });
      }
      return text;
    })();
    assert.ok(!after.includes(taken.turn.id) && !after.includes(secret), `a removed viewer got the new turn: ${after.slice(0, 300)}`);
    assert.match(after, /event: end\ndata: \{"reason":"access"\}/);
    a1.abort();
    // And a reconnect is refused.
    const again = await open(edDash.value);
    assert.ok(again.status >= 400, String(again.status));
    setStreamCheckMsForTests(null);

    // A hub closed while its first read was in flight leaves no run watcher (the owner's turn holds the agent).
    const { watchedRunsForTests } = await import("@/platform/run-notify");
    const { sharedHub } = await import("../server/shared-live.ts");
    {
      const watched = watchedRunsForTests();
      for (let i = 0; i < 5; i++) {
        const hub = sharedHub(tenant, W);
        // Its viewer leaves before the hub's first read is back: the hub closes with the read in flight.
        hub.subscribe({ reader: owner.id, state: () => {}, live: () => {} }, null)();
        await hub.ready.catch(() => {});
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(hub.closed(), true);
      }
      assert.equal(watchedRunsForTests(), watched, "no run watcher outlives its closed hub");
    }

    // A queued send retried with the same Idempotency-Key, after it started, says it is running (not queued).
    const runId = taken.turn.runId!;
    writeRun(tenant, W, {
      id: runId, flow: "adhoc:coder", status: "running", startedAt: new Date().toISOString(), finishedAt: null,
      context: { id: "shared", key: "k", shared: true },
      steps: [{ agent: "coder", instruction: "x", group: 1, optional: false, status: "running", events: [], costUsd: null }],
    } as never);
    await users.createUser(`cy@${tenant}.test`, "a password long enough here 3", tenant, { joining: true, role: "editor" });
    const cy = (await users.findUser(`cy@${tenant}.test`))!;
    const cyDash = await users.mintSession(cy, null, {});
    const post = () =>
      send.POST(
        new NextRequest(`${ORIGIN}/v1/workspaces/${W}/shared-agent`, {
          method: "POST",
          headers: { cookie: `${users.SESSION_COOKIE}=${cyDash.value}`, origin: ORIGIN, "content-type": "application/json", "idempotency-key": `k-${stamp}` },
          body: JSON.stringify({ prompt: "cy's turn" }),
        }),
        params,
      );
    const q = await post();
    assert.equal(q.status, 202, await q.clone().text());
    const qb = (await q.json()) as { turn: string; queued: boolean; runId: string | null };
    assert.equal(qb.queued, true);
    assert.equal(qb.runId, null);
    // The owner's run ends; Cy's turn starts.
    const r = readRun(tenant, W, runId)!;
    r.status = "completed";
    r.finishedAt = new Date().toISOString();
    r.steps[0]!.status = "completed";
    writeRun(tenant, W, r);
    await finishShared(tenant, W);
    const s = await readSharedAgent(tenant, W);
    assert.equal(s.busy?.turn, qb.turn, "Cy's turn holds the agent");
    const retry = await post();
    const rb = (await retry.json()) as { turn: string; queued: boolean; runId: string | null };
    assert.equal(rb.turn, qb.turn, "the same turn, not a second one");
    assert.equal(rb.queued, false, JSON.stringify(rb));
    assert.equal(rb.runId, s.busy?.runId);
    assert.equal((await readSharedAgent(tenant, W)).turns.filter((t) => t.prompt === "cy's turn").length, 1);

    // The same key with another body — another request id in it too — is 422, even though the queued answer is not kept.
    const other = await send.POST(
      new NextRequest(`${ORIGIN}/v1/workspaces/${W}/shared-agent`, {
        method: "POST",
        headers: { cookie: `${users.SESSION_COOKIE}=${cyDash.value}`, origin: ORIGIN, "content-type": "application/json", "idempotency-key": `k2-${stamp}` },
        body: JSON.stringify({ prompt: "cy's second", request: `req-a-${stamp}` }),
      }),
      params,
    );
    assert.equal(other.status, 202, await other.clone().text());
    assert.equal(((await other.json()) as { queued: boolean }).queued, true);
    const reused = await send.POST(
      new NextRequest(`${ORIGIN}/v1/workspaces/${W}/shared-agent`, {
        method: "POST",
        headers: { cookie: `${users.SESSION_COOKIE}=${cyDash.value}`, origin: ORIGIN, "content-type": "application/json", "idempotency-key": `k2-${stamp}` },
        body: JSON.stringify({ prompt: "cy's second", request: `req-b-${stamp}` }),
      }),
      params,
    );
    assert.equal(reused.status, 422, await reused.clone().text());
    assert.equal((await readSharedAgent(tenant, W)).waiting.filter((t) => t.author === cy.id).length, 1, "one waiting turn, not two");

    // A browser session revoked while it watches: `end`, and nothing newer.
    setStreamCheckMsForTests(300);
    const a2 = new AbortController();
    aborts.push(a2);
    const cyStream = await open(cyDash.value, a2.signal);
    assert.equal(cyStream.status, 200);
    const cyFirst = await frames(cyStream, (all) => all.some((f) => f.event === "state"));
    assert.ok(cyFirst.out.length > 0);
    assert.ok(await users.endSession(cy.id, cyDash.sessionId!));
    await new Promise((r) => setTimeout(r, 400));
    const ownerNote = "the owner's later prompt";
    const later = await reserveSharedTurn(tenant, W, { author: owner.id, prompt: ownerNote, runId: `run-${stamp}-later` });
    const dec = new TextDecoder();
    let cyText = "";
    for (const end = Date.now() + 4_000; Date.now() < end; ) {
      const r = await readOrNull(cyFirst.reader, 250);
      if (r === null) continue;
      if (r.done) break;
      cyText += dec.decode(r.value, { stream: true });
    }
    assert.ok(!cyText.includes(later.turn.id) && !cyText.includes(ownerNote), `a revoked session got the new turn: ${cyText.slice(0, 300)}`);
    assert.match(cyText, /event: end\ndata: \{"reason":"access"\}/);
    a2.abort();

    // The 10 s bound counts from when an answer was READ: an answer another stream read earlier is not a fresh one.
    setStreamCheckMsForTests(1_500);
    const ownerDash2 = await users.mintSession(owner, null, {});
    const edAgain = await users.createUser(`ed2@${tenant}.test`, "a password long enough here 4", tenant, { joining: true, role: "editor" });
    const ed2Dash = await users.mintSession(edAgain, null, {});
    void ownerDash2;
    const a3 = new AbortController();
    aborts.push(a3);
    const edS = await open(ed2Dash.value, a3.signal);
    assert.equal(edS.status, 200);
    const edFirst = await frames(edS, (all) => all.some((f) => f.event === "state"));
    const t0 = Date.now();
    assert.ok(edFirst.out.length > 0);
    // At +1000 a second stream of the same session reads an answer (the cache's), at +1100 ed2 is removed.
    const { stillReader } = await import("../server/shared-access.ts");
    const actor2 = { kind: "user" as const, id: edAgain.id, name: edAgain.email, role: "editor" as const, workspaces: null, credential: { session: ed2Dash.sessionId!, user: edAgain.id, stay: null } };
    await new Promise((r) => setTimeout(r, 1_000 - (Date.now() - t0)));
    assert.equal((await stillReader(tenant, W, actor2, true)).ok, true);
    await new Promise((r) => setTimeout(r, 1_100 - (Date.now() - t0)));
    assert.ok(await users.removeMember(tenant, edAgain.id, owner.id));
    // At +1600 a new state makes the stream check: it is handed that answer (read at +1000), good until +2500 — not
    // until +3100, as it would be counted from when it was handed out.
    await new Promise((r) => setTimeout(r, 1_600 - (Date.now() - t0)));
    await reserveSharedTurn(tenant, W, { author: owner.id, prompt: "a state change", runId: `run-${stamp}-t2` });
    await new Promise((r) => setTimeout(r, 2_650 - (Date.now() - t0)));
    const note3 = "a prompt after ed2 left";
    const t3 = await reserveSharedTurn(tenant, W, { author: owner.id, prompt: note3, runId: `run-${stamp}-t3` });
    let edText = "";
    for (const end = Date.now() + 2_500; Date.now() < end; ) {
      const r = await readOrNull(edFirst.reader, 250);
      if (r === null) continue;
      if (r.done) break;
      edText += dec.decode(r.value, { stream: true });
    }
    assert.ok(!edText.includes(t3.turn.id) && !edText.includes(note3), `a removed viewer got a frame past the bound: ${edText.slice(0, 300)}`);
    a3.abort();
    setStreamCheckMsForTests(null);

    // One viewer on two projects loses one: that stream ends, the other goes on (the answer is kept per project).
    setStreamCheckMsForTests(1_500);
    const W2 = "desk2";
    fs.mkdirSync(path.join(workspaceDir(tenant, W2), "agents", SHARED_AGENT_NAME), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir(tenant, W2), "agents", SHARED_AGENT_NAME, "agent.md"), "---\nname: coder\n---\nYou code.\n");
    const vee = await users.createUser(`vee@${tenant}.test`, "a password long enough here 5", tenant, { joining: true, role: "editor" });
    const veeDash = await users.mintSession(vee, null, {});
    const params2 = { params: Promise.resolve({ workspace: W2 }) };
    const openOn = (ws: string, p: typeof params, signal: AbortSignal) =>
      stream.GET(new NextRequest(`${ORIGIN}/v1/workspaces/${ws}/shared-agent/stream`, { headers: { cookie: `${users.SESSION_COOKIE}=${veeDash.value}` }, signal }), p);
    const a4 = new AbortController();
    const a5 = new AbortController();
    aborts.push(a4, a5);
    const onA = await openOn(W, params, a4.signal);
    const onB = await openOn(W2, params2, a5.signal);
    assert.equal(onA.status, 200);
    assert.equal(onB.status, 200);
    const fa = await frames(onA, (all) => all.some((f) => f.event === "state"));
    const fb = await frames(onB, (all) => all.some((f) => f.event === "state"));
    const v0 = Date.now();
    const { db: pgdb } = await import("@/platform/db.ts");
    await pgdb()!.query(`UPDATE users SET workspaces = $2::jsonb WHERE id = $1`, [vee.id, JSON.stringify([W])]);
    await new Promise((r) => setTimeout(r, 1_600 - (Date.now() - v0)));
    // A changes first (its check reads: still allowed on A), then B at once.
    const { cancelWaitingTurn } = await import("@/platform/shared-agent");
    await cancelWaitingTurn(tenant, W, later.turn.id, { author: owner.id, admin: true });
    await new Promise((r) => setTimeout(r, 150));
    const onBPrompt = "work on B";
    const tb = await reserveSharedTurn(tenant, W2, { author: owner.id, prompt: onBPrompt, runId: `run-${stamp}-vb` });
    const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>, ms: number) => {
      let text = "";
      for (const end = Date.now() + ms; Date.now() < end; ) {
        const r = await readOrNull(reader, 250);
        if (r === null) continue;
        if (r.done) break;
        text += dec.decode(r.value, { stream: true });
      }
      return text;
    };
    const [textA, textB] = await Promise.all([drain(fa.reader, 1_200), drain(fb.reader, 1_200)]);
    assert.ok(!textB.includes(tb.turn.id) && !textB.includes(onBPrompt), `B's stream got B's new turn: ${textB.slice(0, 200)}`);
    assert.match(textB, /event: end/);
    assert.doesNotMatch(textA, /event: end/, "A's stream goes on");
    a4.abort();
    a5.abort();
    setStreamCheckMsForTests(null);

    // A direct start that failed answers, when its request is sent again, that it did not start — never "running".
    const { setSharedStartFaultForTests } = await import("@/platform/queue");
    const W3 = "desk3";
    fs.mkdirSync(path.join(workspaceDir(tenant, W3), "agents", SHARED_AGENT_NAME), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir(tenant, W3), "agents", SHARED_AGENT_NAME, "agent.md"), "---\nname: coder\n---\nYou code.\n");
    const params3 = { params: Promise.resolve({ workspace: W3 }) };
    const ownerDash3 = await users.mintSession(owner, null, {});
    const post3 = (request: string) =>
      send.POST(
        new NextRequest(`${ORIGIN}/v1/workspaces/${W3}/shared-agent`, {
          method: "POST",
          headers: { cookie: `${users.SESSION_COOKIE}=${ownerDash3.value}`, origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "fails", request }),
        }),
        params3,
      );
    setSharedStartFaultForTests((at) => {
      if (at === "record") throw new Error("the database fell over");
    });
    try {
      const first3 = await post3(`req-fail-${stamp}`);
      assert.ok(first3.status >= 400, await first3.clone().text());
    } finally {
      setSharedStartFaultForTests(null);
    }
    const again3 = await post3(`req-fail-${stamp}`);
    const body3 = (await again3.clone().json()) as { code?: string; status?: string; queued?: boolean };
    assert.equal(again3.status, 409, JSON.stringify(body3));
    assert.equal(body3.code, "not_started");

    // Runs paused: a direct start waits (202 queued, `held`), and starts once the project is resumed.
    const { setPaused } = await import("@/platform/admin");
    await setPaused(tenant, W3, { pause: { by: "test" } });
    let heldTurn = "";
    try {
      const p4 = await post3(`req-held-${stamp}`);
      const b4 = (await p4.json()) as { queued: boolean; held?: string; turn: string };
      assert.equal(p4.status, 202);
      assert.equal(b4.queued, true);
      assert.match(b4.held ?? "", /paused/);
      heldTurn = b4.turn;
      assert.equal((await readSharedAgent(tenant, W3)).waiting[0]?.id, heldTurn);
    } finally {
      await setPaused(tenant, W3, { resume: { by: "test" } });
    }
    // Resuming tries it: no read or finish by hand (Codex r3).
    assert.equal((await readSharedAgent(tenant, W3)).busy?.turn, heldTurn);
    void finishShared;

    // A person whose first account was deleted: their membership became their primary row and kept its id, which
    // their sign-in carries. They follow the stream like anyone (Codex r3).
    const { db: pg } = await import("@/platform/db.ts");
    const moe = await users.createUser(`moe@${tenant}.test`, "a password long enough here 6", tenant, { joining: true, role: "editor" });
    const moved = `mem-moved-${stamp}`;
    await pg()!.query(`UPDATE users SET membership_id = $2 WHERE id = $1`, [moe.id, moved]);
    const moeDash = await users.mintSession({ ...moe, membership: moved }, null, {});
    const a6 = new AbortController();
    aborts.push(a6);
    const moeStream = await open(moeDash.value, a6.signal);
    assert.equal(moeStream.status, 200);
    const moeFirst = await frames(moeStream, (all) => all.some((f) => f.event === "state" || f.event === "end"));
    assert.ok(moeFirst.out.some((f) => f.event === "state"), `moe got: ${JSON.stringify(moeFirst.out).slice(0, 200)}`);
    assert.ok(!moeFirst.out.some((f) => f.event === "end"), "no end/access for a valid member");
    a6.abort();

    // A slow read: a yes that is older than the bound when it arrives is read again, never sent on (Codex r4).
    {
      setStreamCheckMsForTests(300);
      const { setAccessReadHookForTests } = await import("../server/shared-access.ts");
      const sid = await users.createUser(`sid@${tenant}.test`, "a password long enough here 7", tenant, { joining: true, role: "editor" });
      const sidDash = await users.mintSession(sid, null, {});
      const a7 = new AbortController();
      aborts.push(a7);
      const sidStream = await open(sidDash.value, a7.signal);
      assert.equal(sidStream.status, 200);
      const sidFirst = await frames(sidStream, (all) => all.some((f) => f.event === "state"));
      assert.ok(sidFirst.out.some((f) => f.event === "state"));
      // The next read finds the session live, then its answer is held back 500 ms while the session is revoked.
      let slowed = false;
      setAccessReadHookForTests(async () => {
        if (slowed) return;
        slowed = true;
        await users.endSession(sid.id, sidDash.sessionId!);
        await new Promise((r) => setTimeout(r, 500));
      });
      try {
        await new Promise((r) => setTimeout(r, 350));
        const slowNote = "a prompt sent while the read was slow";
        const ts = await reserveSharedTurn(tenant, W, { author: owner.id, prompt: slowNote, runId: `run-${stamp}-slow` });
        let sidText = "";
        for (const end = Date.now() + 3_000; Date.now() < end; ) {
          const r = await readOrNull(sidFirst.reader, 250);
          if (r === null) continue;
          if (r.done) break;
          sidText += dec.decode(r.value, { stream: true });
        }
        assert.ok(slowed, "the slow read happened");
        assert.ok(!sidText.includes(ts.turn.id) && !sidText.includes(slowNote), `sent on a stale yes: ${sidText.slice(0, 300)}`);
        assert.match(sidText, /event: end/);
        // The read a check itself asks for, slow: live when read, revoked before its answer is used. Not a yes.
        const sid2 = await users.mintSession(sid, null, {});
        const sidActor = { kind: "user" as const, id: sid.id, name: sid.email, role: "editor" as const, workspaces: null, credential: { session: sid2.sessionId!, user: sid.id, stay: null } };
        slowed = false;
        setAccessReadHookForTests(async () => {
          if (slowed) return;
          slowed = true;
          await users.endSession(sid.id, sid2.sessionId!);
          await new Promise((r) => setTimeout(r, 500));
        });
        const { stillReader } = await import("../server/shared-access.ts");
        const slowAnswer = await stillReader(tenant, W, sidActor);
        assert.ok(slowed);
        assert.equal(slowAnswer.ok, false, "a yes older than the bound when it arrived is read again");
      } finally {
        setAccessReadHookForTests(null);
        a7.abort();
        setStreamCheckMsForTests(null);
      }
    }

    // Fifty viewers joining one after another, counted from the first join (Codex r3, r4): each join reads that
    // viewer alone (one row), and the periodic check reads everyone once a period — never a full read per join.
    setStreamCheckMsForTests(500);
    const pool = pg()!;
    const realQuery = pool.query.bind(pool);
    let ones = 0;
    let batches = 0;
    let entries = 0;
    (pool as unknown as { query: (...a: unknown[]) => unknown }).query = (...a: unknown[]) => {
      const text = typeof a[0] === "string" ? a[0] : ((a[0] as { text?: string })?.text ?? "");
      if (text.includes("FROM sessions s WHERE s.id")) {
        const ids = (a[1] as unknown[] | undefined)?.[1];
        const n = Array.isArray(ids) ? ids.length : 1;
        entries += n;
        if (text.includes("access:one")) ones++;
        else batches++;
      }
      return (realQuery as (...x: unknown[]) => unknown)(...a);
    };
    try {
      const t = Date.now();
      const many: Awaited<ReturnType<typeof frames>>[] = [];
      for (let i = 0; i < 50; i++) {
        const sess = await users.mintSession(owner, null, {});
        const ac = new AbortController();
        aborts.push(ac);
        const r = await open(sess.value, ac.signal);
        assert.equal(r.status, 200);
        many.push(await frames(r, (all) => all.some((f) => f.event === "state")));
      }
      assert.equal(many.filter((m) => m.out.some((f) => f.event === "state")).length, 50);
      // Keep the streams read so their checks run, for four more periods.
      const t1 = Date.now();
      await Promise.all(many.map(async (m) => { for (const end = t1 + 2_000; Date.now() < end; ) await readOrNull(m.reader, 200); }));
      const periods = (Date.now() - t) / 500;
      assert.ok(ones <= 50, `${ones} one-row reads for 50 joins`);
      assert.ok(batches <= Math.ceil(periods) + 2, `${batches} full reads in ${periods.toFixed(1)} periods`);
      assert.ok(entries <= 50 + batches * 50, `${entries} viewer rows read`);
      assert.ok(batches >= 1, "still checked");
    } finally {
      (pool as unknown as { query: unknown }).query = realQuery;
      setStreamCheckMsForTests(null);
    }
  } finally {
    for (const a of aborts) a.abort();
    setStreamCheckMsForTests(null);
    await new Promise((r) => setTimeout(r, 1000));
    const { stopListening } = await import("@/platform/pg-listen");
    await stopListening();
    const { db } = await import("@/platform/db.ts");
    await db()?.end();
  }
});
