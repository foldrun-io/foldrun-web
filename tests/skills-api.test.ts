import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "skills-api-"));
process.env.FOLDRUN_DATA = data;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { withErrorShape } = await import("../server/error-shape.ts");
const root = await import("../app/v1/skills/route.ts");
const one = await import("../app/v1/skills/[id]/route.ts");
const versions = await import("../app/v1/skills/[id]/versions/route.ts");
const release = await import("../app/v1/skills/[id]/versions/[version]/route.ts");
const key = async (role: "viewer" | "editor" | "admin", projects?: string[]) =>
  (await createApiKey("acme", role, "u@example.test", undefined, role, projects)).key;
const admin = await key("admin"), editor = await key("editor", ["desk"]), viewer = await key("viewer", ["desk"]);
const wideEditor = await key("editor");
const shelf = path.join(data, "acme/workspaces/desk/skills");
for (const project of ["desk", "lab"]) {
  const dir = path.join(data, "acme/workspaces", project);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "Project\n");
}
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

function form(name: string, description = "First", extra: Record<string, string> = {}) {
  const f = new FormData();
  const files = { [name + "/SKILL.md"]: `---\nname: ${name}\ndescription: ${description}\n---\nSteps\n`, ...extra };
  for (const [p, text] of Object.entries(files)) f.append("files[]", new Blob([text]), p);
  return f;
}

async function call(method: string, url: string, token = editor, body?: FormData, headers: Record<string, string> = {}) {
  const req = new NextRequest(new Request("http://local/v1/skills" + url, {
    method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers }, body,
  }));
  const [, id, , version] = url.split("?")[0].split("/");
  const ctx = { params: Promise.resolve({ id, version }) };
  const handler = (version ? release : url.split("?")[0].endsWith("/versions") ? versions : id ? one : root) as unknown as
    Record<string, (r: InstanceType<typeof NextRequest>, c: typeof ctx) => Promise<Response>>;
  const response = await withErrorShape("anthropic", () => handler[method](req, ctx));
  return { status: response.status, body: await response.json(), replay: response.headers.get("idempotent-replayed"), retry: response.headers.get("x-should-retry") };
}

test("publish, page, retrieve, replace and delete through the eight SDK routes", async () => {
  const upload = form("review", "First", { "review/references/example.md": "original" });
  upload.set("display_title", "Peer review");
  const made = await call("POST", "", editor, upload);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const skill = made.body, p = "/" + skill.id;
  assert.deepEqual(skill, { type: "skill", id: skill.id, created_at: skill.created_at, updated_at: skill.created_at,
    display_title: "Peer review", source: "custom", latest_version: skill.latest_version });
  assert.match(skill.id, /^skill_[0-9a-f]{32}$/);
  assert.match(skill.latest_version, /^\d+$/);
  assert.ok(Number.isFinite(Date.parse(skill.created_at)));
  assert.deepEqual((await call("GET", p, viewer)).body, skill);
  assert.equal((await call("POST", "", editor, form("review"))).status, 409);
  const initial = (await call("GET", p + "/versions/" + skill.latest_version)).body;
  assert.deepEqual(initial, { type: "skill_version", id: initial.id, skill_id: skill.id, name: "review", directory: "review",
    description: "First", created_at: skill.created_at, version: skill.latest_version });
  const second = await call("POST", p + "/versions", editor, form("review", "Second", { "review/scripts/run.sh": "echo hi\n" }));
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.notEqual(initial.version, second.body.version);
  assert.equal(fs.existsSync(path.join(shelf, "review/references/example.md")), false);
  assert.equal(fs.readFileSync(path.join(shelf, "review/scripts/run.sh"), "utf8"), "echo hi\n");
  const firstPage = (await call("GET", p + "/versions?limit=1")).body;
  assert.deepEqual(firstPage.data, [second.body]);
  assert.deepEqual((await call("GET", p + "/versions?limit=1&page=" + firstPage.next_page)).body, { data: [initial], next_page: null });
  assert.equal((await call("POST", p + "/versions", editor, form("another"))).status, 400);
  assert.equal((await call("GET", p + "/versions/missing")).status, 404);
  assert.deepEqual((await call("DELETE", p + "/versions/" + second.body.version)).body, { type: "skill_version_deleted", id: second.body.id });
  assert.equal(fs.readFileSync(path.join(shelf, "review/references/example.md"), "utf8"), "original");
  assert.equal(fs.existsSync(path.join(shelf, "review/scripts/run.sh")), false);
  assert.deepEqual((await call("GET", p + "/versions?limit=1&page=" + firstPage.next_page)).body.data, [initial]);
  assert.equal((await call("GET", p)).body.latest_version, initial.version);
  assert.equal((await call("DELETE", p + "/versions/" + initial.version)).status, 200);
  assert.equal((await call("GET", p)).body.latest_version, null);
  assert.equal((await call("POST", p + "/versions", editor, form("review", "Third"))).status, 200);
  assert.deepEqual((await call("DELETE", p)).body, { type: "skill_deleted", id: skill.id });
  assert.equal(fs.existsSync(path.join(shelf, "review")), false);
  assert.equal((await call("GET", p)).status, 404);
});

