import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-rename-route-"));
process.env.FOLDRUN_DATA = root;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const shelf = await import("../server/team-shelf.ts");
const source = await import("../app/v1/projects/[workspace]/source/route.ts");
const storage = await import("../app/v1/projects/[workspace]/storage/route.ts");
const { putFile, listStorage } = await import("@/lib/storage");
const { key } = await createApiKey("team", "rename", "admin@example.test", undefined, "admin", null);
const { key: viewer } = await createApiKey("team", "view", "reader@example.test", undefined, "viewer", null);
const desk = { params: Promise.resolve({ workspace: "desk" }) };
function request(route: string, body: unknown, token = key) {
  return new NextRequest("http://localhost/v1/" + route, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
}
function write(rel: string, text: string) {
  const full = path.join(root, "team", rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}
test("rename routes validate authorization and request types before touching files", async () => {
  for (const [route, call] of [
    ["organization/tools", (r: InstanceType<typeof NextRequest>) => shelf.PATCH(r, "tools")],
    ["projects/desk/storage", (r: InstanceType<typeof NextRequest>) => storage.PATCH(r, desk)],
    ["projects/desk/source", (r: InstanceType<typeof NextRequest>) => source.PATCH(r, desk)],
  ] as const) {
    assert.equal((await call(request(route, null, viewer))).status, 403);
    for (const body of [null, { from: 1, to: "test" }, { from: "one", to: "two", dryRun: "false" }])
      assert.equal((await call(request(route, body))).status, 400);
  }
});
test("each rename route refuses a destination outside its source scope", async () => {
  write("library/tools/sample/tool.md", "sample");
  write("workspaces/desk/flows/sample.md", "sample");
  const replies = [
    await shelf.PATCH(request("organization/tools", { from: "sample", to: "../skills/moved" }), "tools"),
    await source.PATCH(request("projects/desk/source", { from: "flows/sample.md", to: "state/moved.md" }), desk),
    await storage.PATCH(request("projects/desk/storage", { from: "sample", to: "../moved" }), desk),
  ];
  for (const reply of replies) assert.equal(reply.status, 400, await reply.text());
  assert.ok(fs.existsSync(path.join(root, "team/library/tools/sample/tool.md")));
  assert.ok(fs.existsSync(path.join(root, "team/workspaces/desk/flows/sample.md")));
});
test("organization preview and commit include the exact affected projects", async () => {
  write("library/skills/old/SKILL.md", "---\nname: old\n---\n");
  for (const project of ["desk", "second"])
    write("workspaces/" + project + "/agents/writer/agent.md", "---\nskills: [old]\n---\n");
  for (const dryRun of [true, false]) {
    const r = await shelf.PATCH(request("organization/skills", { from: "old", to: "new", dryRun }), "skills");
    const result = await r.json();
    assert.equal(r.status, 200, JSON.stringify(result));
    assert.ok(result.changed.includes("desk/agents/writer/agent.md"));
    assert.ok(result.changed.includes("second/agents/writer/agent.md"));
    assert.equal(fs.existsSync(path.join(root, "team/library/skills/old")), dryRun);
  }
});
test("storage route moves a folder as one index operation", async () => {
  write("workspaces/desk/AGENTS.md", "desk");
  await putFile("team", "desk", "draft/doc.txt", Buffer.from("doc"), "user:a");
  const r = await storage.PATCH(request("projects/desk/storage", { from: "draft", to: "ready" }), desk);
  assert.equal(r.status, 200, await r.text());
  assert.deepEqual(
    listStorage("team", "desk").map((f) => f.path),
    ["ready/doc.txt"],
  );
});
