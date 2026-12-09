// 9 Dec 2026, cloudhost's burst: a run start whose database was busy (the
// pool's connect timeout) was answered 400, and a 4xx is kept for the
// Idempotency-Key — so a retry under the same key got that 400 back for 24 h
// instead of a second try. A busy database is a 503 now, and a 5xx is never kept.
//
//   node --import ./tests/register.mjs --test tests/idempotency-db-busy.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-idem-busy-"));
delete process.env.FOLDRUN_REDIS_URL;
// The file stores only: never keys or runs in a database the shell points at.
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DATABASE_DIRECT_URL;

const { createApiKey } = await import("../server/auth.ts");
const { idempotent, resetIdempotencyMemory } = await import("../server/idempotency.ts");
const { errorResponse } = await import("../server/api.ts");

const req = (key: string, idem: string) =>
  new NextRequest("http://localhost:3900/v1/workspaces/desk/agents/coder/run", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "idempotency-key": idem, "content-type": "application/json" },
    body: JSON.stringify({ task: "go" }),
  });

test("a start that met a busy database is a 503 to retry, and its retry under the same key is tried again", async () => {
  resetIdempotencyMemory();
  const key = await createApiKey("idem-busy", "admin", undefined, undefined, "admin");
  let calls = 0;
  const original = console.log;
  console.log = () => {};
  try {
    const first = await idempotent(req(key.key, "start-1"), async () => {
      calls++;
      return errorResponse(new Error("timeout exceeded when trying to connect"));
    });
    assert.equal(first.status, 503, "the server's fault, not the caller's");
    assert.equal(first.headers.get("retry-after"), "3");
    const again = await idempotent(req(key.key, "start-1"), async () => {
      calls++;
      return NextResponse.json({ ok: true, runId: "run-1" });
    });
    assert.equal(again.headers.get("idempotent-replayed"), null, "not a replay of the failure");
    assert.equal(again.status, 200);
    assert.equal(calls, 2);
  } finally {
    console.log = original;
  }
});

test("a ?wait's 202 keeps its Location when it is replayed", async () => {
  resetIdempotencyMemory();
  const key = await createApiKey("idem-loc", "admin", undefined, undefined, "admin");
  const going = async () => NextResponse.json({ ok: false, runId: "run-9", timedOut: true }, { status: 202, headers: { location: "/v1/workspaces/desk/runs/run-9" } });
  await idempotent(req(key.key, "wait-1"), going);
  const again = await idempotent(req(key.key, "wait-1"), going);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(again.status, 202);
  assert.equal(again.headers.get("location"), "/v1/workspaces/desk/runs/run-9");
});


test("a start that left its run when the database turned busy names the run, and its keyed retry reads it back — never a second run (Codex r11, r12)", async () => {
  resetIdempotencyMemory();
  const key = await createApiKey("idem-recorded", "admin", undefined, undefined, "admin");
  let calls = 0;
  const original = console.log;
  console.log = () => {};
  try {
    const failed = new Error("timeout exceeded when trying to connect");
    // As platform queue.ts leftRun marks it.
    Object.defineProperty(failed, "runLeft", { value: "run-7", configurable: true, enumerable: false });
    const first = await idempotent(req(key.key, "start-7"), async () => {
      calls++;
      return errorResponse(failed);
    });
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), null, "nothing to try again: read the run");
    assert.equal(first.headers.get("x-foldrun-keep-replay"), null, "the marker is never sent out");
    const body = (await first.json()) as { runId?: string };
    assert.equal(body.runId, "run-7");
    const again = await idempotent(req(key.key, "start-7"), async () => {
      calls++;
      return NextResponse.json({ ok: true, runId: "run-8" });
    });
    assert.equal(again.headers.get("idempotent-replayed"), "true", "the same answer, the same run");
    assert.equal(((await again.json()) as { runId?: string }).runId, "run-7");
    assert.equal(calls, 1, "the start ran once");
  } finally {
    console.log = original;
  }
});

test("a change whose fate is unknown is kept for its key: the retry reads the same answer, never applies it twice (Codex r14)", async () => {
  resetIdempotencyMemory();
  const key = await createApiKey("idem-unknown", "admin", undefined, undefined, "admin");
  let calls = 0;
  const original = console.log;
  console.log = () => {};
  try {
    const lost = Object.assign(new Error("the records database did not answer within 3000 ms"), { code: "RECORDS_TIMEOUT", ms: 3000, outcome: "unknown" });
    const first = await idempotent(req(key.key, "start-u"), async () => {
      calls++;
      return errorResponse(lost);
    });
    assert.equal(first.status, 503);
    assert.match(await first.text(), /may or may not/);
    const again = await idempotent(req(key.key, "start-u"), async () => {
      calls++;
      return NextResponse.json({ ok: true, runId: "run-u2" });
    });
    assert.equal(again.headers.get("idempotent-replayed"), "true");
    assert.equal(calls, 1);
  } finally {
    console.log = original;
  }
});
