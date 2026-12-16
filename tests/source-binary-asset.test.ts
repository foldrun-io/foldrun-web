// node --import ./tests/register.mjs --test tests/source-binary-asset.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-source-binary-"));
process.env.FOLDRUN_DATA = root;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { NextRequest } = await import("next/server");
const library = await import("../app/v1/library/[kind]/route.ts");
const source = await import("../app/v1/workspaces/[workspace]/source/route.ts");
const deploy = await import("../app/v1/workspaces/[workspace]/deploy/route.ts");
const { createApiKey } = await import("../server/auth.ts");

const { key } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
const shelf = { params: Promise.resolve({ kind: "skills" }) };
const desk = { params: Promise.resolve({ workspace: "desk" }) };
const request = (route: string, body?: object, method = body ? "PUT" : "GET", version: string | null = "2026-12-17") =>
  new NextRequest(`http://x/v1/${route}`, {
    method,
    headers: { ...(version ? { "foldrun-version": version } : {}), authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const putLibrary = (body: object) => library.PUT(request("library/skills", body), shelf);
const putSource = (body: object) => source.PUT(request("workspaces/desk/source", body), desk);
const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
const encoded = { content: bytes.toString("base64"), encoding: "base64" };
const digest = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const asset = "brand/images/logo.png";
const file = `skills/${asset}`;

test("library PUT and GET preserve all 256 bytes and ifMatch checks the file's bytes", async () => {
  const write = await putLibrary({ path: asset, ...encoded, ifMatch: null });
  assert.equal(write.status, 200, await write.text());
  const disk = path.join(root, "acme/library/skills", asset);
  assert.deepEqual(fs.readFileSync(disk), bytes);
  const read = await library.GET(request(`library/skills?path=${asset}`), shelf);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { path: asset, ...encoded, sha256: digest(bytes) });
  const update = { path: asset, encoding: "base64", content: "AA==" };
  assert.equal((await putLibrary({ ...update, ifMatch: digest(encoded.content) })).status, 409);
  assert.equal((await putLibrary({ ...update, ifMatch: digest(bytes) })).status, 200);
  assert.equal((await putLibrary({ path: asset, ...encoded, ifMatch: digest(bytes) })).status, 409);
  assert.deepEqual(fs.readFileSync(disk), Buffer.from([0]));
});

test("source lists a deployed attachment, returns its bytes, and checks them on PUT", async () => {
  const files = [
    { path: "AGENTS.md", content: "---\nname: desk\n---\n\nA desk.\n" },
    { path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: writes things\n---\n\nWrite.\n" },
    { path: "skills/brand/SKILL.md", content: "---\nname: brand\ndescription: the house look\n---\n\nUse images/logo.png.\n" },
    { path: file, ...encoded },
  ];
  const deployed = await deploy.POST(request("workspaces/desk/deploy", { files }, "POST"), desk);
  assert.equal(deployed.status, 200, await deployed.text());
  const list = await source.GET(request("workspaces/desk/source"), desk);
  assert.ok((await list.json()).files.includes(file));
  const get = () => source.GET(request(`workspaces/desk/source?path=${file}`), desk);
  assert.deepEqual(await (await get()).json(), { path: file, ...encoded, sha256: digest(bytes) });
  const update = { path: file, encoding: "base64", content: "AAog" };
  assert.equal((await putSource({ ...update, ifMatch: null })).status, 409);
  const saved = await putSource({ ...update, ifMatch: digest(bytes), check: true });
  const next = Buffer.from([0, 10, 32]);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).sha256, digest(next));
  assert.deepEqual(fs.readFileSync(path.join(root, "acme/workspaces/desk", file)), next);
  const stale = await putSource({ path: file, ...encoded, ifMatch: digest(bytes) });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).sha256, digest(next));
  assert.deepEqual(await (await get()).json(), { ...update, sha256: digest(next) });
  const text = await source.GET(request("workspaces/desk/source?path=AGENTS.md"), desk);
  assert.deepEqual(await text.json(), { ...files[0], sha256: digest(files[0].content) });
});

test("both PUTs refuse unknown encodings, noncanonical base64 and encoded instructions with 400", async () => {
  for (const [put, prefix] of [[putLibrary, ""], [putSource, "skills/"]] as const) {
    const path = `${prefix}brand/bad.png`;
    for (const encoding of ["hex", "", null, 42]) {
      assert.equal((await put({ path, content: "AAA=", encoding })).status, 400);
    }
    for (const content of ["AA", "AA==\n", "AB==", "!!!!"]) {
      assert.equal((await put({ path, content, encoding: "base64" })).status, 400);
    }
    assert.equal((await put({ path: `${prefix}brand/SKILL.md`, ...encoded })).status, 400);
  }
  assert.equal((await putSource({ path: "agents/writer/logo.png", ...encoded })).status, 400);
  assert.ok(!fs.existsSync(path.join(root, "acme/library/skills/brand/bad.png")));
  assert.ok(!fs.existsSync(path.join(root, "acme/workspaces/desk/skills/brand/bad.png")));
});

test("a skill attachment written as plain text is refused: a client that did not decode what it read cannot replace the file", async () => {
  const { writeContent } = await import("../server/source-file.ts");
  assert.throws(() => writeContent("skills/brand/logo.svg", "<svg/>", undefined), /encoding: "base64"/);
  assert.equal(writeContent("skills/brand/SKILL.md", "text", undefined), "text");
});

test("source PUT returns the hash of the normalized text for the next ifMatch", async () => {
  const path = "skills/brand/readme.md";
  const first = await putSource({ path, content: "Hello   \n\n" });
  const { sha256 } = await first.json();
  assert.equal(sha256, digest("Hello\n"));
  assert.equal((await putSource({ path, content: "Changed", ifMatch: sha256 })).status, 200);
});

