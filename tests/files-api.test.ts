// /v1/files in Anthropic's shape over a project's storage (plan foldrun-infra
// docs/anthropic-api-plan.md, F1): upload, list, get, content, delete; the
// project from the key or `anthropic-workspace-id`; expiry folded in the id.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/files-api.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-files-api-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_STORAGE_DRIVER;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const fence = await import("@/platform/project-move-fence");
let deskGeneration = "";
mock.module(import.meta.resolve("@/platform/project-move-fence"), {
  namedExports: { ...fence, projectMoveGeneration: (tenant: string, workspace: string) => tenant === "acme" && workspace === "desk" ? deskGeneration : "" },
});
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
type Ctx = { params: Promise<{ id: string }> };
const files = (await import("../app/v1/files/route.ts")) as unknown as { GET: (r: Req) => Promise<Response>; POST: (r: Req) => Promise<Response> };
const one = (await import("../app/v1/files/[id]/route.ts")) as unknown as Record<"GET" | "DELETE", (r: Req, c: Ctx) => Promise<Response>>;
const content = (await import("../app/v1/files/[id]/content/route.ts")) as unknown as { GET: (r: Req, c: Ctx) => Promise<Response> };
const { listStorage, putFile } = await import("@/lib/storage");
const { newFileId, parseFileId, fileNameOf, apiFilePath } = await import("@/lib/api-files");

const TENANT = "acme";
const mk = (name: string) => {
  const dir = path.join(DATA, TENANT, "workspaces", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${name}\n---\n`);
};
mk("desk");
mk("lab");

const { key: admin } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");
const { key: deskOnly } = await createApiKey(TENANT, "desk-only", "owner@acme.test", undefined, "editor", ["desk"]);
const { key: viewer } = await createApiKey(TENANT, "viewer", "owner@acme.test", undefined, "viewer", ["desk"]);

const call = (url: string, init: { method?: string; key?: string; project?: string; body?: FormData } = {}) => {
  const key = init.key ?? admin;
  const headers: Record<string, string> = { authorization: `Bearer ${key}` };
  if (init.project) headers["anthropic-workspace-id"] = init.project;
  const req = new Request(`http://localhost${url}`, { method: init.method ?? "GET", headers, ...(init.body ? { body: init.body } : {}) });
  return new NextRequest(req);
};
const ctx = (file_id: string): Ctx => ({ params: Promise.resolve({ id: file_id }) });
const form = (name: string | null, bytes: string, type = "text/plain", extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.append("file", new Blob([bytes], { type }), name ?? "");
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};
const upload = (name: string | null, bytes: string, opts: { key?: string; project?: string; type?: string; extra?: Record<string, string> } = {}) =>
  files.POST(call("/v1/files", { method: "POST", key: opts.key, project: opts.project, body: form(name, bytes, opts.type, opts.extra) }));

test("ids: random, with the expiry folded in, and only ours parse", () => {
  const a = newFileId();
  assert.match(a, /^file_[a-z2-7]{24}$/);
  assert.notEqual(a, newFileId());
  const b = newFileId(1_900_000_000);
  assert.equal(parseFileId(b)?.expiresAt, 1_900_000_000);
  for (const bad of ["file_x", "file_ABC", "../x", "file_" + "a".repeat(24) + "/x", 7, null]) assert.equal(parseFileId(bad), null);
});

test("names: the last part kept, a type's extension added, Anthropic's refusals", () => {
  assert.equal(fileNameOf("dir/report.pdf", "application/pdf"), "report.pdf");
  assert.equal(fileNameOf("C:\\tmp\\a.txt", ""), "a.txt");
  assert.equal(fileNameOf("", "image/png"), "unnamed.png");
  assert.equal(fileNameOf(null, ""), "unnamed");
  assert.equal(fileNameOf("README", "text/plain"), "README", "a name given is kept as given");
  for (const bad of ["a|b.txt", "a?b", "x\u0001.txt", "a".repeat(256)]) assert.throws(() => fileNameOf(bad, ""), /invalid file name/);
});

test("a team-wide key must name the project, even in a team of one: no guess from a list that may lag", async () => {
  const r = await upload("a.txt", "hello");
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(await r.json()), /anthropic-workspace-id/);
  const ok = await upload("a.txt", "hello", { project: "desk" });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.type, "file");
  assert.match(body.id, /^file_[a-z2-7]{24}$/);
  assert.equal(body.filename, "a.txt");
  assert.equal(body.mime_type, "text/plain");
  assert.equal(body.size_bytes, 5);
  assert.equal(body.downloadable, true);
  assert.equal(body.expires_at, null);
  assert.ok(!Number.isNaN(Date.parse(body.created_at)));
  // It is a stored file of the project, at api-files/<id>/<name>.
  assert.ok(listStorage(TENANT, "desk").some((f) => f.path === `api-files/${body.id}/a.txt`));
  assert.equal(listStorage(TENANT, "lab").length, 0);
});

