// Any /v1 path no route takes answers JSON (9 Dec 2026, a customer's report:
// GET /v1/organization/balance and GET /v1/runs answered Next's HTML not-found
// page, with no request id). The catch-all route answers the refusal every
// route gives, in the caller's error shape; the server stamps a request id on
// every /v1 answer and on its access line; the catch-all is no route of the
// API (spec, docs check, route lists).
//
//   node --import ./tests/register.mjs --test tests/v1-unknown-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { withErrorShape } from "../server/error-shape.ts";
import { accessLine, loggedPath, newRequestId, withAccessLog } from "../server/access-log.ts";
import { proxy } from "../proxy.ts";

const ROUTE = path.join(import.meta.dirname, "../app/v1/[[...unknown]]/route.ts");

test("the catch-all route exists, optional so a bare /v1 is taken too", () => {
  assert.ok(fs.existsSync(ROUTE), "app/v1/[[...unknown]]/route.ts");
});

test("an unknown /v1 path is a JSON 404 in the caller's error shape, for every method", async () => {
  const route = (await import(ROUTE)) as Record<string, (req: NextRequest) => Response | Promise<Response>>;
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const req = new NextRequest(`https://api.example.test/v1/organization/balance?x=1`, { method });
    const res = await withErrorShape("anthropic", () => route[method]!(req));
    assert.equal(res.status, 404, method);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/, method);
    assert.equal(res.headers.get("cache-control"), "no-store", method);
    const body = (await res.json()) as { type: string; error: { type: string; message: string } };
    assert.equal(body.type, "error");
    assert.equal(body.error.type, "not_found_error");
    assert.match(body.error.message, new RegExp(`^no route ${method} /v1/organization/balance — the routes are listed at /v1/openapi\\.json$`));
  }
  const legacy = await withErrorShape("legacy", () => route.GET!(new NextRequest("https://api.example.test/v1/runs?status=running")));
  assert.equal(legacy.status, 404);
  assert.deepEqual(await legacy.json(), { error: "no route GET /v1/runs — the routes are listed at /v1/openapi.json" });
  const bare = await withErrorShape("anthropic", () => route.GET!(new NextRequest("https://api.example.test/v1")));
  assert.equal(bare.status, 404);
});

test("an Anthropic SDK route foldrun does not serve says what to use instead (FOL-510)", async () => {
  const route = (await import(ROUTE)) as Record<string, (req: NextRequest) => Response | Promise<Response>>;
  for (const [method, p, want] of [["POST", "/v1/oauth/token", /ANTHROPIC_AUTH_TOKEN/], ["GET", "/v1/environments/e/work", /Managed Agents/], ["POST", "/v1/complete", /POST \/v1\/messages/]] as const) {
    const res = await withErrorShape("anthropic", () => route[method]!(new NextRequest(`https://api.example.test${p}`, { method })));
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get("x-should-retry"), "false");
    const { error } = (await res.json()) as { error: { type: string; message: string; code?: string } };
    assert.equal(error.type, "not_found_error");
    assert.equal(error.code, "route_not_offered");
    assert.match(error.message, want);
  }
});

test("the catch-all is no route of the API: the spec and every route list leave it out", async () => {
  const gen = (await import("../scripts/gen-openapi.mjs")) as { walkRoutes(): { path: string }[] };
  const paths = gen.walkRoutes().map((r) => r.path);
  assert.ok(paths.length > 100, "the walk found the routes");
  assert.ok(!paths.some((p) => p.includes("unknown")), paths.filter((p) => p.includes("unknown")).join(", "));
  const { ROUTES } = await import("../server/openapi-routes.ts");
  assert.ok(!ROUTES.some((r: { path: string }) => r.path.includes("unknown")));
});

test("a request id: the gateway's form, new each time, on the access line; /v1 itself is logged", () => {
  const a = newRequestId();
  assert.match(a, /^req_fr_[A-Za-z0-9_-]{16}$/);
  assert.notEqual(a, newRequestId());
  assert.equal(loggedPath("/v1"), true);
  assert.equal(loggedPath("/v1x"), false);
  const out: string[] = [];
  const saved = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = (...x: unknown[]) => void out.push(x.join(" "));
  try {
    const { seen } = withAccessLog(() => null);
    accessLine("GET", "/v1/organization/balance", 404, performance.now(), seen, a);
  } finally {
    [console.log, console.warn, console.error] = saved;
  }
  assert.equal(out.length, 1);
  assert.ok(out[0]!.includes(a), out[0]);
});

test("serve.mts puts the id on every /v1 answer before Next writes a header, and on its line", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "../serve.mts"), "utf8");
  const set = src.indexOf('res.setHeader("request-id", requestId)');
  const handled = src.indexOf("handle(req, res)), requestId)");
  assert.ok(set > 0 && handled > set, "the header is set before the request is handed to Next");
  assert.match(src, /accessLine\([^)]*requestId\)/);
});

test("a refusal's body carries the answer's request id, in Anthropic's shape only", async () => {
  const { errorBody } = await import("../server/error-shape.ts");
  const { result } = withAccessLog(() => [errorBody("no", 404, {}, "anthropic"), errorBody("no", 404, {}, "legacy")], "req_fr_abc");
  assert.equal(result[0]!.request_id, "req_fr_abc");
  assert.deepEqual(result[1], { error: "no" });
  assert.ok(!("request_id" in errorBody("no", 404, {}, "anthropic")), "outside a request: none made up");
});