test("source PATCH and DELETE accept skill attachments", async () => {
  const from = "skills/brand/a.png";
  const to = "skills/brand/b.png";
  assert.equal((await putSource({ path: from, ...encoded })).status, 200);
  assert.equal((await source.PATCH(request("workspaces/desk/source", { from, to }, "PATCH"), desk)).status, 200);
  const res = await source.GET(request(`workspaces/desk/source?path=${to}`), desk);
  assert.deepEqual(await res.json(), { path: to, ...encoded, sha256: digest(bytes) });
  assert.equal((await source.DELETE(request("workspaces/desk/source", { path: to }, "DELETE"), desk)).status, 200);
  assert.ok(!fs.existsSync(path.join(root, "acme/workspaces/desk", to)));
});

test("the gallery API returns the CLI file shape and installs binary extras unchanged", async () => {
  const { GALLERY } = await import("@/platform/gallery");
  const gallery = await import("../app/v1/library/gallery/route.ts");
  const skill = GALLERY.find((t) => t.name === "modern-website")!;
  const old = skill.extra;
  const file = "modern-website/assets/logo.png";
  const entry = { file, content: encoded.content, encoding: "base64" as const };
  try {
    skill.extra = [...(old ?? []), entry];
    const install = await gallery.POST(request("library/gallery", { tool: skill.name }, "POST"));
    assert.equal(install.status, 200, await install.text());
    assert.deepEqual(fs.readFileSync(path.join(root, "acme/library/skills", file)), bytes);
    const res = await gallery.GET(request("library/gallery"));
    assert.equal(res.status, 200, await res.clone().text());
    const tool = (await res.json()).tools.find((t: { name: string }) => t.name === skill.name);
    assert.equal(tool.installed, "current");
    assert.deepEqual(tool.files.at(-1), { kind: "skills", ...entry });
    const oldResponse = await gallery.GET(request("library/gallery", undefined, "GET", "2026-12-16"));
    const prior = (await oldResponse.json()).tools.find((t: { name: string }) => t.name === skill.name);
    assert.deepEqual(prior.files, tool.files.slice(0, -1));
  } finally {
    skill.extra = old;
  }
});

test("a normalized library attachment requires encoding and round-trips the original bytes", async () => {
  const path = "brand//new.png";
  assert.equal((await putLibrary({ path, content: "AA==" })).status, 400);
  assert.equal((await putLibrary({ path, ...encoded })).status, 200);
  assert.deepEqual(fs.readFileSync(root + "/acme/library/skills/brand/new.png"), bytes);
});

test("older and headerless pulls omit attachments, refuse direct reads and preserve omitted bytes on deploy", async () => {
  const definition = { path: "skills/brand/SKILL.md", content: "---\nname: brand\ndescription: House look\n---\n" };
  const base = [
    { path: "AGENTS.md", content: "---\nname: desk\n---\n" },
    { path: "agents/writer/agent.md", content: "---\nname: writer\ndescription: Write\n---\n" },
    definition,
  ];
  const write = (files: object[], version: string | null, dryRun = false) =>
    deploy.POST(request("workspaces/desk/deploy", { files, dryRun }, "POST", version), desk);
  assert.equal((await write([...base, { path: file, ...encoded }], "2026-12-17")).status, 200);
  await putLibrary({ path: "brand/SKILL.md", content: definition.content });
  await putLibrary({ path: asset, ...encoded });
  for (const version of [null, "2026-10-01", "2026-12-16"]) {
    for (const res of [
      await source.PUT(request("workspaces/desk/source", { path: file, ...encoded, content: "AA==" }, "PUT", version), desk),
      await library.PUT(request("library/skills", { path: asset, ...encoded, content: "AA==" }, "PUT", version), shelf),
      await write([...base, { path: file, ...encoded, content: "AA==" }], version),
    ]) {
      assert.equal(res.status, 400);
      assert.match(await res.text(), /Foldrun-Version: 2026-12-17/);
    }
    const legacy = await write([...base, { path: file, content: bytes.toString("utf8") }], version);
    assert.equal(legacy.status, 422);
    assert.match(await legacy.text(), /update the CLI/i);
    assert.deepEqual(fs.readFileSync(path.join(root, "acme/library/skills", asset)), bytes);
    assert.deepEqual(fs.readFileSync(path.join(root, "acme/workspaces/desk", file)), bytes);
    const read = (route: string) => request(route, undefined, "GET", version);
    const listing = await source.GET(read("workspaces/desk/source"), desk);
    const files = (await listing.json()).files;
    assert.ok(files.includes(definition.path));
    assert.ok(!files.includes(file));
    const shared = await library.GET(read("library/skills"), shelf);
    const entry = (await shared.json()).entries.find((e: { path: string }) => e.path === "brand/SKILL.md");
    assert.deepEqual(entry.files, ["brand/SKILL.md"]);
    const one = await source.GET(read(`workspaces/desk/source?path=${file}`), desk);
    assert.equal(one.status, 400);
    assert.match(await one.text(), /not an editable path/);
    const other = await library.GET(read(`library/skills?path=${asset}`), shelf);
    assert.equal(other.status, 400);
    assert.match(await other.text(), /unsupported file type/);
    for (const dry of [true, false]) {
      const res = await write(base, version, dry);
      assert.equal(res.status, 200, await res.clone().text());
      assert.ok(!(await res.json()).removed.includes(file));
      assert.deepEqual(fs.readFileSync(path.join(root, "acme/workspaces/desk", file)), bytes);
    }
  }
  const modern = await write(base, "2026-12-17");
  assert.ok((await modern.json()).removed.includes(file));
  assert.ok(!fs.existsSync(path.join(root, "acme/workspaces/desk", file)));
});
