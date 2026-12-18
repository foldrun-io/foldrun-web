// One line per API request (FOL-760): the route is the app's pattern, never the
// path sent; the tenant is the account resolveTenant found; nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import { accessLine, loggedPath, noteTenant, routeOf, withAccessLog } from "../server/access-log.ts";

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

test("an unknown path is logged as unmatched with no raw path; a non-API path is not logged; no caller means no tenant", () => {
  const a = lines(() => accessLine("POST", "/v1/zzz/abc-123?token=t", 404, performance.now(), {}));
  assert.match(a[0], /route=unmatched/);
  assert.doesNotMatch(a[0], /abc-123|token|tenant=/);
  assert.deepEqual(lines(() => accessLine("GET", "/_next/image?url=x", 200, performance.now(), {})), []);
});
