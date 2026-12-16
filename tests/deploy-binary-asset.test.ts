// A skill's attachment (an image, a PDF) is deployed as base64 and lands
// byte for byte; any other encoding, or base64 on a file that is not a skill
// attachment, is refused before anything is written.
//
//   node --import ./tests/register.mjs --test tests/deploy-binary-asset.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-deploy-binary-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
const { NextRequest } = await import("next/server");
const { POST } = await import("../app/v1/workspaces/[workspace]/deploy/route.ts");
const { createApiKey } = await import("../server/auth.ts");

const base = [
  { path: "AGENTS.md", content: "---\nname: desk\n---\n\nA desk.\n" },
  { path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes things\n---\n\nWrite.\n" },
  { path: "skills/brand/SKILL.md", content: "---\nname: brand\ndescription: the house look\n---\n\nUse logo.png.\n" },
];
const BYTES = Buffer.from(Array.from({ length: 256 }, (_, i) => i));

const { key } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
const deploy = (files: object[]) =>
  POST(
    new NextRequest("http://x/v1/workspaces/desk/deploy", {
      method: "POST",
      headers: { "foldrun-version": "2026-12-17", authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ files }),
    }),
    { params: Promise.resolve({ workspace: "desk" }) },
  );
const ws = path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk");

test("a skill's binary attachment sent as base64 lands byte for byte", async () => {
  const res = await deploy([...base, { path: "skills/brand/logo.png", content: BYTES.toString("base64"), encoding: "base64" }]);
  assert.equal(res.status, 200, await res.text());
  assert.ok(fs.readFileSync(path.join(ws, "skills/brand/logo.png")).equals(BYTES));
});

test("an unknown encoding is refused 400", async () => {
  const res = await deploy([...base, { path: "skills/brand/logo.png", content: "AAA=", encoding: "hex" }]);
  assert.equal(res.status, 400);
});

test("base64 on a file that is not a skill attachment is refused, and nothing is written", async () => {
  const res = await deploy([...base, { path: "agents/writer/notes.md", content: Buffer.from("hi").toString("base64"), encoding: "base64" }]);
  assert.ok(res.status >= 400, String(res.status));
  assert.ok(!fs.existsSync(path.join(ws, "agents/writer/notes.md")));
});

test("10 MiB is measured after decoding base64 and encoding text as UTF-8", async () => {
  const text = [...base, { path: "skills/brand/readme.txt", content: "é" }];
  const size = 10 * 1024 * 1024 - text.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
  const files = (n: number) => [...text, { path: "skills/brand/logo.png", content: Buffer.alloc(n, 255).toString("base64"), encoding: "base64" }];
  const ok = await deploy(files(size));
  assert.equal(ok.status, 200, await ok.text());
  assert.equal(fs.statSync(path.join(ws, "skills/brand/logo.png")).size, size);
  assert.equal((await deploy(files(size + 1))).status, 413);
});

test("restore previews describe both versions by size and hash, and a legacy tree preserves assets", async () => {
  const { planRestore, applyRestore } = await import("../server/restore.ts");
  const { deployWorkspace } = await import("@/lib/deploy");
  const { createHash } = await import("node:crypto");
  const rel = "skills/brand/logo.png";
  const files = (bytes: Buffer) => [...base, { path: rel, content: bytes.toString("base64"), encoding: "base64" as const }];
  const first = Buffer.from([255, 0]);
  const current = Buffer.from([128, 1, 2]);
  const changed = [...files(current), { path: "skills/brand/notes.md", content: "New\n" }];
  assert.ok(deployWorkspace("acme", "logos", files(first), { commit: "abc1234" }).applied);
  assert.ok(deployWorkspace("acme", "logos", changed, { commit: "def5678" }).applied);
  const plan = await planRestore("acme", "logos", "abc1234");
  const diff = plan.files.find((f) => f.path === rel)!.diff;
  for (const [kind, bytes] of [["add", first], ["del", current]] as const) {
    const hash = createHash("sha256").update(bytes).digest("hex");
    assert.ok(diff.some((op) => op.kind === kind && op.text.includes(`${bytes.length} bytes, sha256 ${hash}`)), JSON.stringify(diff));
  }
  const manifest = path.join(process.env.FOLDRUN_DATA!, "acme/.history/logos/trees/abc1234.json");
  const tree = JSON.parse(fs.readFileSync(manifest, "utf8"));
  delete tree.files[rel];
  fs.writeFileSync(manifest, JSON.stringify({ v: 1, files: tree.files }));
  const legacy = await planRestore("acme", "logos", "abc1234");
  assert.deepEqual(legacy.removed, ["skills/brand/notes.md"]);
  assert.ok((await applyRestore("acme", "logos", "abc1234", { by: "test", expectRemoved: legacy.removed })).applied);
  assert.deepEqual(fs.readFileSync(path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/logos", rel)), current);
});
