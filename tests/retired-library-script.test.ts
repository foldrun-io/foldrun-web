import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("retired library scripts keep their full UTF-8 source behind the preview limit", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retired-library-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  process.env.FOLDRUN_DATA = root;
  delete process.env.FOLDRUN_DATABASE_URL;
  delete process.env.FOLDRUN_DEV_NO_AUTH;
  const { readRetiredLibraryScript } = await import("../server/retired-library-script.ts");
  const dir = path.join(root, "acme/library/scripts");
  fs.mkdirSync(dir, { recursive: true });
  const source = ("# é".repeat(30) + "\n").repeat(5000);
  fs.writeFileSync(path.join(dir, "report.py"), source);
  assert.deepEqual(readRetiredLibraryScript("acme", "report.py", 512 * 1024), { tooLarge: true });
  assert.equal(readRetiredLibraryScript("acme", "report.py")?.text, source);
  fs.writeFileSync(path.join(dir, ".env"), "secret");
  fs.writeFileSync(path.join(dir, "invalid.sh"), Buffer.from([0xff]));
  fs.symlinkSync(path.join(dir, "report.py"), path.join(dir, "link.py"));
  for (const rel of [".env", "invalid.sh", "link.py", "../scripts/report.py"]) {
    assert.equal(readRetiredLibraryScript("acme", rel), null);
  }

  const { NextRequest } = await import("next/server");
  const { GET } = await import("../app/dashboard/library/files/download/route.ts");
  const { createApiKey } = await import("../server/auth.ts");
  const full = await createApiKey("acme", "full", undefined, undefined, "admin");
  const scoped = await createApiKey("acme", "scoped", undefined, undefined, "admin", ["desk"]);
  const retrieve = (rel: string, key: string) => GET(new NextRequest("http://localhost/dashboard/library/files/download?path=" + encodeURIComponent(rel), {
    headers: { authorization: "Bearer " + key },
  }));
  assert.equal((await retrieve("report.py", scoped.key)).status, 403);
  assert.equal((await retrieve(".env", full.key)).status, 404);
  assert.equal((await retrieve("invalid.sh", full.key)).status, 404);
  const download = await retrieve("report.py", full.key);
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition")!, /attachment/);
  assert.equal(await download.text(), source);
});