test("source filters, project selection, scope isolation, read and write roles", async () => {
  assert.equal((await call("GET", "", "")).status, 401);
  const missing = await call("GET", "", admin);
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.message, /anthropic-workspace-id/);
  assert.equal((await call("GET", "", editor, undefined, { "anthropic-workspace-id": "lab" })).status, 403);
  assert.equal((await call("GET", "", admin, undefined, { "anthropic-workspace-id": "missing" })).status, 404);
  const a = (await call("POST", "", editor, form("alpha"))).body;
  const b = (await call("POST", "", editor, form("bravo"))).body;
  for (const op of ["POST", "DELETE"]) {
    assert.equal((await call(op, op === "DELETE" ? "/" + a.id : "", viewer, op === "POST" ? form("no") : undefined)).status, 403);
  }
  const page = (await call("GET", "?source=custom&limit=1")).body;
  const more = (await call("GET", "?limit=1&page=" + page.next_page)).body;
  assert.deepEqual(new Set([page.data[0].id, more.data[0].id]), new Set([a.id, b.id]));
  assert.equal(more.next_page, null);
  assert.deepEqual((await call("GET", "?source=anthropic")).body, { data: [], next_page: null });
  for (const q of ["scope=no", "limit=0", "limit=1.5", "page=bogus", "source=other"]) assert.equal((await call("GET", "?" + q)).status, 400);
  assert.equal((await call("GET", "?scope=organization", viewer)).status, 403);
  assert.equal((await call("POST", "?scope=organization", wideEditor, form("alpha"))).status, 403);
  const teamForm = form("alpha");
  teamForm.set("scope", "organization");
  const t = await call("POST", "", admin, teamForm);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.notEqual(t.body.id, a.id);
  assert.equal((await call("GET", "/" + a.id + "?scope=organization", admin)).status, 404);
  assert.equal((await call("GET", "/" + t.body.id + "?scope=organization", wideEditor)).status, 200);
  assert.equal((await call("GET", "/" + a.id, admin, undefined, { "anthropic-workspace-id": "lab" })).status, 404);
});

test("invalid headers, paths and check errors leave the shelf untouched", async () => {
  for (const body of [
    form("reject", "", {}),
    form("reject", "ok", { "reject/SKILL.md": "---\ndescription: words\n---\n" }),
    form("reject", "ok", { "reject/SKILL.md": "---\nname: other\ndescription: words\n---\n" }),
    form("reject", "ok", { "other/readme.md": "two roots" }),
    form("reject", "ok", { "reject/../outside.md": "escape" }),
    form("reject", "ok", { "reject/secrets.env": "private" }),
    form("reject", "ok", { "reject/scripts/key.py": 'TOKEN = "ghp_' + "a1B2c3D4e5F6".repeat(3) + '"' }),
  ]) {
    const res = await call("POST", "", editor, body);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.type, "error");
    assert.equal(fs.existsSync(path.join(shelf, "reject")), false);
  }
});

