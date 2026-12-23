// Requests take the new names (`project`, `projects`, `allProjects`,
// `ifProjects`), as answers have since Foldrun-Version 2026-12-27. From
// 2026-12-29 the old names (`workspace`, `workspaces`, `allWorkspaces`,
// `ifWorkspaces`) are a 400 naming the new one; a caller pinned earlier may
// send either. The rename is the body's top level, three named nested places
// and the query string; any other nested payload, and the doors that carry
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
const { projectRequestBody, projectRequestNames, projectQueryRefusal, projectQueryParam, foreignRequestPath, PROJECT_REQUEST_VERSION } = await import("../server/project-request-names.ts");
const { jsonObject, optionalJsonObject, projectQuery } = await import("../server/body.ts");
const { CURRENT_API_VERSION } = await import("../server/api-version.ts");
const OLD = "2026-12-28";
const { createApiKey, listApiKeys } = await import("../server/auth.ts");
const keysRoute = await import("../app/v1/keys/route.ts");

for (const name of ["sales", "ops"]) {
  fs.mkdirSync(path.join(DATA, "acme", "workspaces", name), { recursive: true });
  fs.writeFileSync(path.join(DATA, "acme", "workspaces", name, "AGENTS.md"), "# " + name + "\n");
}
const { key: admin } = await createApiKey("acme", "ops", undefined, undefined, "admin");

const post = (url: string, body: unknown, version?: string) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", ...(version ? { "foldrun-version": version } : {}) }, body: JSON.stringify(body) });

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

test("a route reads ?project=, or the older ?workspace=", () => {
  assert.equal(projectQueryParam(new URLSearchParams("project=sales")), "sales");
  assert.equal(projectQueryParam(new URLSearchParams("workspace=ops")), "ops");
  assert.equal(projectQueryParam(new URLSearchParams("limit=5")), null);
  assert.match(projectQueryRefusal(new URLSearchParams("project=a&workspace=b")) ?? "", /send only one/);
  assert.equal(projectQueryRefusal(new URLSearchParams("project=a")), null);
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
  await assert.rejects(jsonObject(post("https://api.example/v1/secrets", { project: "a", workspace: "a" }, OLD)), (e: Error & { status?: number }) => e.status === 400);
  assert.deepEqual(await jsonObject(post("https://api.example/v1/inbound/x", { project: "theirs" })), { project: "theirs" });
  assert.deepEqual(await jsonObject(post("https://api.example/v1/inbound/x", { workspace: "theirs" })), { workspace: "theirs" });
  assert.deepEqual(await jsonObject(post("https://api.example/admin/thing", { project: "p" })), { project: "p" });
  assert.deepEqual(await optionalJsonObject(post("https://api.example/v1/organization", { projects: null })), { workspaces: null });
});

test("the current version is the one that takes only the new names", () => {
  assert.equal(CURRENT_API_VERSION, PROJECT_REQUEST_VERSION);
  assert.ok(OLD < PROJECT_REQUEST_VERSION);
});

test("an old name in the body is a 400 naming the new one, on the current version", async () => {
  for (const [old, next, value] of [["workspace", "project", "sales"], ["workspaces", "projects", ["sales"]], ["allWorkspaces", "allProjects", true], ["ifWorkspaces", "ifProjects", null]] as const) {
    await assert.rejects(jsonObject(post("https://api.example/v1/secrets", { name: "X", [old]: value })), (e: Error & { status?: number }) =>
      e.status === 400 && e.message.includes(`${old} is now ${next}`) && e.message.includes(PROJECT_REQUEST_VERSION), old);
    await assert.rejects(jsonObject(post("https://api.example/v1/secrets", { name: "X", [old]: value }, CURRENT_API_VERSION)), (e: Error & { status?: number }) => e.status === 400, old);
  }
});