test("a key scoped to one project needs no header; another project it is not given is refused", async () => {
  const ok = await upload("b.txt", "bee", { key: deskOnly });
  assert.equal(ok.status, 200);
  assert.equal((await upload("b.txt", "bee", { key: deskOnly, project: "lab" })).status, 403);
  assert.equal((await upload("b.txt", "bee", { project: "nowhere" })).status, 404);
});

test("content: the bytes, as an attachment with the type forced", async () => {
  const up = await (await upload("page.html", "<script>x</script>", { key: deskOnly, type: "text/html" })).json();
  const r = await content.GET(call(`/v1/files/${up.id}/content`, { key: deskOnly }), ctx(up.id));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "<script>x</script>");
  assert.match(r.headers.get("content-disposition") ?? "", /^attachment/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

test("a viewer reads but cannot upload or delete", async () => {
  const up = await (await upload("v.txt", "vee", { key: deskOnly })).json();
  assert.equal((await one.GET(call(`/v1/files/${up.id}`, { key: viewer }), ctx(up.id))).status, 200);
  assert.equal((await upload("w.txt", "w", { key: viewer })).status, 403);
  assert.equal((await one.DELETE(call(`/v1/files/${up.id}`, { method: "DELETE", key: viewer }), ctx(up.id))).status, 403);
});

test("list: newest first, pages that do not repeat, ids[] alone, unknown cursors refused", async () => {
  mk("pages");
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    ids.push((await (await upload(`p${i}.txt`, `p${i}`, { project: "pages" })).json()).id);
    await new Promise((r) => setTimeout(r, 3));
  }
  const first = await (await files.GET(call("/v1/files?limit=2", { project: "pages" }))).json();
  assert.deepEqual(first.data.map((f: { id: string }) => f.id), [ids[4], ids[3]]);
  assert.match(first.next_page, /^page_/);
  const second = await (await files.GET(call(`/v1/files?limit=2&page=${first.next_page}`, { project: "pages" }))).json();
  assert.deepEqual(second.data.map((f: { id: string }) => f.id), [ids[2], ids[1]]);
  const last = await (await files.GET(call(`/v1/files?limit=2&page=${second.next_page}`, { project: "pages" }))).json();
  assert.deepEqual(last.data.map((f: { id: string }) => f.id), [ids[0]]);
  assert.equal(last.next_page, null);
  const picked = await (await files.GET(call(`/v1/files?ids[]=${ids[1]}&ids[]=${ids[3]}&ids[]=file_${"a".repeat(24)}`, { project: "pages" }))).json();
  assert.deepEqual(new Set(picked.data.map((f: { id: string }) => f.id)), new Set([ids[1], ids[3]]));
  assert.equal(picked.next_page, null);
  assert.equal((await files.GET(call(`/v1/files?ids[]=${ids[1]}&limit=2`, { project: "pages" }))).status, 400);
  assert.equal((await files.GET(call("/v1/files?page=page_bm9wZQ", { project: "pages" }))).status, 400);
  assert.equal((await files.GET(call("/v1/files?limit=0", { project: "pages" }))).status, 400);
  assert.equal((await files.GET(call("/v1/files?after_id=x", { project: "pages" }))).status, 400);
});

test("a file stored any other way is not a Files object", async () => {
  mk("mixed");
  await putFile(TENANT, "mixed", "reports/q1.csv", Buffer.from("a,b"), "user:x");
  await putFile(TENANT, "mixed", "api-files/not-an-id/x.txt", Buffer.from("x"), "user:x", { filesApi: true });
  const list = await (await files.GET(call("/v1/files", { project: "mixed" }))).json();
  assert.equal(list.data.length, 0);
});

test("expiry: bounds checked, in expires_at, and past it gone at every door", async () => {
  mk("exp");
  assert.equal((await upload("e.txt", "e", { project: "exp", extra: { expires_in_seconds: "60" } })).status, 400);
  assert.equal((await upload("e.txt", "e", { project: "exp", extra: { expires_in_seconds: "7776001" } })).status, 400);
  const ok = await (await upload("e.txt", "e", { project: "exp", extra: { expires_in_seconds: "3600" } })).json();
  const at = Date.parse(ok.expires_at);
  assert.ok(Math.abs(at - (Date.now() + 3600_000)) < 5000);
  // One already past: stored by hand under an id whose expiry is an hour ago.
  const past = newFileId(Math.floor(Date.now() / 1000) - 3600);
  await putFile(TENANT, "exp", apiFilePath(past, "old.txt"), Buffer.from("old"), "user:x", { filesApi: true });
  assert.equal((await one.GET(call(`/v1/files/${past}`, { project: "exp" }), ctx(past))).status, 404);
  assert.equal((await content.GET(call(`/v1/files/${past}/content`, { project: "exp" }), ctx(past))).status, 404);
  const listed = await (await files.GET(call("/v1/files", { project: "exp" }))).json();
  assert.deepEqual(listed.data.map((f: { id: string }) => f.id), [ok.id]);
  // The store itself no longer finds it: the Storage page, a download, a share.
  const { getFile } = await import("@/lib/storage");
  assert.equal(getFile(TENANT, "exp", apiFilePath(past, "old.txt")), null);
  assert.ok(!listStorage(TENANT, "exp").some((f) => f.path.includes(past)));
  assert.ok(getFile(TENANT, "exp", apiFilePath(ok.id, "e.txt")));
  // And its bytes stop counting: the list deleted it from the index.
  const { expiredApiFiles } = await import("@/lib/storage");
  assert.equal(expiredApiFiles(TENANT, "exp").length, 0);
});

test("a malformed form retried under one Idempotency-Key is the same refused request, whatever its boundary", async () => {
  const send = () => {
    const f = new FormData();
    f.append("other", "x");
    const r = new Request("http://localhost/v1/files", { method: "POST", headers: { authorization: `Bearer ${admin}`, "anthropic-workspace-id": "desk", "idempotency-key": "k-files-bad" }, body: f });
    return files.POST(new NextRequest(r));
  };
  assert.equal((await send()).status, 400);
  assert.equal((await send()).status, 400);
});

test("scope_id (files of a session) is refused, never answered with the whole project", async () => {
  assert.equal((await files.GET(call("/v1/files?scope_id=sesn_x", { project: "desk" }))).status, 400);
});

test("delete: Anthropic's answer, then gone everywhere, and the store's bytes with it", async () => {
  mk("del");
  const up = await (await upload("d.txt", "dee", { project: "del" })).json();
  // A second record beside it in the same folder goes too: the file is the folder.
  await putFile(TENANT, "del", `api-files/${up.id}/side.txt`, Buffer.from("side"), "user:x", { filesApi: true });
  const r = await one.DELETE(call(`/v1/files/${up.id}`, { method: "DELETE", project: "del" }), ctx(up.id));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { id: up.id, type: "file_deleted" });
  assert.equal((await one.GET(call(`/v1/files/${up.id}`, { project: "del" }), ctx(up.id))).status, 404);
  assert.equal(listStorage(TENANT, "del").length, 0);
  assert.equal((await one.DELETE(call(`/v1/files/${up.id}`, { method: "DELETE", project: "del" }), ctx(up.id))).status, 404);
});

