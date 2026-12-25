// …/snapshots — a folder sent for an agent on foldrun to work on (Part B3).
// The route: who may send, the size checks before the body is read, and the
// server's refusals whatever the client checked. Storage itself is tested in
// foldrun-platform tests/snapshots.test.ts.
//
//   node --import ./tests/register.mjs --test tests/snapshots-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-snapshots-route-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { packSnapshot } = await import("@/lib/snapshot-archive");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string }> }) => Promise<Response>;
const route = (await import("../app/v1/projects/[workspace]/snapshots/route.ts")) as unknown as { GET: Handler; POST: Handler; DELETE: Handler };

const TENANT = "acme";
for (const ws of ["desk", "other"]) {
  const p = path.join(DATA, TENANT, "workspaces", ws, "AGENTS.md");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `---\nname: ${ws}\n---\n`);
}
const { key: editor } = await createApiKey(TENANT, "editor", "owner@acme.test", undefined, "editor");
const { key: viewer } = await createApiKey(TENANT, "viewer", "owner@acme.test", undefined, "viewer");
const { key: otherOnly } = await createApiKey(TENANT, "other-only", "owner@acme.test", undefined, "editor", ["other"]);

const post = (ws: string, key: string, body: Uint8Array, headers: Record<string, string> = {}) =>
  route.POST(
    new NextRequest(`http://localhost/v1/projects/${ws}/snapshots`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/gzip", "content-length": String(body.length), ...headers },
      body: body as Uint8Array<ArrayBuffer>,
    }),
    { params: Promise.resolve({ workspace: ws }) },
  );
const f = (p: string, text: string) => ({ path: p, mode: 0o644, content: Buffer.from(text) });
const folder = packSnapshot([f("src/index.ts", "export const x = 1;\n"), f("README.md", "hi\n")]);

test("an editor sends a folder: 201 with its id; the same folder again is 200, reused", async () => {
  const r = await post("desk", editor, folder.archive);
  assert.equal(r.status, 201, await r.clone().text());
  const body = await r.json();
  assert.equal(body.snapshotId, folder.sha256);
  assert.equal(body.files, 2);
  assert.equal(body.reused, false);
  assert.ok(Date.parse(body.expiresAt) > Date.now());
  const again = await post("desk", editor, folder.archive);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).reused, true);
});

test("who may not: a viewer, a key held to another workspace; an unknown workspace is 404", async () => {
  assert.equal((await post("desk", viewer, folder.archive)).status, 403);
  assert.equal((await post("desk", otherOnly, folder.archive)).status, 403);
  assert.equal((await post("nosuch", editor, folder.archive)).status, 404);
  assert.equal((await post("desk", "fr_not_a_key", folder.archive)).status, 401);
});

test("refused before the body is read: no length (411), too large a length (413), an empty body (400)", async () => {
  const noLen = await route.POST(
    new NextRequest("http://localhost/v1/projects/desk/snapshots", { method: "POST", headers: { authorization: `Bearer ${editor}` }, body: new ReadableStream(), duplex: "half" } as never),
    { params: Promise.resolve({ workspace: "desk" }) },
  );
  assert.equal(noLen.status, 411);
  assert.equal((await post("desk", editor, folder.archive, { "content-length": String(51 * 1024 * 1024) })).status, 413);
  assert.equal((await post("desk", editor, new Uint8Array(0))).status, 400);
});

test("the server's own checks: not an archive, and a secret (named by file and line, never echoed) — 422", async () => {
  const junk = await post("desk", editor, Buffer.from("this is not a tarball"));
  assert.equal(junk.status, 422);
  assert.match((await junk.json()).error, /not a gzip/);
  const key = ["sk", "live", "abcdefghijklmnopqrstuvwxyzAB"].join("_");
  const leaky = packSnapshot([f("config.ts", `export const k = "${key}";\n`)]);
  const r = await post("desk", editor, leaky.archive);
  assert.equal(r.status, 422);
  const text = await r.text();
  assert.match(text, /config\.ts:1/);
  assert.ok(!text.includes(key), "the value is never sent back");
});