test("an existing flat library skill gains a pinned snapshot, including on identical retries", async () => {
  const dir = path.join(data, "acme/library/skills");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "flat.md"), "---\nname: flat\ndescription: Legacy\n---\nOriginal\n");
  const item = (await call("GET", "?scope=organization", admin)).body.data.find((s: { latest_version: string }) => s.latest_version === null);
  assert.ok(item);
  const base = "/" + item.id + "/versions";
  const push = (header = {}, scope = "organization") => call("POST", base + "?scope=" + scope, admin, form("flat", "New"), { "idempotency-key": "retry-publication", ...header });
  const v = await push({ "foldrun-version": "2026-12-23" }, "team");
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.deepEqual((await push({ "anthropic-workspace-id": "lab" })).body, v.body);
  assert.equal((await call("GET", base + "?scope=organization", admin)).body.data.length, 2);
  assert.equal((await call("DELETE", base + "/" + v.body.version + "?scope=organization", admin)).status, 200);
  assert.match(fs.readFileSync(path.join(dir, "flat/SKILL.md"), "utf8"), /Original/);
  assert.equal((await call("DELETE", base + "/absent?scope=organization", admin)).status, 404);
});

test("the installed Anthropic SDK uploads paths and auto-pages using an x-api-key", async () => {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const { proxy } = await import("../proxy.ts");
  const fetchApi: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url === "data:,") return new Response("");
    const incoming = new NextRequest(request.clone());
    const forwarded = await proxy(incoming as Parameters<typeof proxy>[0]);
    if (forwarded.status !== 200) return forwarded;
    const headers = new Headers(request.headers);
    assert.equal(headers.get("x-api-key"), editor);
    headers.delete("x-api-key");
    headers.set("authorization", forwarded.headers.get("x-middleware-request-authorization")!);
    const req = new NextRequest(new Request(request, { headers }));
    const [, , , id, collection, version] = req.nextUrl.pathname.split("/");
    const handler = (version ? release : collection ? versions : id ? one : root) as unknown as
      Record<string, (r: InstanceType<typeof NextRequest>, c: { params: Promise<{ id: string; version: string }> }) => Promise<Response>>;
    return handler[req.method](req, { params: Promise.resolve({ id, version }) });
  };
  const client = new Anthropic({ apiKey: editor, baseURL: "http://local", fetch: fetchApi, maxRetries: 0 });
  const files = [new File(["---\nname: sdk-test\ndescription: SDK test\n---\n"], "sdk-test/SKILL.md"), new File(["hello"], "sdk-test/refs/sample.md")];
  const s = await client.beta.skills.create({ files });
  assert.match(s.id, /^skill_/);
  const v = await client.beta.skills.versions.create(s.id, { files });
  assert.notEqual(v.version, s.latest_version);
  const seen: string[] = [];
  for await (const item of client.beta.skills.versions.list(s.id, { limit: 1 })) seen.push(item.version);
  assert.deepEqual(seen, [v.version, s.latest_version]);
  assert.equal((await client.beta.skills.versions.retrieve(v.version, { skill_id: s.id })).id, v.id);
  const initial = await client.beta.skills.versions.retrieve(s.latest_version!, { skill_id: s.id });
  assert.equal((await client.beta.skills.versions.delete(s.latest_version!, { skill_id: s.id })).id, initial.id);
  assert.equal((await client.beta.skills.retrieve(s.id)).latest_version, v.version);
  assert.equal((await client.beta.skills.delete(s.id)).type, "skill_deleted");
});

test("mirrored project and team shelves restore the earlier bundle from the shared revision store", async (t) => {
  const { setRevisionBackend, resetJournalForTests, readAtHead } = await import("@/lib/workspace-revisions");
  const { setMirrorGate } = await import("@/lib/mirror-base");
  const { fsBlobStore } = await import("@/lib/blob-store");
  const { localRevisionStore } = await import("@/lib/revision-store");
  setRevisionBackend({ blobs: fsBlobStore(path.join(data, ".objects")), revisions: localRevisionStore(path.join(data, ".heads")) },
    { journal: () => true, read: () => true });
  setMirrorGate(() => true);
  t.after(() => { setMirrorGate(null); setRevisionBackend(null); resetJournalForTests(); });
  for (const team of [false, true]) {
    const q = team ? "?scope=organization" : "";
    const token = team ? admin : editor;
    // The library accepts editable text under outputs/, which project packaging excludes.
    const companion = team ? "outputs/note.md" : "note.md";
    const s = await call("POST", q, token, form("mirrored", "One", { ["mirrored/" + companion]: "one" }));
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const base = "/" + s.body.id + "/versions";
    const publish = (description: string) => call("POST", base + q, token, form("mirrored", description));
    const results = await Promise.all([publish("Two"), publish("Three")]);
    for (const r of results) assert.equal(r.status, 200, JSON.stringify(r.body));
    const rows = (await call("GET", base + q, token)).body.data;
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map((r: {version: string}) => r.version)).size, 3);
    for (const row of rows.slice(0, 2)) {
      const gone = await call("DELETE", base + "/" + row.version + q, token);
      assert.equal(gone.status, 200, JSON.stringify(gone.body));
    }
    const bytes = await readAtHead("acme", team ? "@library" : "desk", (team ? "library/" : "") + "skills/mirrored/" + companion);
    assert.equal(bytes?.toString(), "one");
  }
});

