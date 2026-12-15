// A file a run saved holding one of its secrets (FOL-808): kept as written,
// opened only by editors and above, shared by nobody.
//
//   node --import ./tests/register.mjs --test tests/storage-secret-files.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-secret-files-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_WORKSPACE;
process.env.FOLDRUN_PUBLIC_URL = "https://files.example.test";
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { putFile, harvestFiles } = await import("../../foldrun-core/src/storage.ts");
const download = await import("../app/v1/workspaces/[workspace]/storage/download/route.ts");
const preview = await import("../app/v1/workspaces/[workspace]/storage/preview/route.ts");
const shares = await import("../app/v1/workspaces/[workspace]/shares/route.ts");
const extract = await import("../app/v1/workspaces/[workspace]/storage/extract/route.ts");

const T = "secret-co";
const ctx = { params: Promise.resolve({ workspace: "desk" }) };
const ws = path.join(process.env.FOLDRUN_DATA!, T, "workspaces", "desk");
const as = (key: string, url: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(url, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });

test.after(() => fs.rmSync(process.env.FOLDRUN_DATA!, { recursive: true, force: true }));

test("a viewer cannot download or preview a marked file, an editor can, and nobody can share it", async () => {
  fs.mkdirSync(path.join(ws, "storage"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  await putFile(T, "desk", "report.txt", Buffer.from("all fine"), "run:r0");
  fs.writeFileSync(path.join(ws, "storage", "debug.txt"), "token=abc");
  await harvestFiles(T, "desk", "run:r1", { check: async (b) => (b.toString().includes("token=") ? "it holds the secret CRM_TOKEN" : null) });

  const { key: viewer } = await createApiKey(T, "viewer", "v@x.test", undefined, "viewer");
  const { key: editor } = await createApiKey(T, "editor", "e@x.test", undefined, "editor");
  const dl = (key: string, rel: string) => download.GET(as(key, `http://x/v1/workspaces/desk/storage/download?path=${rel}`), ctx);
  const pv = (key: string, rel: string) => preview.GET(as(key, `http://x/v1/workspaces/desk/storage/preview?path=${rel}`), ctx);

  const refused = await dl(viewer, "debug.txt");
  assert.equal(refused.status, 403);
  const why = (await refused.json()).error as string;
  assert.match(why, /holds a secret \(it holds the secret CRM_TOKEN\); only editors and above can open it/);
  assert.ok(!why.includes("token=abc"));
  assert.equal((await pv(viewer, "debug.txt")).status, 403);
  assert.equal((await dl(viewer, "report.txt")).status, 200, "an unmarked file is a viewer's as before");

  const ok = await dl(editor, "debug.txt");
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "token=abc", "kept as written");
  assert.equal((await pv(editor, "debug.txt")).status, 200);

  // Its text is never extracted, for anyone: a job's result is any member's
  // to read, and a text beside it would carry no mark.
  const x = await extract.POST(as(editor, "http://x/v1/workspaces/desk/storage/extract", { method: "POST", body: { path: "debug.txt", write: false } }), ctx);
  assert.equal(x.status, 409);
  assert.match((await x.json()).error, /its text is not extracted — download it/);

  const share = await shares.POST(as(editor, "http://x/v1/workspaces/desk/shares", { method: "POST", body: { path: "storage/debug.txt" } }), ctx);
  assert.equal(share.status, 409);
  assert.match((await share.json()).error, /cannot be shared: it holds the secret CRM_TOKEN/);
});

test("a read-only caller (a support view) cannot open a marked file whatever its role", async () => {
  const { assertMayReadFile } = await import("../server/secret-files.ts");
  const marked = { path: "debug.txt", secret: "it holds the secret CRM_TOKEN" };
  assert.throws(() => assertMayReadFile(marked, { role: "owner", readOnly: true }), /only editors and above can open it/);
  assert.doesNotThrow(() => assertMayReadFile(marked, { role: "editor" }));
  assert.doesNotThrow(() => assertMayReadFile({ path: "fine.txt" }, { role: "viewer", readOnly: true }));
});