test("an empty 405 or 500 under /v1 leaves as a JSON error; bodies, successes, HEAD, git and pages are untouched", async (t) => {
  const { fillEmptyErrors } = await import("../server/empty-errors.ts");
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    const id = "req_fr_t";
    res.setHeader("request-id", id);
    withAccessLog(() => {
      fillEmptyErrors(req, req.url!, res);
      const [, status, body] = /[/](\d{3})([a-z]*)$/.exec(req.url!)!;
      res.statusCode = Number(status);
      if (body === "text") res.setHeader("content-type", "text/plain");
      if (body === "stream") res.write("part");
      if (body === "flushed") res.flushHeaders();
      // As the compression in Next does before it calls end.
      if (body === "implicit") (res as unknown as { _implicitHeader(): void })._implicitHeader();
      if (body === "untyped") return void res.end("mine");
      res.end(body === "text" ? "mine" : undefined);
    }, id);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const wrong = await fetch(`${at}/v1/projects/405`, { method: "PUT" });
  assert.equal(wrong.status, 405);
  assert.match(wrong.headers.get("content-type")!, /^application\/json/);
  const said = (await wrong.json()) as { type: string; request_id: string; error: { type: string; message: string } };
  assert.equal(said.type, "error");
  assert.equal(said.request_id, "req_fr_t");
  assert.match(said.error.message, /^PUT is not a method of \/v1\/projects\/405/);
  for (const how of ["flushed", "implicit"]) assert.equal(((await (await fetch(`${at}/v1/x/405${how}`)).json()) as { error: { type: string } }).error.type, "invalid_request_error", how);
  assert.equal(await (await fetch(`${at}/v1/x/404untyped`)).text(), "mine", "a body with no type is left as it is");
  assert.equal(((await (await fetch(`${at}/v1/x/500`)).json()) as { error: { type: string } }).error.type, "api_error");
  assert.equal(await (await fetch(`${at}/v1/x/404text`)).text(), "mine");
  for (const [sent, got] of [[502, 503], [504, 503], [500, 500]]) {
    const edge = await fetch(`${at}/v1/x/${sent}text`, { headers: { "cf-ray": "8f-SYD" } });
    assert.equal(edge.status, got, "Cloudflare replaces the body of a 502 or 504");
    assert.equal(await edge.text(), "mine");
    assert.equal((await fetch(`${at}/v1/x/${sent}text`)).status, sent, "straight to us it is what it was");
  }
  assert.equal(await (await fetch(`${at}/v1/x/500stream`)).text(), "part");
  for (const p of ["/v1/x/204", "/v1/git/acme/401", "/dashboard/404"]) assert.equal(await (await fetch(at + p)).text(), "", p);
  assert.equal((await fetch(`${at}/v1/x/405`, { method: "HEAD" })).headers.get("content-type"), null);
});

test("everything serve.mts imports from server/ loads in plain Node, as the web image starts it", async () => {
  const { spawnSync } = await import("node:child_process");
  const root = path.join(import.meta.dirname, "..");
  const files = [...fs.readFileSync(path.join(root, "serve.mts"), "utf8").matchAll(/from "(\.\/server\/[^"]+)"/g)].map((m) => m[1]!);
  assert.ok(files.includes("./server/empty-errors.ts"));
  // No tests/register.mjs here: it resolves `@/…`, which the server cannot.
  const code = files.map((f) => `await import(${JSON.stringify(new URL(f, `file://${root}/`).href)});`).join("\n");
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", `${code}\nprocess.exit(0);`], { cwd: root, encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "", NODE_TEST_CONTEXT: "" } });
  assert.equal(r.status, 0, r.stderr);
});

test("the proxy treats /v1 itself as the API: the gate reads its Foldrun-Version, as on any /v1/ path", async () => {
  // A version the gate does not know is refused there, in JSON; a page path is not gated at all.
  const bad = { headers: { "foldrun-version": "not-a-date", authorization: "Bearer fr_api_x" } };
  const bare = await proxy(new NextRequest("http://x/v1", bad));
  assert.equal(bare.status, 400, "bare /v1 goes through the gate");
  assert.match(bare.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal((await proxy(new NextRequest("http://x/v1/organization/balance", bad))).status, 400, "as /v1/… does");
  assert.notEqual((await proxy(new NextRequest("http://x/v1x", bad))).status, 400, "/v1x is not the API");
});

test("an answer filled in keeps the shape its caller reads: a page of the dashboard and an older version get `error` as a string", async () => {
  const { fillEmptyErrors, readsStringErrors, OBJECT_ERRORS_SINCE } = await import("../server/empty-errors.ts");
  const { ERROR_SHAPE_VERSION } = await import("../server/api-version.ts");
  assert.equal(OBJECT_ERRORS_SINCE, ERROR_SHAPE_VERSION);
  assert.equal(readsStringErrors({ authorization: "Bearer x", origin: "https://app.example" }), false);
  assert.equal(readsStringErrors({ "x-api-key": "x", "foldrun-version": "2026-10-01" }), true);
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    res.setHeader("request-id", "req_fr_header");
    fillEmptyErrors(req, req.url!, res);
    res.statusCode = 500;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/x`;
  try {
    const page = await (await fetch(at, { headers: { cookie: "s=1" } })).json() as { error: unknown };
    assert.equal(typeof page.error, "string", "an object here breaks the page that renders it");
    const key = await (await fetch(at, { headers: { authorization: "Bearer x" } })).json() as { error: { type: string }; request_id: string };
    assert.equal(key.error.type, "api_error");
    assert.equal(key.request_id, "req_fr_header", "outside the request's scope the id is the header's");
  } finally {
    server.close();
  }
});