test("upload: one part named file, multipart only", async () => {
  const two = new FormData();
  two.append("file", new Blob(["a"]), "a.txt");
  two.append("file", new Blob(["b"]), "b.txt");
  assert.equal((await files.POST(call("/v1/files", { method: "POST", project: "desk", body: two }))).status, 400);
  const none = new FormData();
  none.append("other", "x");
  assert.equal((await files.POST(call("/v1/files", { method: "POST", project: "desk", body: none }))).status, 400);
  const json = new NextRequest(new Request("http://localhost/v1/files", { method: "POST", headers: { authorization: `Bearer ${admin}`, "anthropic-workspace-id": "desk", "content-type": "application/json" }, body: "{}" }));
  assert.equal((await files.POST(json)).status, 400);
});

// ---- Codex review fixes ------------------------------------------------------

test("an Idempotency-Key used again for another project is another upload, never the first one's answer", async () => {
  mk("idem-a");
  mk("idem-b");
  const send = (project: string) => {
    const body = form("same.txt", "same bytes");
    const r = new Request("http://localhost/v1/files", { method: "POST", headers: { authorization: `Bearer ${admin}`, "anthropic-workspace-id": project, "idempotency-key": "k-files-1" }, body });
    return files.POST(new NextRequest(r));
  };
  const a = await (await send("idem-a")).json();
  const again = await (await send("idem-a")).json();
  assert.equal(again.id, a.id, "the same request again is the first answer (a new multipart boundary each time)");
  const b = await (await send("idem-b")).json();
  assert.notEqual(b.id, a.id);
  assert.ok(listStorage(TENANT, "idem-b").some((f) => f.path === `api-files/${b.id}/same.txt`), "B holds its own file");
});