test("a deploy that keeps the skill keeps published versions, and removing the folder removes its record", async () => {
  const { saveWorkspace } = await import("@/lib/store");
  const header = { "anthropic-workspace-id": "lab" };
  const s = await call("POST", "", admin, form("deployed"), header);
  assert.equal(s.status, 200);
  saveWorkspace("acme", "lab", [{ path: "skills/deployed/SKILL.md", content: "---\nname: deployed\ndescription: edited\n---\n" }]);
  const p = "/" + s.body.id + "/versions";
  assert.equal((await call("GET", p, admin, undefined, header)).body.data.length, 1);
  assert.equal((await call("GET", p + "/" + s.body.latest_version, admin, undefined, header)).body.description, "First");
  saveWorkspace("acme", "lab", [{ path: "AGENTS.md", content: "Lab\n" }]);
  assert.equal((await call("GET", "/" + s.body.id, admin, undefined, header)).status, 404);
});

test("a locally applied publication waits for its shared commit and a keyed retry never republishes", async t => {
  const { setRevisionBackend, resetJournalForTests, flushRevisions, readAtHead } = await import("@/lib/workspace-revisions");
  const { setMirrorGate } = await import("@/lib/mirror-base");
  const { fsBlobStore } = await import("@/lib/blob-store");
  const { localRevisionStore } = await import("@/lib/revision-store");
  const revisions = localRevisionStore(path.join(data, ".retry-heads"));
  const commit = revisions.commit.bind(revisions);
  let offline = false;
  revisions.commit = (...args) => {
    if (offline) throw new Error("shared revision store offline");
    return commit(...args);
  };
  setRevisionBackend({ blobs: fsBlobStore(path.join(data, ".retry-objects")), revisions }, { journal: () => true, read: () => true });
  setMirrorGate(() => true);
  t.after(() => { setMirrorGate(null); setRevisionBackend(null); resetJournalForTests(); });
  const workspace = "retry-project";
  const target = path.join(data, "acme/workspaces", workspace);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "AGENTS.md"), "Retry test");
  const project = { "anthropic-workspace-id": workspace };
  const { body: made, status } = await call("POST", "", admin, form("durable", "First"), project);
  assert.equal(status, 200);
  const url = "/" + made.id + "/versions";
  const headers = { ...project, "idempotency-key": "durable-retry" };
  const send = () => call("POST", url, admin, form("durable", "Second"), headers);
  offline = true;
  const firstTry = await send();
  assert.equal(firstTry.status, 503);
  assert.equal(firstTry.retry, null);
  const replay = await send();
  assert.equal(replay.status, 503);
  assert.equal(replay.replay, "true");
  assert.match(fs.readFileSync(path.join(target, "skills/durable/SKILL.md"), "utf8"), /Second/);
  assert.match((await readAtHead("acme", workspace, "skills/durable/SKILL.md"))!.toString(), /First/);
  offline = false;
  assert.equal((await flushRevisions({ tenant: "acme", workspace })).pending, 0);
  assert.match((await readAtHead("acme", workspace, "skills/durable/SKILL.md"))!.toString(), /Second/);
  assert.equal((await call("POST", url, admin, form("durable", "Third"), project)).status, 200);
  const confirmed = await send();
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.description, "Second");
  assert.equal((await call("GET", url, admin, undefined, project)).body.data.length, 3);
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  let requests = 0;
  const client = new Anthropic({ apiKey: admin, baseURL: "http://local", maxRetries: 2, fetch: async (input, init) => {
    const request = new Request(input, init);
    if (request.url === "data:,") return new Response("");
    requests++;
    request.headers.set("authorization", "Bearer " + admin);
    request.headers.set("anthropic-workspace-id", workspace);
    const response = await versions.POST(new NextRequest(request), { params: Promise.resolve({ id: made.id }) });
    offline = false; // A second POST would now succeed.
    assert.equal(response.headers.get("x-should-retry"), "false");
    return response;
  } });
  offline = true;
  await assert.rejects(client.beta.skills.versions.create(made.id, { files: [
    new File(["---\nname: durable\ndescription: Once\n---\n"], "durable/SKILL.md"),
  ] }), { status: 503 });
  assert.equal(requests, 1);
  await flushRevisions({ tenant: "acme", workspace });
  assert.equal((await call("GET", url, admin, undefined, project)).body.data.length, 4);
  t.mock.method(revisions, "head", async () => { throw new Error("shared store unavailable again"); });
  assert.deepEqual((await send()).body, confirmed.body);
});