test("a caller pinned earlier keeps sending the old names, and may send the new", async () => {
  assert.deepEqual(await jsonObject(post("https://api.example/v1/secrets", { workspace: "sales", ifWorkspaces: null }, OLD)), { workspace: "sales", ifWorkspaces: null });
  assert.deepEqual(await jsonObject(post("https://api.example/v1/secrets", { project: "sales", ifProjects: ["a"] }, OLD)), { workspace: "sales", ifWorkspaces: ["a"] });
  assert.deepEqual(await jsonObject(post("https://api.example/v1/secrets", { project: "sales", ifProjects: ["a"] })), { workspace: "sales", ifWorkspaces: ["a"] });
});

test("the named nested places follow the same rule; other nested payloads are left alone", () => {
  const onboarding = { checklist: { project: "sales", dismissed: true } };
  assert.equal(projectRequestNames("PATCH", "/v1/me/onboarding", onboarding, true), null);
  assert.deepEqual(onboarding, { checklist: { workspace: "sales", dismissed: true } });
  assert.match(projectRequestNames("PATCH", "/v1/me/onboarding", { checklist: { workspace: "sales" } }, true) ?? "", /^checklist: workspace is now project/);
  assert.equal(projectRequestNames("PATCH", "/v1/me/onboarding", { checklist: { workspace: "sales" } }, false), null);

  const mail = { preferences: [{ category: "runs", enabled: true, project: "sales" }, { category: "issues", enabled: false }] };
  assert.equal(projectRequestNames("PATCH", "/v1/me/notifications", mail, true), null);
  assert.deepEqual(mail.preferences[0], { category: "runs", enabled: true, workspace: "sales" });
  assert.match(projectRequestNames("PATCH", "/v1/me/notifications", { preferences: [{ category: "runs", enabled: true, workspace: "sales" }] }, true) ?? "", /^preferences\[\]: workspace is now project/);

  const consent = { shown: { role: "admin", projects: ["sales"], allProjects: false } };
  assert.equal(projectRequestNames("POST", "/v1/mcp/oauth/authorize", consent, true), null);
  assert.deepEqual(consent.shown, { role: "admin", workspaces: ["sales"], allWorkspaces: false });

  const other = { shown: { workspace: "theirs" } };
  assert.equal(projectRequestNames("POST", "/v1/keys", other, true), null);
  assert.deepEqual(other, { shown: { workspace: "theirs" } });
});

test("?workspace= is a 400 on the current version; earlier pins may send either", () => {
  const get = (q: string, version?: string) => new Request(`https://api.example/v1/issues?${q}`, { headers: version ? { "foldrun-version": version } : {} });
  assert.equal(projectQuery(get("project=sales")), "sales");
  assert.throws(() => projectQuery(get("workspace=sales")), (e: Error & { status?: number }) => e.status === 400 && /workspace is now project/.test(e.message));
  assert.equal(projectQuery(get("workspace=sales", OLD)), "sales");
  assert.equal(projectQuery(get("project=sales", OLD)), "sales");
  assert.throws(() => projectQuery(get("project=a&workspace=b", OLD)), (e: Error & { status?: number }) => e.status === 400);
  assert.equal(projectQuery(get("limit=5")), null);
  assert.match(projectQueryRefusal(new URLSearchParams("workspace=a"), true) ?? "", /workspace is now project/);
  assert.equal(projectQueryRefusal(new URLSearchParams("workspace=a"), false), null);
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

test("POST /v1/keys { projects: \"prod\" } is a 400, never a key for every project", async () => {
  for (const projects of ["prod", ["sales", 1], {}]) {
    const req = new NextRequest("https://api.example/v1/keys", {
      method: "POST",
      headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "bad-scope", projects }),
    });
    assert.equal((await keysRoute.POST(req)).status, 400, JSON.stringify(projects));
  }
  assert.equal((await listApiKeys("acme")).some((k) => k.label === "bad-scope"), false);
});

test("GET /v1/issues?project= reaches the route as the project", async () => {
  const issues = await import("../app/v1/issues/route.ts");
  const res = await issues.GET(new NextRequest("https://api.example/v1/issues?project=sales", { headers: { authorization: `Bearer ${admin}` } }));
  assert.equal(res.status, 200, await res.clone().text());
});