test("the beta SDK's paging: after_id, before_id, has_more, first_id, last_id", async () => {
  mk("beta");
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    ids.push((await (await upload(`b${i}.txt`, `b${i}`, { project: "beta" })).json()).id);
    await new Promise((r) => setTimeout(r, 3));
  }
  const first = await (await files.GET(call("/v1/files?beta=true&limit=2", { project: "beta" }))).json();
  assert.deepEqual([first.first_id, first.last_id, first.has_more], [ids[3], ids[2], true]);
  const next = await (await files.GET(call(`/v1/files?beta=true&limit=2&after_id=${first.last_id}`, { project: "beta" }))).json();
  assert.deepEqual(next.data.map((f: { id: string }) => f.id), [ids[1], ids[0]]);
  assert.equal(next.has_more, false);
  const back = await (await files.GET(call(`/v1/files?limit=1&before_id=${ids[1]}`, { project: "beta" }))).json();
  assert.deepEqual(back.data.map((f: { id: string }) => f.id), [ids[2]]);
  assert.equal(back.has_more, true);
  assert.equal((await files.GET(call(`/v1/files?after_id=file_${"z".repeat(24)}`, { project: "beta" }))).status, 400);
});

test("a part sent with no file name is refused saying how to name it", async () => {
  const f = new FormData();
  f.append("file", "just text");
  const r = await files.POST(call("/v1/files", { method: "POST", project: "desk", body: f }));
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(await r.json()), /filename=/);
});

test("the declared type is kept where the extension says none, never where it says one", async () => {
  mk("types");
  const avif = await (await upload("photo.avif", "x", { project: "types", type: "image/avif" })).json();
  assert.equal(avif.mime_type, "image/avif");
  const txt = await (await upload("note.txt", "x", { project: "types", type: "image/png" })).json();
  assert.equal(txt.mime_type, "text/plain");
  const html = await (await upload("page.bin", "x", { project: "types", type: "text/html" })).json();
  assert.equal(html.mime_type, "application/octet-stream");
});

test("a folder under api-files/ with an expiry no date can hold breaks nothing", async () => {
  mk("odd");
  await putFile(TENANT, "odd", `api-files/file_${"a".repeat(24)}_xzzzzzzzzzz/x.txt`, Buffer.from("x"), "user:x", { filesApi: true });
  const ok = await (await upload("fine.txt", "fine", { project: "odd" })).json();
  const list = await files.GET(call("/v1/files", { project: "odd" }));
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).data.map((f: { id: string }) => f.id), [ok.id]);
});

test("the OpenAPI document gives the project header and the multipart body", async () => {
  const { openapiDocument } = await import("../server/openapi.ts");
  const doc = openapiDocument() as unknown as { paths: Record<string, Record<string, { parameters: { name?: string; in?: string }[]; requestBody?: { content: Record<string, unknown> } }>> };
  const post = doc.paths["/v1/files"].post;
  assert.ok(post.parameters.some((p) => p.name === "anthropic-workspace-id" && p.in === "header"));
  assert.ok(post.requestBody?.content["multipart/form-data"]);
  assert.ok(doc.paths["/v1/files/{id}/content"].get.parameters.some((p) => p.name === "anthropic-workspace-id"));
  const ids = doc.paths["/v1/files"].get.parameters.find((p) => p.name === "ids[]") as { schema?: { type?: string } } | undefined;
  assert.equal(ids?.schema?.type, "array");
});

