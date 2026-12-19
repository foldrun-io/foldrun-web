// The team library belongs to every workspace, so reading it takes every
// workspace (C-1.1, 16 Dec 2026): GET /v1/organization/<kind> (a list or a file),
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
const shelf = await import("../server/team-shelf.ts");
const history = await import("../server/team-shelf-history.ts");
const gallery = await import("../app/v1/organization/gallery/route.ts");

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

test("a key limited to some workspaces cannot list or read the account library; one with every workspace can", async () => {
  const put = await shelf.PUT(call(everyWs, "/v1/organization/tools", "PUT", { path: "aweger/tool.md", content: "---\nname: aweger\n---\n" }), "tools");
  assert.equal(put.status, 200);

  for (const url of ["/v1/organization/tools", "/v1/organization/tools?path=aweger/tool.md"]) {
    for (const key of [oneWs, oneWsViewer]) {
      const res = await shelf.GET(call(key, url), "tools");
      assert.equal(res.status, 403, url);
      const text = await res.text();
      assert.match(text, /every project in the organization/);
      assert.doesNotMatch(text, /aweger/, "the refusal names nothing from the library");
    }
    for (const key of [everyWs, viewerAll]) {
      assert.equal((await shelf.GET(call(key, url), "tools")).status, 200, url);
    }
  }
});

test("every shelf, its history and the gallery answer the same", async () => {
  for (const kind of ["tools", "skills", "hooks", "memory", "knowledge"]) {
    const base = `/v1/organization/${kind}`;
    assert.equal((await shelf.GET(call(oneWs, base), kind)).status, 403, kind);
    assert.equal((await history.GET(call(oneWs, `${base}/history`), kind)).status, 403, `${kind} history`);
    assert.equal((await history.GET(call(everyWs, `${base}/history`), kind)).status, 200, `${kind} history, every workspace`);
  }
  assert.equal((await gallery.GET(call(oneWs, "/v1/organization/gallery"))).status, 403);
  const allowed = await gallery.GET(call(everyWs, "/v1/organization/gallery"));
  assert.equal(allowed.status, 200);
  const { tools } = await allowed.json() as { tools: { name: string; metadata?: Record<string, unknown> }[] };
  assert.equal(tools.find((t) => t.name === "webapp-testing")?.metadata?.maintainer, "foldrun");
});

test("the retired scripts shelf and its history return 404", async () => {
  const url = "/v1/scripts";
  assert.equal((await shelf.GET(call(everyWs, url), "scripts")).status, 404);
  assert.equal((await shelf.PUT(call(everyWs, url, "PUT", { path: "old.py", content: "" }), "scripts")).status, 404);
  assert.equal((await history.GET(call(everyWs, url + "/history"), "scripts")).status, 404);
});

test("links use source read access and resolve only shelves visible to the caller", async () => {
  const project = await import("../app/v1/projects/[workspace]/links/route.ts");
  const library = await import("../app/v1/organization/library/links/route.ts");
  const { workspaceDir } = await import("@/lib/store");
  const { writeLibraryFile } = await import("@/lib/library");
  const folder = path.join(workspaceDir("acme", "mine"), "knowledge");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "start.md"), "Read [[shared]].");
  writeLibraryFile("acme", "knowledge", "shared.md", "Shared");
  const get = (key: string, workspace: string) => project.GET(call(key, `/v1/projects/${workspace}/links?path=knowledge/start.md`), { params: Promise.resolve({ workspace }) });
  assert.equal((await get(oneWsViewer, "other")).status, 403);
  const scoped = await get(oneWsViewer, "mine");
  const body = await scoped.json();
  assert.equal(scoped.status, 200, JSON.stringify(body));
  assert.equal(body.links[0].path, null);
  assert.equal((await (await get(viewerAll, "mine")).json()).links[0].path, "library/knowledge/shared.md");
  const url = "/v1/organization/library/links?path=knowledge/shared.md";
  assert.equal((await library.GET(call(oneWsViewer, url))).status, 403);
  assert.equal((await (await library.GET(call(viewerAll, url))).json()).backlinks[0].path, "projects/mine/knowledge/start.md");
});
