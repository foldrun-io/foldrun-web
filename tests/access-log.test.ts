// One line per API request (FOL-760): the route is the app's pattern, never the
// path sent; the tenant is the account resolveTenant found; nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import { accessLine, loggedPath, noteTenant, routeOf, routeWords, shapeOf, withAccessLog } from "../server/access-log.ts";
import { DEPRECATIONS, ROUTE_REMOVALS } from "../server/api-version.ts";

function lines(fn: () => void): string[] {
  const out: string[] = [];
  const saved = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = (...a: unknown[]) => void out.push(a.join(" "));
  try {
    fn();
  } finally {
    [console.log, console.warn, console.error] = saved;
  }
  return out;
}

test("a path becomes the app's own pattern: ids are braces, the most literal pattern wins, an unknown /v1 path is unmatched", () => {
  assert.equal(routeOf("/v1/customers"), "/v1/customers");
  assert.equal(routeOf("/v1/customers/"), "/v1/customers");
  assert.equal(routeOf("/v1/organization/usage/budget"), "/v1/organization/usage/budget");
  assert.match(routeOf("/v1/projects/acme-prod/runs"), /^\/v1\/projects\/\{[a-z]+\}\/runs$/);
  assert.equal(routeOf("/v1/no-such-thing/sk-live-secret"), "unmatched");
  assert.equal(loggedPath("/v1/no-such-thing"), true);
  assert.equal(loggedPath("/_next/static/x.js"), false);
  assert.equal(loggedPath("/livez"), false);
});

test("the line carries route, method, status, ms and tenant — never the path, the query or a header", () => {
  const { seen } = withAccessLog(() => {
    noteTenant("acme");
    noteTenant("other");
  });
  assert.equal(seen.tenant, "acme", "the first answer is kept");
  const got = lines(() => accessLine("get", "/v1/customers?api_key=sk-secret&x=1", 403, performance.now() - 7, seen));
  assert.equal(got.length, 1);
  assert.match(got[0], /api\.request/);
  assert.match(got[0], /route=\/v1\/customers /);
  assert.match(got[0], /method=GET/);
  assert.match(got[0], /status=403/);
  assert.match(got[0], /ms=\d+/);
  assert.match(got[0], /tenant=acme/);
  assert.doesNotMatch(got[0], /sk-secret|api_key|dropped/);
});

test("an unknown path is logged as unmatched with its shape only; a non-API path is not logged; no caller means no tenant", () => {
  const a = lines(() => accessLine("POST", "/v1/zzz/abc-123?token=t", 404, performance.now(), {}));
  assert.match(a[0], /route=unmatched/);
  assert.match(a[0], /shape=\/v1\/\{x\}\/\{x\}/);
  assert.doesNotMatch(a[0], /abc-123|token|tenant=/);
  assert.deepEqual(lines(() => accessLine("GET", "/_next/image?url=x", 200, performance.now(), {})), []);
});

test("an unmatched path's shape keeps only route words and hides every name, id, token and query (22 Dec 2026)", () => {
  assert.equal(shapeOf("/v1/hooks/acme/main/deploy"), "/v1/hooks/{x}/{x}/deploy", "the removed R2 route's words stay, the organization and project a customer named do not");
  assert.equal(shapeOf("/v1/workspaces/sales-desk/runs"), "/v1/workspaces/{x}/runs", "a renamed route's word stays, a project name does not");
  assert.equal(shapeOf("/v1/team/usage"), "/v1/team/usage");
  assert.equal(shapeOf("/v1/account/ways-in"), "/v1/account/ways-in");
  assert.equal(shapeOf("/v1/projects/weekly-digest/flows/morning-brief/run"), "/v1/projects/{x}/flows/{x}/run", "plain lowercase names are hidden");
  assert.equal(shapeOf("/v1/zzz/acme"), "/v1/{x}/{x}", "a word that is no route's is hidden");
  assert.equal(shapeOf("/v1/sessions/ctx-7f3a9c/messages"), "/v1/sessions/{x}/messages", "a segment with a digit is an id");
  assert.equal(shapeOf("/v1/inbox/4f1e8a2b9c0d4e5f6a7b8c9d0e1f2a3b"), "/v1/inbox/{x}");
  assert.equal(shapeOf("/v1/x/sk-live-abc"), "/v1/{x}/{x}");
  assert.equal(shapeOf("/v1/a%2Fb/UPPER/" + "a".repeat(25)), "/v1/{x}/{x}/{x}", "encoded, upper case and long segments are hidden");
  assert.equal(shapeOf("/v1/projects/p-prj-27892e25183e1f4c/runs"), "/v1/projects/{x}/runs", "route words are kept, ids are not");
  assert.equal(shapeOf("/v1" + "/runs".repeat(20)), "/v1" + "/runs".repeat(11) + "/...", "at most 12 segments");
  assert.ok(shapeOf("/v1" + "/organization".repeat(11)).length <= 120, "at most 120 characters, the route form core accepts");
  const got = lines(() => accessLine("GET", "/v1/old/fr_api_9XyZ0123456789abcdef?x=1", 404, performance.now(), { tenant: "acme" }));
  assert.match(got[0], /shape=\/v1\/\{x\}\/\{x\}/);
  assert.doesNotMatch(got[0], /fr_api|9XyZ|x=1|old/);
  const matched = lines(() => accessLine("GET", "/v1/customers", 200, performance.now(), {}));
  assert.doesNotMatch(matched[0], /shape=/, "a matched route carries its pattern only");
});

test("the shape's word list holds every removed route and every deprecated route's words", () => {
  const words = routeWords();
  const literal = (path: string) => path.split("/").filter((seg) => seg && !/^[{<]/.test(seg));
  for (const r of ROUTE_REMOVALS) for (const w of literal(r.path)) assert.ok(words.has(w), `${r.path}: ${w}`);
  // DEPRECATIONS name their route as "METHOD /v1/…/<placeholder>/…".
  for (const d of DEPRECATIONS) for (const w of literal(d.route.split(" ")[1] ?? "")) assert.ok(words.has(w), `${d.route}: ${w}`);
  for (const w of ["team", "account", "workspaces", "library", "hooks", "inbox", "events"]) assert.ok(words.has(w), w);
});