test("an expiry left out and one sent empty are not the same request under one Idempotency-Key", async () => {
  mk("idem-x");
  const send = (extra: Record<string, string>) => {
    const r = new Request("http://localhost/v1/files", { method: "POST", headers: { authorization: `Bearer ${admin}`, "anthropic-workspace-id": "idem-x", "idempotency-key": "k-files-x" }, body: form("x.txt", "x", "text/plain", extra) });
    return files.POST(new NextRequest(r));
  };
  assert.equal((await send({})).status, 200);
  assert.equal((await send({ expires_in_seconds: "" })).status, 422, "a changed request under the same key");
});

test("the uploader is the key's, not a session cookie sent beside it", async () => {
  const f = form("who.txt", "w");
  const r = new Request("http://localhost/v1/files", { method: "POST", headers: { authorization: `Bearer ${deskOnly}`, cookie: "foldrun_session=not-a-session" }, body: f });
  const up = await (await files.POST(new NextRequest(r))).json();
  const rec = listStorage(TENANT, "desk").find((x) => x.path === `api-files/${up.id}/who.txt`);
  assert.equal(rec?.by, "user:owner@acme.test");
});

test("only the Files API writes under api-files/: an id names the bytes uploaded under it, nothing else", async () => {
  const up = await (await upload("keep.txt", "keep", { key: deskOnly })).json();
  await assert.rejects(putFile(TENANT, "desk", `api-files/${up.id}/other.txt`, Buffer.from("x"), "user:x"), /only the Files API/);
  await assert.rejects(putFile(TENANT, "desk", `api-files/${up.id}/keep.txt`, Buffer.from("changed"), "user:x"), /only the Files API/);
  const r = await content.GET(call(`/v1/files/${up.id}/content`, { key: deskOnly }), ctx(up.id));
  assert.equal(await r.text(), "keep");
});

test("Files API objects are not a run's files: the run mirror never holds them, and an old copy goes", async () => {
  const { materializeFiles } = await import("@/lib/storage");
  const up = await (await upload("mirror.txt", "m", { key: deskOnly })).json();
  const root = path.join(DATA, TENANT, "workspaces", "desk", "storage");
  fs.mkdirSync(path.join(root, "api-files", up.id), { recursive: true });
  fs.writeFileSync(path.join(root, "api-files", up.id, "mirror.txt"), "an old copy");
  await materializeFiles(TENANT, "desk");
  assert.equal(fs.existsSync(path.join(root, "api-files")), false);
});

test("Files retries use the authorized project's incarnation for both scope and header selectors", async (t) => {
  t.after(() => { deskGeneration = ""; });
  for (const { key, header, selector } of [
    { key: deskOnly, header: {}, selector: "scope" },
    { key: admin, header: { "anthropic-workspace-id": "desk" }, selector: "header" },
  ]) {
    const send = async () => {
      const headers = new Headers({ authorization: `Bearer ${key}`, "idempotency-key": `file-move-${selector}` });
      if (header["anthropic-workspace-id"]) headers.set("anthropic-workspace-id", header["anthropic-workspace-id"]);
      const response = await files.POST(new NextRequest("http://localhost/v1/files", {
        method: "POST", headers, body: form("same.txt", "same bytes"),
      }));
      assert.equal(response.status, 200);
      return (await response.json()).id as string;
    };
    deskGeneration = "";
    const before = await send();
    assert.equal(await send(), before);
    deskGeneration = "incoming-instance";
    const after = await send();
    assert.notEqual(after, before);
    assert.equal(await send(), after);
  }
});

// https://platform.claude.com/docs/en/build-with-claude/files#downloading-a-file
test("a bash output is downloadable with the same project key", async () => {
  const { storeCodeOutputs } = await import("@/platform/code-jobs");
  const { key, record } = await createApiKey(TENANT, "outputs", "owner@acme.test", undefined, "editor", ["desk"]);
  const [output] = await storeCodeOutputs({ tenant: TENANT, keyId: record.id, input: { command: "printf hello", outputProject: "desk" } }, [
    JSON.stringify({ t: "output", name: "report.txt", d: Buffer.from("hello").toString("base64") }),
  ]);
  const url = `/v1/files/${output.file_id}/content`;
  const res = await content.GET(call(url, { key }), ctx(output.file_id));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "hello");
  assert.equal((await content.GET(call(url, { key: admin, project: "lab" }), ctx(output.file_id))).status, 404);
});
