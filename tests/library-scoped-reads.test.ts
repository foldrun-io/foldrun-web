// The team library belongs to every workspace, so reading it takes every
// workspace (C-1.1, 16 Dec 2026): GET /v1/library/<kind> (a list or a file),
// its /history and /gallery refuse a key limited to some workspaces with 403,
// as the library's writes already did. A key with every workspace reads as ever.
//
//   node --import ./tests/register.mjs --test tests/library-scoped-reads.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-lib-scoped-"));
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
const gallery = (await import("../app/v1/library/gallery/route.ts")) as unknown as { GET: Handler };

const { key: everyWs } = await createApiKey("acme", "all", "admin@acme.test", undefined, "admin", null);
const { key: viewerAll } = await createApiKey("acme", "viewer", "v@acme.test", undefined, "viewer", null);
const { key: oneWs } = await createApiKey("acme", "one desk", "desk@acme.test", undefined, "admin", ["mine"]);
const { key: oneWsViewer } = await createApiKey("acme", "one desk viewer", "dv@acme.test", undefined, "viewer", ["mine"]);

const call = (key: string, url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://x${url}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (kind: string) => ({ params: Promise.resolve({ kind }) });

test("a key limited to some workspaces cannot list or read the account library; one with every workspace can", async () => {
  const put = await shelf.PUT(call(everyWs, "/v1/library/tools", "PUT", { path: "aweger/tool.md", content: "---\nname: aweger\n---\n" }), ctx("tools"));
  assert.equal(put.status, 200);

  for (const url of ["/v1/library/tools", "/v1/library/tools?path=aweger/tool.md"]) {
    for (const key of [oneWs, oneWsViewer]) {
      const res = await shelf.GET(call(key, url), ctx("tools"));
      assert.equal(res.status, 403, url);
      const text = await res.text();
      assert.match(text, /every workspace/);
      assert.doesNotMatch(text, /aweger/, "the refusal names nothing from the library");
    }
    for (const key of [everyWs, viewerAll]) {
      assert.equal((await shelf.GET(call(key, url), ctx("tools"))).status, 200, url);
    }
  }
});

test("every shelf, its history and the gallery answer the same", async () => {
  for (const kind of ["tools", "skills", "hooks"]) {
    assert.equal((await shelf.GET(call(oneWs, `/v1/library/${kind}`), ctx(kind))).status, 403, kind);
    assert.equal((await history.GET(call(oneWs, `/v1/library/${kind}/history`), ctx(kind))).status, 403, `${kind} history`);
    assert.equal((await history.GET(call(everyWs, `/v1/library/${kind}/history`), ctx(kind))).status, 200, `${kind} history, every workspace`);
  }
  assert.equal((await gallery.GET(call(oneWs, "/v1/library/gallery"), ctx("gallery"))).status, 403);
  const allowed = await gallery.GET(call(everyWs, "/v1/library/gallery"), ctx("gallery"));
  assert.equal(allowed.status, 200);
  const { tools } = await allowed.json() as { tools: { name: string; metadata?: Record<string, unknown> }[] };
  assert.equal(tools.find((t) => t.name === "webapp-testing")?.metadata?.maintainer, "foldrun");
});

test("the retired scripts shelf and its history return 404", async () => {
  const url = "/v1/library/scripts";
  assert.equal((await shelf.GET(call(everyWs, url), ctx("scripts"))).status, 404);
  assert.equal((await shelf.PUT(call(everyWs, url, "PUT", { path: "old.py", content: "" }), ctx("scripts"))).status, 404);
  assert.equal((await history.GET(call(everyWs, url + "/history"), ctx("scripts"))).status, 404);
});