test("completed uploads replay at a full upload door and oversized metadata never mutates the shelf", async () => {
  const { admit } = await import("@/platform/admission");
  const headers = { "idempotency-key": "admitted" };
  const send = () => call("POST", "", editor, form("admitted"), headers);
  const made = await send();
  assert.equal(made.status, 200);
  process.env.FOLDRUN_ADMISSION_UPLOAD = "1";
  const held = await admit("upload", "acme");
  try {
    assert.equal((await call("POST", "", editor, form("busy"))).status, 429);
    assert.deepEqual((await send()).body, made.body);
  } finally {
    await held.release();
    delete process.env.FOLDRUN_ADMISSION_UPLOAD;
  }
  const big = form("oversize");
  big.set("display_title", "x".repeat(1_000_000));
  assert.equal((await call("POST", "", editor, big)).status, 413);
  assert.equal(fs.existsSync(path.join(shelf, "oversize")), false);
});

test("one-item pages resolve both same-basename layouts and open companions only for the selected record", async t => {
  const headers = { "anthropic-workspace-id": "pages" };
  const dir = path.join(data, "acme/workspaces/pages/skills");
  for (const name of ["pair", "tail"]) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: folder\n---\n`);
    fs.writeFileSync(path.join(dir, name, "companion.md"), name);
  }
  fs.writeFileSync(path.join(dir, "pair.md"), "---\nname: legacy\ndescription: flat\n---\n");
  const opened: string[] = [];
  t.mock.method(fs, "openSync", new Proxy(fs.openSync, { apply(target, receiver, args) {
    if (String(args[0]).endsWith("/companion.md")) opened.push(String(args[0]));
    return Reflect.apply(target, receiver, args);
  } }));
  const ids = new Set();
  let cursor = "";
  do {
    opened.length = 0;
    const r = await call("GET", "?limit=1" + cursor, admin, undefined, headers);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.length, 1);
    assert.ok(opened.length <= 1, opened.join(", "));
    const id = r.body.data[0].id;
    assert.ok(!ids.has(id), "cursor advanced to a new id");
    ids.add(id);
    const versions = await call("GET", "/" + id + "/versions", admin, undefined, headers);
    assert.deepEqual(versions.body.data, []);
    cursor = r.body.next_page ? "&page=" + r.body.next_page : "";
  } while (cursor);
  assert.equal(ids.size, 3);
});

test("restoring the same file bytes rewinds releases and keeps the restore in source history", async () => {
  const { saveWorkspace } = await import("@/lib/store");
  const { planRestore, applyRestore } = await import("../server/restore.ts");
  const { headRevisionLocal } = await import("@/lib/history");
  const workspace = "equal-restore";
  const project = { "anthropic-workspace-id": workspace };
  saveWorkspace("acme", workspace, [{ path: "AGENTS.md", content: "A project\n" },
    { path: "skills/same/SKILL.md", content: "---\nname: same\ndescription: Same\n---\nSteps\n" }]);
  const before = headRevisionLocal("acme", workspace)!.id;
  const [skill] = (await call("GET", "", admin, undefined, project)).body.data;
  const versions = "/" + skill.id + "/versions";
  assert.equal((await call("POST", versions, admin, form("same", "Same"), project)).status, 200);
  assert.equal((await planRestore("acme", workspace, before)).noop, false);
  const restored = await applyRestore("acme", workspace, before, { by: "editor" });
  assert.equal(restored.applied, true);
  assert.notEqual(restored.main, before);
  assert.deepEqual((await call("GET", versions, admin, undefined, project)).body.data, []);
});
