// R1a/b/c aliases (19 Dec 2026): for 30 days every removed R1 operation is
// answered by the route that took its place, with Deprecation and Sunset and
// one api.legacy_route line; R2's sender URLs stay gone (server/legacy-routes.ts).
//
//   node --import ./tests/register.mjs --test tests/legacy-routes.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { proxy } from "../proxy.ts";
import { ROUTE_REMOVALS } from "../server/api-version.ts";
import { publicBody } from "../server/public-names.ts";
import {
  LEGACY_ALIAS_VERSION, LEGACY_OPERATIONS, legacyAlias, legacyAliasOpen, legacyDeprecations, legacySunset, legacyTarget, routedPath,
} from "../server/legacy-routes.ts";

/** The sunset as the console would set it (the setting's fallback variable). */
const SUNSET = "2027-01-19";
function sunsetSet(t: { after: (fn: () => void) => void }, day: string | null = SUNSET): void {
  const before = process.env.FOLDRUN_API_LEGACY_SUNSET;
  if (day === null) delete process.env.FOLDRUN_API_LEGACY_SUNSET;
  else process.env.FOLDRUN_API_LEGACY_SUNSET = day;
  t.after(() => { if (before === undefined) delete process.env.FOLDRUN_API_LEGACY_SUNSET; else process.env.FOLDRUN_API_LEGACY_SUNSET = before; });
}

const APP = path.join(import.meta.dirname, "../app");
const KINDS = ["tools", "hooks", "knowledge", "memory", "skills"];

/** The route file that takes `pathname`, static segments before dynamic ones, as Next picks. */
function routeFile(pathname: string): string | null {
  let dir = APP;
  for (const seg of pathname.split("/").filter(Boolean)) {
    const entries = fs.readdirSync(dir);
    if (entries.includes(seg)) { dir = path.join(dir, seg); continue; }
    const dynamic = entries.find((e) => /^\[[^.\]]+\]$/.test(e));
    if (!dynamic) return null;
    dir = path.join(dir, dynamic);
  }
  const file = path.join(dir, "route.ts");
  return fs.existsSync(file) ? file : null;
}

/** A concrete path for a template: `{kind}` as each library kind, any other parameter as `x1`. */
function samples(template: string): string[] {
  const base = template.replace(/\{(?!kind\})\w+\}/g, "x1");
  return base.includes("{kind}") ? KINDS.map((k) => base.replace("{kind}", k)) : [base];
}

test("every removed R1 operation has an alias to a route that takes the same method", () => {
  assert.ok(LEGACY_OPERATIONS.length > 200, "the frozen R1a, R1b and R1c lists");
  for (const { method, path: template } of LEGACY_OPERATIONS) {
    for (const sample of samples(template)) {
      const alias = legacyAlias(method, sample);
      assert.ok(alias, `${method} ${sample}`);
      const file = routeFile(alias.to);
      assert.ok(file, `${method} ${sample} -> ${alias.to}: no route`);
      assert.match(fs.readFileSync(file, "utf8"), new RegExp(`export (async )?(function|const) ${method}\\b`), `${method} ${alias.to}`);
    }
  }
});

test("R2's sender URLs and old A2A paths have no alias", () => {
  const r2 = ROUTE_REMOVALS.filter((r) => /^\/v1\/(hooks|inbox|events)\/\{tenant\}/.test(r.path));
  assert.equal(r2.length, 4);
  for (const { method, path: template } of r2) assert.equal(legacyAlias(method, samples(template)[0]), null, `${method} ${template}`);
  for (const p of ["/v1/hooks/acme/desk/note", "/v1/inbox/acme/desk/mail", "/v1/events/acme/desk/run-1", "/a2a/acme/desk", "/a2a/acme/desk/flows/note"]) {
    assert.equal(legacyAlias("POST", p), null, p);
    assert.equal(legacyAlias("GET", p), null, p);
  }
});

test("an alias is only for an operation that existed", () => {
  assert.equal(legacyAlias("DELETE", "/v1/workspaces/desk/runs"), null, "runs were never deleted in bulk");
  assert.equal(legacyAlias("GET", "/v1/library/agents"), null, "agents were never a library kind");
  assert.equal(legacyAlias("GET", "/v1/library"), null);
  assert.equal(legacyAlias("GET", "/v1/workspacesx"), null);
  assert.equal(legacyAlias("GET", "/v1/projects"), null, "the new routes are no alias");
});

