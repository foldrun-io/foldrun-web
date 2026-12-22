// Requests take the new names (`project`, `projects`, `allProjects`) beside
// the old (`workspace`, `workspaces`, `allWorkspaces`), as answers have since
// Foldrun-Version 2026-12-27 (22 Dec 2026). The rename is the body's top level
// and the query string only; a nested payload, and the doors that carry
// someone else's bodies, are never touched. Both spellings at once is a 400.
//
//   node --import ./tests/register.mjs --test tests/project-request-names.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-request-names-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { projectRequestBody, projectRequestQuery, foreignRequestPath } = await import("../server/project-request-names.ts");
const { jsonObject, optionalJsonObject } = await import("../server/body.ts");
const { createApiKey, listApiKeys } = await import("../server/auth.ts");
const keysRoute = await import("../app/v1/keys/route.ts");

for (const name of ["sales", "ops"]) {
  fs.mkdirSync(path.join(DATA, "acme", "workspaces", name), { recursive: true });
  fs.writeFileSync(path.join(DATA, "acme", "workspaces", name, "AGENTS.md"), "# " + name + "\n");
}
const { key: admin } = await createApiKey("acme", "ops", undefined, undefined, "admin");

const post = (url: string, body: unknown) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a body's new names become the names routes read", () => {
  const body: Record<string, unknown> = { project: "sales", projects: ["a"], allProjects: true, name: "x" };
  assert.equal(projectRequestBody(body), null);
  assert.deepEqual(body, { workspace: "sales", workspaces: ["a"], allWorkspaces: true, name: "x" });
});

test("old names are read as they always were", () => {
  const body: Record<string, unknown> = { workspace: "sales", workspaces: null };
  assert.equal(projectRequestBody(body), null);
  assert.deepEqual(body, { workspace: "sales", workspaces: null });
});

test("both spellings of one field are refused", () => {
  assert.match(projectRequestBody({ project: "a", workspace: "a" }) ?? "", /send only one of project and workspace/);
  assert.match(projectRequestBody({ projects: [], workspaces: [] }) ?? "", /send only one of projects and workspaces/);
});

test("a nested payload is the caller's data and keeps its names", () => {
  const body = { event: { project: "theirs" }, inputs: { projects: [1] } };
  projectRequestBody(body);
  assert.deepEqual(body, { event: { project: "theirs" }, inputs: { projects: [1] } });
});

test("anything but an object is left alone", () => {
  for (const v of [null, [], "x", 7]) assert.equal(projectRequestBody(v), null);
});

test("the query string takes ?project= and ?projects=", () => {
  const q = new URLSearchParams("project=sales&limit=5");
  assert.deepEqual(projectRequestQuery(q), { changed: true });
  assert.equal(q.get("workspace"), "sales");
  assert.equal(q.has("project"), false);
  assert.equal(q.get("limit"), "5");
  const none = new URLSearchParams("workspace=sales");
  assert.deepEqual(projectRequestQuery(none), { changed: false });
  assert.match(projectRequestQuery(new URLSearchParams("project=a&workspace=b")).refusal ?? "", /send only one/);
});

test("other protocols' doors are foreign; foldrun's own routes are not", () => {
  for (const p of ["/v1/inbound/abc", "/v1/repos/webhooks/gitlab", "/v1/a2a", "/v1/a2a/x", "/v1/mcp", "/v1/messages", "/v1/messages/count_tokens"]) {
    assert.equal(foreignRequestPath(p), true, p);
  }
  for (const p of ["/v1/keys", "/v1/secrets", "/v1/mcp/clients", "/v1/projects/sales/hooks/f", "/v1/organization"]) {
    assert.equal(foreignRequestPath(p), false, p);
  }
});

test("jsonObject renames on /v1 routes, refuses both, and leaves foreign doors alone", async () => {
  assert.deepEqual(await jsonObject(post("https://api.example/v1/secrets", { projects: ["sales"] })), { workspaces: ["sales"] });
  await assert.rejects(jsonObject(post("https://api.example/v1/secrets", { project: "a", workspace: "a" })), (e: Error & { status?: number }) => e.status === 400);
  assert.deepEqual(await jsonObject(post("https://api.example/v1/inbound/x", { project: "theirs" })), { project: "theirs" });
  assert.deepEqual(await jsonObject(post("https://api.example/admin/thing", { project: "p" })), { project: "p" });
  assert.deepEqual(await optionalJsonObject(post("https://api.example/v1/organization", { projects: null })), { workspaces: null });
});

test("POST /v1/keys { projects } makes a key for that project alone", async () => {
  const req = new NextRequest("https://api.example/v1/keys", {
    method: "POST",
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "one-project", role: "viewer", projects: ["sales"] }),
  });
  const res = await keysRoute.POST(req);
  assert.equal(res.status, 200, await res.clone().text());
  const made = (await listApiKeys("acme")).find((k) => k.label === "one-project");
  assert.deepEqual(made?.workspaces, ["sales"]);
});

test("POST /v1/keys with both spellings is a 400", async () => {
  const req = new NextRequest("https://api.example/v1/keys", {
    method: "POST",
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "both", projects: ["sales"], workspaces: ["ops"] }),
  });
  assert.equal((await keysRoute.POST(req)).status, 400);
});