test("run an agent on a snapshot: refused without the k8s sandbox, for a bad or unknown id; otherwise on the record and pinned", async () => {
  const agentDir = path.join(DATA, TENANT, "workspaces", "desk", "agents", "coder");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "agent.md"), "---\nname: coder\ndescription: codes\n---\n\nCode.\n");
  const run = (await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts")) as unknown as {
    POST: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string; agent: string }> }) => Promise<Response>;
  };
  const start = (body: unknown) =>
    run.POST(
      new NextRequest("http://localhost/v1/projects/desk/agents/coder/run", { method: "POST", headers: { authorization: `Bearer ${editor}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ workspace: "desk", agent: "coder" }) },
    );
  const prev = process.env.FOLDRUN_RUN_ISOLATION;
  try {
    assert.equal((await start({ task: "fix", snapshot: "not-a-hash" })).status, 400);
    delete process.env.FOLDRUN_RUN_ISOLATION;
    const noSandbox = await start({ task: "fix", snapshot: folder.sha256 });
    assert.equal(noSandbox.status, 409, "in-process would work in the real folder");
    process.env.FOLDRUN_RUN_ISOLATION = "k8s";
    assert.equal((await start({ task: "fix", snapshot: "b".repeat(64) })).status, 404);
    const ok = await start({ task: "fix", snapshot: folder.sha256 });
    assert.equal(ok.status, 200, await ok.clone().text());
    const body = await ok.json();
    assert.equal(body.snapshot, folder.sha256);
    const { readRun } = await import("@/lib/store");
    assert.deepEqual(readRun(TENANT, "desk", body.runId)?.snapshot, { id: folder.sha256 });
    const { getSnapshot } = await import("@/platform/snapshots");
    assert.deepEqual((await getSnapshot(TENANT, "desk", folder.sha256))?.runIds, [body.runId], "pinned to the run");
  } finally {
    if (prev === undefined) delete process.env.FOLDRUN_RUN_ISOLATION;
    else process.env.FOLDRUN_RUN_ISOLATION = prev;
  }
});

const ask = (method: "GET" | "DELETE", ws: string, key: string, query = "") =>
  route[method](new NextRequest(`http://localhost/v1/projects/${ws}/snapshots${query}`, { method, headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: ws }) });

test("list: any member of the project, its own snapshots only, and the organization's use in numbers alone", async () => {
  const elsewhere = packSnapshot([f("other.txt", "theirs\n")]);
  assert.equal((await post("other", editor, elsewhere.archive)).status, 201);
  const r = await ask("GET", "desk", viewer);
  assert.equal(r.status, 200, await r.clone().text());
  const body = await r.json();
  assert.deepEqual(body.snapshots.map((s: { snapshotId: string }) => s.snapshotId), [folder.sha256]);
  assert.equal(body.total, 1);
  assert.deepEqual(Object.keys(body.organization).sort(), ["bytes", "maxBytes", "maxUnused", "unused"]);
  assert.ok(!JSON.stringify(body).includes(elsewhere.sha256), "another project's id is never shown");
  assert.equal((await ask("GET", "desk", otherOnly)).status, 403);
  assert.equal((await ask("GET", "nosuch", editor)).status, 404);
  for (const bad of ["0", "501", "x", "1.5", ""]) assert.equal((await ask("GET", "desk", viewer, `?limit=${bad}`)).status, 400, `limit=${bad}`);
});

test("delete: an editor, by id or before a moment, never by accident all of them", async () => {
  const sent = packSnapshot([f("gone.txt", "delete me\n")]);
  assert.equal((await post("desk", editor, sent.archive)).status, 201);
  const byId = `?id=${sent.sha256}`;
  assert.equal((await ask("DELETE", "desk", viewer, byId)).status, 403);
  assert.equal((await ask("DELETE", "desk", otherOnly, byId)).status, 403);
  for (const bad of ["", "?id=", "?before=", "?id=abc", "?before=yesterday", "?before=2026-12-10", "?before=2026-02-30T00:00:00Z", "?before=2020-01-01T00:00:00Z&before=2030-01-01T00:00:00Z", `${byId}&id=${sent.sha256}`, `${byId}&before=2026-12-10T00:00:00Z`])
    assert.equal((await ask("DELETE", "desk", editor, bad)).status, 400, bad || "nothing named");
  assert.equal((await ask("DELETE", "other", editor, byId)).status, 404, "not that project's");

  const r = await ask("DELETE", "desk", editor, byId);
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(await r.json(), { ok: true, deleted: [sent.sha256], kept: [], more: false });
  assert.equal((await ask("DELETE", "desk", editor, byId)).status, 404, "gone already");

  const none = await ask("DELETE", "desk", editor, "?before=2020-01-01T00:00:00Z");
  assert.deepEqual(await none.json(), { ok: true, deleted: [], kept: [], more: false });
});

test("delete: one a queued run works on is kept — 409 by id, named in kept by date", async () => {
  // The run test above left a queued run on `folder`.
  const r = await ask("DELETE", "desk", editor, `?id=${folder.sha256}`);
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /a run that has not ended/);
  const all = await ask("DELETE", "desk", editor, `?before=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
  assert.equal(all.status, 200);
  assert.deepEqual(await all.json(), { ok: true, deleted: [], kept: [{ snapshotId: folder.sha256, reason: "in_use" }], more: false });
});