test("each old path goes where the rename sent it", () => {
  const cases: [string, string][] = [
    ["/v1/workspaces", "/v1/projects"],
    ["/v1/workspaces/desk/sessions/c1/messages", "/v1/projects/desk/sessions/c1/messages"],
    ["/v1/account", "/v1/organization/defaults"],
    ["/v1/account/agents-md", "/v1/organization/agents-md"],
    ["/v1/account/usage/calls", "/v1/organization/usage/calls"],
    ["/v1/team", "/v1/organization"],
    ["/v1/team/defaults", "/v1/organization/defaults"],
    ["/v1/team/invites/i1/resend", "/v1/organization/invites/i1/resend"],
    ["/v1/cli/team", "/v1/cli/organization"],
    ["/v1/library/skills", "/v1/organization/skills"],
    ["/v1/library/tools/history", "/v1/organization/tools/history"],
    ["/v1/library/skills/import", "/v1/organization/skills/import"],
    ["/v1/library/gallery", "/v1/organization/gallery"],
    ["/v1/hooks", "/v1/organization/hooks"],
    ["/v1/memory/history", "/v1/organization/memory/history"],
  ];
  for (const [from, to] of cases) assert.equal(legacyTarget(from), to, from);
  const alias = legacyAlias("GET", "/v1/workspaces/desk/runs/run-1");
  assert.deepEqual(alias, {
    route: "GET /v1/workspaces/<workspace>/runs/<runId>",
    target: "GET /v1/projects/<workspace>/runs/<runId>",
    template: "/v1/workspaces/{workspace}/runs/{runId}",
    to: "/v1/projects/desk/runs/run-1",
  });
});

test("the proxy rewrites an alias with its query, Deprecation, Sunset and the successor", async (t) => {
  sunsetSet(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-21T00:00:00Z") });
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { lines.push(args.join(" ")); });
  const res = await proxy(new NextRequest("http://x/v1/workspaces/desk/sessions/c1/messages?waiting=1"));
  const rewrite = res.headers.get("x-middleware-rewrite");
  assert.ok(rewrite, "rewritten, not passed through");
  const url = new URL(rewrite);
  assert.equal(url.pathname, "/v1/projects/desk/sessions/c1/messages");
  assert.equal(url.searchParams.get("waiting"), "1");
  assert.match(res.headers.get("deprecation") ?? "", /^@\d+$/);
  assert.equal(res.headers.get("sunset"), new Date(SUNSET).toUTCString());
  assert.match(res.headers.get("link") ?? "", /rel="deprecation"/);
  assert.match(res.headers.get("link") ?? "", /<\/v1\/projects\/desk\/sessions\/c1\/messages>; rel="successor-version"/);
  const line = lines.find((l) => l.includes("api.legacy_route"));
  assert.ok(line, "one api.legacy_route line");
  assert.match(line, /method=GET/);
  assert.match(line, /route=\/v1\/workspaces\/\{workspace\}\/sessions\/\{context\}\/messages/);
  assert.match(line, /tenant=none/);
  assert.match(line, /kind=none/);
  assert.doesNotMatch(line, /dropped/, "every field fits ops-log's shapes");
  assert.doesNotMatch(line, /desk|c1|waiting/, "names the route, never the path or query");
});

test("an alias keeps the shapes production answered with, unless the caller asks for a version", async () => {
  const plain = await proxy(new NextRequest("http://x/v1/workspaces"));
  assert.equal(plain.headers.get("foldrun-version"), LEGACY_ALIAS_VERSION);
  const asked = await proxy(new NextRequest("http://x/v1/workspaces", { headers: { "foldrun-version": "2026-11-30" } }));
  assert.equal(asked.headers.get("foldrun-version"), "2026-11-30");
  const current = await proxy(new NextRequest("http://x/v1/projects"));
  assert.notEqual(current.headers.get("foldrun-version"), LEGACY_ALIAS_VERSION, "a new route is not capped");
  assert.equal(current.headers.get("deprecation"), null);
});

