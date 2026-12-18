// FOL-682: the table of what an OAuth app's token opens on the REST API
// (server/oauth-app-scopes.ts), held to the real routes. Every rule opens at
// least one route that exists; nothing that is a person's own, or that would
// let an app reach past its connection (keys, the team, sign-in, secrets,
// connected apps, billing, webhooks, share links…), is ever opened; a route
// the table does not name is closed.
//
//   node --import ./tests/register.mjs --test tests/oauth-app-scopes.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { ROUTES } from "../server/openapi-routes.ts";
import { APP_ROUTES, APP_SCOPES, scopeForRoute, roleCeiling, roleAllows } from "../server/oauth-app-scopes.ts";

const concrete = (p: string) => p.replace(/\{[^}]+\}/g, "x1");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

test("every rule opens a route that exists", () => {
  for (const [methods, pattern] of APP_ROUTES) {
    const hit = ROUTES.some((r) => r.methods.some((m) => methods.includes(m as never)) && pattern.test(concrete(r.path)) && methods.some((m) => r.methods.includes(m)));
    assert.ok(hit, `${methods.join("|")} ${pattern} matches no route in server/openapi-routes.ts`);
  }
});

const NEVER: RegExp[] = [
  /^\/v1\/(keys|auth|mcp|oauth|billing|secrets|audit|webhooks|cli|support|signup|unsubscribe|avatars|metrics|approve|events|inbound|inbox|identity|network|extract)(\/|$)/,
  /^\/v1\/organization(?:$|\/(?:members|invites|transfer)(?:\/|$))/,
  /^\/v1\/me\/(notifications|preferences|onboarding|invites)/,
  /^\/v1\/organization\/(close|export|diagnostics|model|providers|pause|beta|agents-md|telemetry|backups|usage\/members|search)/,
  /^\/v1\/projects\/x1\/(hooks|shares|sessions|shared-agent|pause|assistant|tools|snapshots|source\/share|notify\/test|notify\/deliveries\/x1)/,
  /^\/v1\/customers/,
];

test("nothing a person keeps for themselves is ever opened to an app", () => {
  const opened: string[] = [];
  for (const r of ROUTES) {
    if (!r.path.startsWith("/v1/")) continue;
    for (const m of r.methods.filter((x) => METHODS.includes(x))) {
      const scope = scopeForRoute(m, concrete(r.path));
      if (!scope) continue;
      opened.push(`${m} ${r.path} → ${scope}`);
      assert.ok(!NEVER.some((n) => n.test(concrete(r.path))), `${m} ${r.path} must never open to an app (got ${scope})`);
    }
  }
  // The project's own lifecycle and a run's deletion stay a person's or a key's.
  for (const [m, p] of [["POST", "/v1/projects"], ["PATCH", "/v1/projects/x1"], ["DELETE", "/v1/projects/x1"], ["DELETE", "/v1/projects/x1/runs/x1"], ["POST", "/v1/projects/x1/runs/bulk"], ["PATCH", "/v1/organization/defaults"]]) {
    assert.equal(scopeForRoute(m, p), null, `${m} ${p}`);
  }
  assert.ok(opened.length > 30, opened.join("\n"));
});

test("a write scope is never what a reading route needs, and every read is GET-shaped", () => {
  for (const [methods, , scope] of APP_ROUTES) {
    if (APP_SCOPES[scope] === "viewer") {
      // POST …/filter tries a payload against a flow's filter and changes nothing.
      assert.ok(methods.every((m) => m === "GET") || String(APP_ROUTES.find((r) => r[2] === scope && r[0] === methods)?.[1]).includes("filter"), `${scope} on ${methods.join("|")}`);
    }
  }
});

test("routes the table does not name are closed; odd paths and HEAD", () => {
  assert.equal(scopeForRoute("GET", "/v1/projects/desk/runs"), "runs:read");
  assert.equal(scopeForRoute("HEAD", "/v1/projects/desk/runs"), "runs:read");
  assert.equal(scopeForRoute("OPTIONS", "/v1/projects/desk/runs"), null);
  assert.equal(scopeForRoute("GET", "/v1/projects/desk/runs/"), null);
  assert.equal(scopeForRoute("GET", "/v1/projects//runs"), null);
  assert.equal(scopeForRoute("GET", "/v1/projects/desk/../../keys"), null);
  assert.equal(scopeForRoute("GET", "/v1/projects/desk/runs/r1/unknown-new-thing"), null);
  assert.equal(scopeForRoute("GET", "/v1/a-route-added-tomorrow"), null);
  assert.equal(scopeForRoute("PUT", "/v1/organization/gallery"), null);
  assert.equal(scopeForRoute("POST", "/v1/organization/gallery"), null, "installing from the gallery stays a person's");
  assert.equal(scopeForRoute("GET", "/v1/organization/hooks"), "project:read");
  assert.equal(scopeForRoute("POST", "/v1/organization/hooks/team/project/flow"), null);
  assert.equal(scopeForRoute("PUT", "/v1/organization/skills"), "project:write");
  // Codex round 1: a run's promotion edits an eval file; extract reads a file; import names a second project.
  assert.equal(scopeForRoute("POST", "/v1/projects/desk/runs/r1/promote"), "project:write");
  assert.equal(scopeForRoute("POST", "/v1/projects/desk/storage/extract"), null);
  assert.equal(scopeForRoute("POST", "/v1/projects/desk/agents/import"), null);
  assert.equal(scopeForRoute("GET", "/v1/projects/desk/agents/import"), "project:read");
  // Codex round 2: notification URLs (a credential) are on these two.
  assert.equal(scopeForRoute("GET", "/v1/organization/defaults"), null);
  assert.equal(scopeForRoute("GET", "/v1/organization/jobs"), null);
  assert.equal(scopeForRoute("GET", "/v1/organization/usage"), "organization:read");
});

test("roles: a grant holding only reads is a viewer; a write scope needs an editor", () => {
  assert.equal(roleCeiling(["runs:read", "storage:read"]), "viewer");
  assert.equal(roleCeiling(["runs:read", "flows:run"]), "editor");
  assert.equal(roleAllows("viewer", "flows:run"), false);
  assert.equal(roleAllows("editor", "storage:write"), true);
  assert.equal(roleAllows("viewer", "organization:read"), true);
});

test("a project check that goes online needs project:write as well", async () => {
  const { alsoNeeds } = await import("../server/oauth-app-scopes.ts");
  assert.equal(alsoNeeds("GET", "/v1/projects/desk/check", new URLSearchParams("online=1")), "project:write");
  assert.equal(alsoNeeds("GET", "/v1/projects/desk/check", new URLSearchParams("online=true")), "project:write");
  assert.equal(alsoNeeds("GET", "/v1/projects/desk/check", new URLSearchParams("")), null);
});
