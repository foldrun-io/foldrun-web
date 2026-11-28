// FOL-479: the liveness and readiness probes never ask the database.
//
//   node --import ./tests/register.mjs --test tests/probe-live-ready.test.ts
//
// The database address below is a closed port: if either route touched it,
// the call would fail or wait out a connection timeout instead of answering
// at once.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-live-ready-"));
process.env.FOLDRUN_DATABASE_URL = "postgres://nobody@127.0.0.1:1/none";
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;

const { NextRequest } = await import("next/server");
const { GET: livez } = await import("../app/livez/route.ts");
const { GET: readyz } = await import("../app/readyz/route.ts");
const { markBooted, bootComplete } = await import("@/platform/boot");
const { proxy } = await import("../proxy.ts");

const quickly = async <T>(p: Promise<T> | T, ms = 1000): Promise<T> =>
  Promise.race([Promise.resolve(p), new Promise<never>((_, no) => setTimeout(() => no(new Error(`still waiting after ${ms} ms`)), ms).unref())]);

test("livez: ok, at once, with the database unreachable and boot unfinished", async () => {
  assert.equal(bootComplete(), false);
  const res = await quickly(livez());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("readyz: 503 while starting, 200 once boot finished, and it stays 200", async () => {
  const before = await quickly(readyz());
  assert.equal(before.status, 503);
  assert.equal(await before.text(), "starting");
  markBooted();
  for (let i = 0; i < 3; i++) {
    const after = await quickly(readyz());
    assert.equal(after.status, 200, "ready stays ready: a busy database later does not change it");
    assert.equal(await after.text(), "ready");
  }
});

test("neither probe is refused or counted by the proxy, with no credential", async () => {
  for (const p of ["/livez", "/readyz"]) {
    const res = await quickly(proxy(new NextRequest(`http://localhost:3900${p}`)));
    assert.equal(res.headers.get("x-middleware-next"), "1", `${p} reaches its route`);
  }
});