test("GET /v1/issues?workspace= is a 400 naming project on the current version, and answers a caller pinned earlier", async () => {
  const issues = await import("../app/v1/issues/route.ts");
  const now = await issues.GET(new NextRequest("https://api.example/v1/issues?workspace=sales", { headers: { authorization: `Bearer ${admin}` } }));
  assert.equal(now.status, 400);
  assert.match(await now.text(), /workspace is now project/);
  const pinned = await issues.GET(new NextRequest("https://api.example/v1/issues?workspace=sales", { headers: { authorization: `Bearer ${admin}`, "foldrun-version": OLD } }));
  assert.equal(pinned.status, 200, await pinned.clone().text());
});

test("POST /v1/keys { workspaces } is a 400 on the current version, and still makes the key for a caller pinned earlier", async () => {
  const send = (label: string, version?: string) => keysRoute.POST(new NextRequest("https://api.example/v1/keys", {
    method: "POST",
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json", ...(version ? { "foldrun-version": version } : {}) },
    body: JSON.stringify({ label, role: "viewer", workspaces: ["sales"] }),
  }));
  const now = await send("old-name-now");
  assert.equal(now.status, 400);
  assert.match(await now.text(), /workspaces is now projects/);
  assert.equal((await listApiKeys("acme")).some((k) => k.label === "old-name-now"), false);
  const pinned = await send("old-name-pinned", OLD);
  assert.equal(pinned.status, 200, await pinned.clone().text());
  assert.deepEqual((await listApiKeys("acme")).find((k) => k.label === "old-name-pinned")?.workspaces, ["sales"]);
});

test("the audit log says secret.projects, and secret.workspaces to a caller pinned earlier", async () => {
  const { audit, queryAudit } = await import("../server/audit.ts");
  await audit("secret.workspaces", { actor: "owner@acme.test", tenant: "acme", subject: "TOKEN", detail: { name: "TOKEN", workspaces: ["sales"] } });
  const now = await queryAudit({ tenant: "acme", action: "secret.projects" });
  assert.equal(now.entries[0]?.action, "secret.projects");
  const byOld = await queryAudit({ tenant: "acme", action: "secret.workspaces" });
  assert.equal(byOld.entries[0]?.action, "secret.projects", "the old name finds the same entries");
  const pinned = await queryAudit({ tenant: "acme", action: "secret.projects", legacyProjectActions: true });
  assert.equal(pinned.entries[0]?.action, "secret.workspaces");
  const older = await queryAudit({ tenant: "acme", action: "secret", legacyActions: true });
  assert.equal(older.entries[0]?.action, "secret.workspaces");
});

test("an invite with a malformed projects scope is a 400, never an invite to every project", async () => {
  const org = await import("../app/v1/organization/route.ts");
  const U = await import("../server/users.ts");
  const owner = await U.createUser("owner@inviter.test", "a long and unusual passphrase 42!", "inviter", { request: "free" });
  await U.setEmailVerified(owner.id);
  const { key: person } = await createApiKey("inviter", "cli · laptop", owner.email, undefined, "admin", null, {
    origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000), personBound: { credential: { user: owner.id } as never },
  });
  for (const projects of ["prod", ["sales", 1], {}]) {
    const req = new NextRequest("https://api.example/v1/organization", {
      method: "POST",
      headers: { authorization: `Bearer ${person}`, "content-type": "application/json" },
      body: JSON.stringify({ role: "viewer", projects }),
    });
    const res = await org.POST(req);
    assert.equal(res.status, 400, JSON.stringify(projects));
    assert.match(await res.text(), /projects must be a list/);
  }
  const ok = await org.POST(new NextRequest("https://api.example/v1/organization", {
    method: "POST",
    headers: { authorization: `Bearer ${person}`, "content-type": "application/json" },
    body: JSON.stringify({ role: "viewer", projects: null }),
  }));
  assert.equal(ok.status, 200, await ok.clone().text());
});

test("POST /v1/keys with both spellings is a 400", async () => {
  const req = new NextRequest("https://api.example/v1/keys", {
    method: "POST",
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "both", projects: ["sales"], workspaces: ["ops"] }),
  });
  assert.equal((await keysRoute.POST(req)).status, 400);
});
