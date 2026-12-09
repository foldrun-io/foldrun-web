// A keyed request whose caller lookup meets a busy database (Codex r2 on the
// cloudhost burst fix, 9 Dec 2026): idempotent() looks the caller up before
// any route's try, so a pool timeout there rejected the POST and the caller
// got a framework error — no 503, no Retry-After.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/idempotency-auth-busy.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-idem-auth-"));
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DATABASE_URL;

const authUrl = new URL("../server/auth.ts", import.meta.url).href;
const realAuth = await import(authUrl);
mock.module(authUrl, {
  namedExports: {
    ...realAuth,
    resolveTenant: async () => {
      throw new Error("timeout exceeded when trying to connect");
    },
  },
});

const { NextRequest, NextResponse } = await import("next/server");
const { idempotent } = await import("../server/idempotency.ts");

test("the caller's lookup failing on a busy database is a 503 with Retry-After", async () => {
  const original = console.log;
  console.log = () => {};
  try {
    const req = new NextRequest("http://localhost:3900/v1/workspaces/desk/agents/coder/run", { method: "POST", headers: { authorization: "Bearer mda_x", "idempotency-key": "k-1" }, body: "{}" });
    const res = await idempotent(req, async () => NextResponse.json({ ok: true }));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "3");
  } finally {
    console.log = original;
  }
});
