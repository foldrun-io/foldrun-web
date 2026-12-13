// instructions:write (owner, 7 Dec 2026: "all should be handled in
// permission management"): the team's shared library — every door that
// writes it — and the account's AGENTS.md are an admin's, not an editor's.
// One action in permissions.ts; each door asks it.
//
//   node --import ./tests/register.mjs --test tests/instructions-write.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-instructions-write-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { createApiKey } = await import("../server/auth.ts");
type H = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const library = (await import("../app/v1/library/[kind]/route.ts")) as unknown as { POST: H; PUT: H; DELETE: H };
const gallery = (await import("../app/v1/library/gallery/route.ts")) as unknown as { POST: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
const share = (await import("../app/v1/workspaces/[workspace]/source/share/route.ts")) as unknown as { POST: H };
const accountMd = (await import("../app/v1/account/agents-md/route.ts")) as unknown as { PUT: (req: InstanceType<typeof NextRequest>) => Promise<Response> };

const T = "acme";
const ws = path.join(DATA, T, "workspaces", "desk");
fs.mkdirSync(path.join(ws, "knowledge"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "knowledge", "house.md"), "# House style\n");
const { key: admin } = await createApiKey(T, "admin", "a@acme.test", undefined, "admin", null);
const { key: editor } = await createApiKey(T, "editor", "e@acme.test", undefined, "editor", null);

const req = (url: string, method: string, key: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const kind = { params: Promise.resolve({ kind: "knowledge" }) };
const desk = { params: Promise.resolve({ workspace: "desk" }) };
const refusal = async (res: Response) => {
  assert.equal(res.status, 403, await res.clone().text());
  assert.match(((await res.json()) as { error: string }).error, /needs admin/);
};

test("an editor may not create, write or delete in the shared library; an admin may", async () => {
  await refusal(await library.POST(req("/v1/library/knowledge", "POST", editor, { name: "rules" }), kind));
  await refusal(await library.PUT(req("/v1/library/knowledge", "PUT", editor, { path: "rules.md", content: "# Rules\n" }), kind));
  assert.equal(fs.existsSync(path.join(DATA, T, "library", "knowledge", "rules.md")), false, "nothing written");
  const made = await library.PUT(req("/v1/library/knowledge", "PUT", admin, { path: "rules.md", content: "# Rules\n" }), kind);
  assert.equal(made.status, 200, await made.clone().text());
  await refusal(await library.DELETE(req("/v1/library/knowledge", "DELETE", editor, { path: "rules.md" }), kind));
  assert.equal(fs.existsSync(path.join(DATA, T, "library", "knowledge", "rules.md")), true, "still there");
  assert.equal((await library.DELETE(req("/v1/library/knowledge", "DELETE", admin, { path: "rules.md" }), kind)).status, 200);
});

test("an editor may not install from the gallery or move a project file to shared", async () => {
  await refusal(await gallery.POST(req("/v1/library/gallery", "POST", editor, { tool: "web" })));
  await refusal(await share.POST(req("/v1/workspaces/desk/source/share", "POST", editor, { path: "knowledge/house.md" }), desk));
  assert.equal(fs.existsSync(path.join(ws, "knowledge", "house.md")), true, "not moved");
});

test("the account's AGENTS.md: an editor is refused", async () => {
  await refusal(await accountMd.PUT(req("/v1/account/agents-md", "PUT", editor, { content: "---\n---\n\nEveryone: be terse.\n" })));
});

test("ifMatch: null creates only: a file already in the library is refused, never emptied (13 Dec 2026)", async () => {
  const file = path.join(DATA, T, "library", "knowledge", "keep.md");
  assert.equal((await library.PUT(req("/v1/library/knowledge", "PUT", admin, { path: "keep.md", content: "# Keep\n", ifMatch: null }), kind)).status, 200);
  const again = await library.PUT(req("/v1/library/knowledge", "PUT", admin, { path: "keep.md", content: "", ifMatch: null }), kind);
  assert.equal(again.status, 409);
  assert.equal(fs.readFileSync(file, "utf8"), "# Keep\n");
});
