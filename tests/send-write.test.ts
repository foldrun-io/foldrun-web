// A write that did not happen is said, in the server's own words where it gave
// any: stop, delete, take back and update once ignored the answer and looked
// as if they had worked (25 Dec 2026).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sendWrite } from "../components/send-write";

const answering = async (answer: () => Promise<Response>) => {
  const real = globalThis.fetch;
  globalThis.fetch = answer as typeof fetch;
  try {
    return await sendWrite("/v1/x", { method: "POST" });
  } finally {
    globalThis.fetch = real;
  }
};

test("done is null; a refusal carries the server's reason", async () => {
  assert.equal(await answering(async () => new Response(null, { status: 204 })), null);
  assert.equal(await answering(async () => Response.json({ error: "ask an admin" }, { status: 403 })), "ask an admin");
  assert.equal(await answering(async () => Response.json({ error: { type: "x", message: "busy" } }, { status: 503 })), "busy");
  assert.match((await answering(async () => new Response("<html>", { status: 502 })))!, /502/);
});

test("a server that cannot be reached is said, not thrown", async () => {
  assert.ok(await answering(async () => { throw new TypeError("Failed to fetch"); }));
});

test("the buttons that ignored the answer read it now", () => {
  const read = (p: string) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("app/dashboard/[workspace]/live-run.tsx"), /await sendWrite\(`\/v1\/projects\/\$\{workspace\}\/runs\/\$\{run\.id\}\/stop`/);
  assert.match(read("app/dashboard/library/manage.tsx"), /await sendWrite\(teamShelfPath/);
  assert.match(read("app/dashboard/library/gallery-drift.tsx"), /await sendWrite\("\/v1\/organization\/gallery"/);
  assert.match(read("components/shared-agent-live.tsx"), /await sendWrite\(`\$\{base\}\/stop`/);
  assert.match(read("app/dashboard/settings/connections.tsx"), /if \(!res\?\.ok\) \{\s*setError\(\$t\("settings\.connections\.couldNotDelete"/);
});
