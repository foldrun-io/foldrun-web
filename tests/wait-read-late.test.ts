// A read that the pool keeps waiting is held to the wait's deadline too
// (Codex r3 on the cloudhost burst fix, 9 Dec 2026): with a moment left and a
// running record in hand, the read used to be awaited however long it took,
// so a pool timing out after five seconds answered a late 503 in place of the
// promised 202 with the run's Location.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/wait-read-late.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-wait-late-"));
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DATABASE_DIRECT_URL;

const storeUrl = import.meta.resolve("@/lib/store");
const realStore = await import(storeUrl);
let readFails = false;
mock.module(storeUrl, {
  namedExports: {
    ...realStore,
    // As a busy pool does: no answer for five seconds, then its timeout.
    readRunAsync: () => readFails
      ? Promise.reject(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED", syscall: "connect" }))
      : new Promise((_, no) => setTimeout(() => no(new Error("timeout exceeded when trying to connect")), 5_000)),
  },
});

const { NextRequest } = await import("next/server");
const { markArrival, waitAndRespond } = await import("../server/wait.ts");

test("a read still waiting at the deadline answers the 202 with the record in hand, on time", async () => {
  const running = { id: "run-slow", status: "running", steps: [], flow: "adhoc:coder", startedAt: new Date().toISOString() } as never;
  const req = new NextRequest("http://localhost:3900/v1/workspaces/desk/runs/run-slow?wait=true&timeout=1");
  markArrival(req);
  const t0 = Date.now();
  const res = await waitAndRespond(req, "acme", "desk", running, { role: "admin" });
  assert.ok(Date.now() - t0 < 2_000, `answered at ${Date.now() - t0} ms, not when the read gave up`);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("location"), "/v1/workspaces/desk/runs/run-slow");
});

test("a read that fails after the run exists answers the 202 with its id and Location, never an error a keyed retry would start again (Codex r6)", async () => {
  readFails = true;
  try {
    const running = { id: "run-refused", status: "running", steps: [], flow: "adhoc:coder", startedAt: new Date().toISOString() } as never;
    const req = new NextRequest("http://localhost:3900/v1/workspaces/desk/runs/run-refused?wait=true&timeout=30");
    markArrival(req);
    const res = await waitAndRespond(req, "acme", "desk", running, { role: "admin" });
    assert.equal(res.status, 202);
    assert.equal(((await res.json()) as { runId?: string }).runId, "run-refused");
    assert.equal(res.headers.get("location"), "/v1/workspaces/desk/runs/run-refused");
  } finally {
    readFails = false;
  }
});