test("an R2 URL is not rewritten", async () => {
  const res = await proxy(new NextRequest("http://x/v1/hooks/acme/desk/note", { method: "POST" }));
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
  assert.equal(res.headers.get("deprecation"), null);
});

test("the sunset is the console's api.legacy_sunset; unset, an alias answers with no Sunset and no end", async (t) => {
  sunsetSet(t, null);
  assert.equal(legacySunset(), null);
  assert.equal(legacyAliasOpen("2099-01-01"), true);
  const res = await proxy(new NextRequest("http://x/v1/workspaces"));
  assert.ok(res.headers.get("x-middleware-rewrite"));
  assert.match(res.headers.get("deprecation") ?? "", /^@\d+$/);
  assert.equal(res.headers.get("sunset"), null);
  assert.ok(legacyDeprecations().every((d) => d.sunsetAt === undefined));
  process.env.FOLDRUN_API_LEGACY_SUNSET = "2027-02-03";
  assert.equal(legacySunset(), "2027-02-03", "a new value is read on the next request, no restart");
  assert.equal((await proxy(new NextRequest("http://x/v1/workspaces"))).headers.get("sunset"), new Date("2027-02-03").toUTCString());
});

test("an open-ended alias does not inherit the target's Sunset header", async (t) => {
  sunsetSet(t, null);
  const res = await proxy(new NextRequest("http://x/v1/workspaces/desk/repo"));
  assert.ok(res.headers.get("x-middleware-rewrite"));
  assert.equal(res.headers.get("sunset"), null);
  assert.match(res.headers.get("link") ?? "", /<\/v1\/projects\/desk\/repo>; rel="successor-version"/);
});

test("past the sunset an alias is a 404 that names the new route", async (t) => {
  sunsetSet(t);
  assert.equal(legacyAliasOpen("2026-12-20"), true);
  assert.equal(legacyAliasOpen(SUNSET), false);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(SUNSET + "T00:00:01Z") });
  const res = await proxy(new NextRequest("http://x/v1/account/agents-md", { headers: { "x-foldrun-error-shape": "" } }));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
  const body = JSON.stringify(await res.json());
  assert.match(body, /GET \/v1\/account\/agents-md was removed on 2027-01-19: it is GET \/v1\/organization\/agents-md now/);
  assert.match(body, /route_moved/);
  assert.match(body, /run `foldrun update`/, "an old CLI is told how to get the new routes");
});

test("API keys → API finds each recorded alias route with its dates", (t) => {
  sunsetSet(t);
  const deps = legacyDeprecations();
  for (const { method, path: template } of LEGACY_OPERATIONS) {
    const alias = legacyAlias(method, samples(template)[0])!;
    const dep = deps.find((d) => d.route === alias.route);
    assert.ok(dep, alias.route);
    assert.equal(dep.sunsetAt, SUNSET);
    assert.equal(dep.movedTo, alias.target);
  }
});

test("a handler reads an alias as its new path, so scope checks and names see the route it serves", () => {
  const at = (method: string, p: string) => routedPath({ method, url: "http://x" + p });
  assert.equal(at("GET", "/v1/workspaces/other/runs?x=1"), "/v1/projects/other/runs", "a key's projects are checked on /v1/projects/<name>");
  assert.equal(at("PATCH", "/v1/account"), "/v1/organization/defaults");
  assert.equal(at("GET", "/v1/projects/desk/runs"), "/v1/projects/desk/runs");
  assert.equal(at("POST", "/v1/hooks/acme/desk/note"), "/v1/hooks/acme/desk/note", "R2 is never read as a shelf");
  assert.equal(at("DELETE", "/v1/workspaces/desk/runs"), "/v1/workspaces/desk/runs", "no alias, no mapping");
});

test("an aliased answer is in the public names of its new route (agents, not steps)", () => {
  const record = { id: "r1", steps: [{ agent: "shell", status: "done" }] };
  const at = (p: string) => publicBody(new Request("http://x" + p), record) as Record<string, unknown>;
  const now = at("/v1/projects/desk/runs/r1");
  assert.ok("agents" in now && !("steps" in now), JSON.stringify(now));
  assert.deepEqual(at("/v1/workspaces/desk/runs/r1"), now, "the rewrite leaves the old URL on the request; the names must not follow it");
});
