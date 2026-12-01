// Renaming a workspace moves its files, shares and secret grants onto the new
// name, so the caller needs that name in their scope as they need the old one
// (FOL-237): an admin key given only [desk] may not rename desk to a project
// another member or key was given.
//
//   node --import ./tests/register.mjs --test tests/workspace-rename-scope.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-rename-scope-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const route = (await import("../app/v1/workspaces/[workspace]/route.ts")) as unknown as {
  PATCH: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<{ workspace: string }> }) => Promise<Response>;
};

const tenant = "rename-co";
for (const ws of ["desk", "other"]) {
  const d = path.join(process.env.FOLDRUN_DATA, tenant, "workspaces", ws);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "AGENTS.md"), `---\nname: ${ws}\n---\n`);
}
const scoped = (await createApiKey(tenant, "scoped", "ops@rename.test", undefined, "admin", ["desk", "fresh"])).key;
const all = (await createApiKey(tenant, "all", "ops2@rename.test", undefined, "admin", null)).key;
const patch = (key: string, ws: string, body: unknown) =>
  route.PATCH(new NextRequest(`http://x/v1/workspaces/${ws}`, { method: "PATCH", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ workspace: ws }) });
const exists = (ws: string) => fs.existsSync(path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces", ws));

test("a key scoped to desk may not rename it to a name outside its scope; nothing moves", async () => {
  const res = await patch(scoped, "desk", { name: "other-team" });
  assert.equal(res.status, 403, await res.clone().text());
  assert.ok(exists("desk") && !exists("other-team"));
});

test("it may rename to a name it was given, and an all-project admin to any", async () => {
  assert.equal((await patch(scoped, "desk", { name: "fresh" })).status, 200);
  assert.ok(exists("fresh") && !exists("desk"));
  assert.equal((await patch(all, "fresh", { name: "anything" })).status, 200);
  assert.ok(exists("anything"));
});
