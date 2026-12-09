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

