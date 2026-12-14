// The team library's versions (13 Dec 2026): GET /v1/library/<kind>/history
// lists and reads them in the project route's shape, paths on the kind's
// shelf; PUT takes a message and an ifMatch, so a restore from Versions is a
// named version and never overwrites a newer save.
//
//   node --import ./tests/register.mjs --test tests/library-history.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-lib-history-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_STORAGE_DRIVER;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ kind: string }> }) => Promise<Response>;
const shelf = (await import("../app/v1/library/[kind]/route.ts")) as unknown as { GET: Handler; PUT: Handler };
const history = (await import("../app/v1/library/[kind]/history/route.ts")) as unknown as { GET: Handler };

const { key } = await createApiKey("acme", "ops", "admin@acme.test", undefined, "admin", null);
const call = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://x${url}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (kind: string) => ({ params: Promise.resolve({ kind }) });
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const v1 = "---\nname: aweger\ndescription: first\n---\n";
const v2 = "---\nname: aweger\ndescription: second\n---\n";

test("a library file's saves are versions: listed, read in full, restored with ifMatch", async () => {
  assert.equal((await shelf.PUT(call("/v1/library/tools", "PUT", { path: "aweger/tool.md", content: v1 }), ctx("tools"))).status, 200);
  assert.equal((await shelf.PUT(call("/v1/library/tools", "PUT", { path: "aweger/tool.md", content: v2, message: "second try" }), ctx("tools"))).status, 200);
  assert.equal((await shelf.PUT(call("/v1/library/skills", "PUT", { path: "other/SKILL.md", content: "---\nname: other\n---\n" }), ctx("skills"))).status, 200);

  const read = (await (await shelf.GET(call("/v1/library/tools?path=aweger/tool.md"), ctx("tools"))).json()) as { content: string; sha256: string };
  assert.equal(read.sha256, sha(v2), "GET answers the sha256 a write holds the server to");

  const list = await history.GET(call("/v1/library/tools/history?path=aweger/tool.md"), ctx("tools"));
  assert.equal(list.status, 200);
  const { revisions } = (await list.json()) as { revisions: { id: string; message: string; paths: string[] }[] };
  assert.equal(revisions.length, 2, "both saves of that file, and nothing from another shelf");
  assert.equal(revisions[0].message, "second try", "the message a write gave names its version");
  assert.deepEqual(revisions[0].paths, ["aweger/tool.md"], "paths are on the kind's shelf, as every library route takes them");

  const first = revisions[1].id;
  const one = (await (await history.GET(call(`/v1/library/tools/history?id=${first}&path=aweger/tool.md`), ctx("tools"))).json()) as { files: { path: string; after: string; diff: unknown[] }[] };
  assert.equal(one.files.length, 1);
  assert.equal(one.files[0].after, v1);
  assert.ok(Array.isArray(one.files[0].diff));

  const otherShelf = (await (await history.GET(call("/v1/library/skills/history"), ctx("skills"))).json()) as { revisions: { id: string }[] };
  assert.equal((await history.GET(call(`/v1/library/skills/history?id=${first}`), ctx("skills"))).status, 404, "a version from another shelf is not this one's");
  assert.equal(otherShelf.revisions.length, 1);
  assert.equal((await history.GET(call("/v1/library/nope/history"), ctx("nope"))).status, 404);
  assert.equal((await history.GET(call("/v1/library/tools/history?path=../x"), ctx("tools"))).status, 400);

  // A restore read the file at v1's sha: it changed since, so it is refused and nothing is written.
  const stale = await shelf.PUT(call("/v1/library/tools", "PUT", { path: "aweger/tool.md", content: v1, message: "restored x from Versions", ifMatch: sha(v1) }), ctx("tools"));
  assert.equal(stale.status, 409);
  const fresh = await shelf.PUT(call("/v1/library/tools", "PUT", { path: "aweger/tool.md", content: v1, message: `restored ${first} from Versions`, ifMatch: sha(v2) }), ctx("tools"));
  assert.equal(fresh.status, 200, await fresh.clone().text());
  const after = (await (await history.GET(call("/v1/library/tools/history?path=aweger/tool.md"), ctx("tools"))).json()) as { revisions: { message: string }[] };
  assert.equal(after.revisions.length, 3, "the restore is itself a version");
  assert.equal(after.revisions[0].message, `restored ${first} from Versions`);
  assert.equal((await shelf.PUT(call("/v1/library/tools", "PUT", { path: "aweger/tool.md", content: v1, ifMatch: 7 }), ctx("tools"))).status, 400);
});
