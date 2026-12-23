// The conventions every API route shares: rate limits (headers and 429),
// Idempotency-Key (replay and mismatch), dated versions (echo, 400, pin) and
// the OpenAPI document (every route in it, nothing invented).
//
//   node --import ./tests/register.mjs --test tests/api-standards.test.ts

import { V1_BATCH_ROUTES } from "../server/v1-path.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-apistd-"));
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_API_RATE_LIMIT;

const { createApiKey } = await import("../server/auth.ts");
const { apiGate, resetApiGateCaches, TIERS, ACCOUNT_MULTIPLE, limitsFor } = await import("../server/api-limits.ts");
const { idempotent, resetIdempotencyMemory } = await import("../server/idempotency.ts");
const V = await import("../server/api-version.ts");
const { updateAdminState } = await import("@/platform/admin");
const { openapiDocument } = await import("../server/openapi.ts");
const { ROUTES } = await import("../server/openapi-routes.ts");
const gen = await import("../scripts/gen-openapi.mjs");
const { billingPresent, isBillingRoute } = await import("./billing-files.ts");

const BASE = "http://localhost:3900";
const req = (method: string, p: string, key?: string, headers: Record<string, string> = {}, body?: string) =>
  new NextRequest(`${BASE}${p}`, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    ...(body !== undefined ? { body } : {}),
  });

// ------------------------------------------------------------ rate limits

test("every authenticated answer carries X-RateLimit-*; the write bucket refuses with 429 and Retry-After", async () => {
  resetApiGateCaches();
  const { key } = await createApiKey("ratey", "ci", undefined, undefined, "editor");
  const limit = TIERS.none.write;
  let last;
  for (let i = 0; i < limit; i++) {
    last = await apiGate(req("POST", "/v1/projects/w/flows/f/run", key));
    assert.equal(last.refuse, undefined, `request ${i + 1} of ${limit} is allowed`);
  }
  assert.equal(last!.headers["x-ratelimit-limit"], String(limit));
  assert.equal(last!.headers["x-ratelimit-remaining"], "0");
  assert.ok(Number(last!.headers["x-ratelimit-reset"]) > Date.now() / 1000);

  const over = await apiGate(req("POST", "/v1/projects/w/flows/f/run", key));
  assert.ok(over.refuse);
  assert.equal(over.refuse!.status, 429);
  // A key on the current version: Anthropic's error body (API 2026-11-22).
  const { error: body } = (await over.refuse!.json()) as { error: { type: string; message: string; retry_after: number } };
  assert.equal(body.type, "rate_limit_error");
  assert.match(body.message, /rate limit/);
  assert.ok(body.retry_after > 0 && body.retry_after <= 60);
  assert.equal(over.headers["retry-after"], String(body.retry_after));

  // Reads are their own bucket: a spent write budget does not stop a GET.
  const read = await apiGate(req("GET", "/v1/projects/w/runs", key));
  assert.equal(read.refuse, undefined);
  assert.equal(read.headers["x-ratelimit-limit"], String(TIERS.none.read));
});

test("the account bucket holds across keys: many keys are not many allowances", async () => {
  resetApiGateCaches();
  const keys = await Promise.all(Array.from({ length: ACCOUNT_MULTIPLE + 1 }, (_, i) => createApiKey("crowd", `k${i}`, undefined, undefined, "editor")));
  const perKey = TIERS.none.write;
  let refused = 0;
  for (const { key } of keys) {
    for (let i = 0; i < perKey; i++) if ((await apiGate(req("POST", "/v1/keys", key))).refuse) refused++;
  }
  assert.equal(refused, perKey, "the last key finds the account's bucket empty");
});

test("no credential, no counting — the route answers 401 itself", async () => {
  const g = await apiGate(req("POST", "/v1/projects/w/deploy"));
  assert.equal(g.refuse, undefined);
  assert.equal(g.headers["x-ratelimit-limit"], undefined);
  assert.equal(g.headers["foldrun-version"], V.CURRENT_API_VERSION);
});

test("FOLDRUN_API_RATE_LIMIT=off stops counting", async () => {
  resetApiGateCaches();
  process.env.FOLDRUN_API_RATE_LIMIT = "off";
  try {
    const { key } = await createApiKey("unmetered", "ci", undefined, undefined, "editor");
    for (let i = 0; i < TIERS.none.write + 5; i++) assert.equal((await apiGate(req("POST", "/v1/keys", key))).refuse, undefined);
  } finally {
    delete process.env.FOLDRUN_API_RATE_LIMIT;
  }
});

test("limits scale with the plan, and the account's is a multiple of the key's", () => {
  assert.ok(TIERS.max.read > TIERS.pro.read && TIERS.pro.read > TIERS.starter.read && TIERS.starter.read >= TIERS.none.read);
  for (const t of Object.values(TIERS)) assert.ok(t.write < t.read, "writes are the scarcer bucket");
  const l = limitsFor("pro");
  assert.equal(l.perAccount.write, TIERS.pro.write * ACCOUNT_MULTIPLE);
  assert.equal(l.windowSeconds, 60);
});

// ------------------------------------------------------------ idempotency

test("Idempotency-Key: the same key and body replays the first answer; a different body is a 422", async () => {
  resetIdempotencyMemory();
  const { key } = await createApiKey("idem", "ci", undefined, undefined, "editor");
  let runs = 0;
  const handler = async () => NextResponse.json({ runId: `run-${++runs}` }, { status: 201 });
  const send = (body: string, k = "abc-1") => idempotent(req("POST", "/v1/projects/w/flows/f/run", key, { "idempotency-key": k, "content-type": "application/json" }, body), handler);

  const first = await send('{"task":"x"}');
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { runId: "run-1" });
  assert.equal(first.headers.get("idempotent-replayed"), null);

  const again = await send('{"task":"x"}');
  assert.equal(again.status, 201, "the original status");
  assert.deepEqual(await again.json(), { runId: "run-1" }, "the original body — no second run");
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(runs, 1);

  const other = await send('{"task":"y"}');
  assert.equal(other.status, 422);
  assert.match(((await other.json()) as { error: string }).error, /different request body/);
  assert.equal(runs, 1);

  // A new key is a new request.
  assert.deepEqual(await (await send('{"task":"x"}', "abc-2")).json(), { runId: "run-2" });
});

test("Idempotency-Key: absent runs every time; a 5xx is not remembered; keys are per account", async () => {
  resetIdempotencyMemory();
  const a = await createApiKey("idem-a", "ci", undefined, undefined, "editor");
  const b = await createApiKey("idem-b", "ci", undefined, undefined, "editor");
  let n = 0;
  const ok = async () => NextResponse.json({ n: ++n });
  await idempotent(req("POST", "/v1/keys", a.key, {}, "{}"), ok);
  await idempotent(req("POST", "/v1/keys", a.key, {}, "{}"), ok);
  assert.equal(n, 2, "no key, no dedupe");

  let fails = 0;
  const boom = async () => {
    fails++;
    return NextResponse.json({ error: "x" }, { status: 503 });
  };
  await idempotent(req("POST", "/v1/keys", a.key, { "idempotency-key": "k" }, "{}"), boom);
  await idempotent(req("POST", "/v1/keys", a.key, { "idempotency-key": "k" }, "{}"), boom);
  assert.equal(fails, 2, "a server failure leaves the key free for a real retry");

  n = 0;
  await idempotent(req("POST", "/v1/keys", a.key, { "idempotency-key": "shared" }, "{}"), ok);
  await idempotent(req("POST", "/v1/keys", b.key, { "idempotency-key": "shared" }, "{}"), ok);
  assert.equal(n, 2, "another account's key of the same name is its own");

  const long = await idempotent(req("POST", "/v1/keys", a.key, { "idempotency-key": "x".repeat(300) }, "{}"), ok);
  assert.equal(long.status, 400);
});

test("every side-effect POST the brief names answers through idempotent()", () => {
  const must = [
    "POST /v1/projects/{project}/agents/{agent}/run",
    "POST /v1/projects/{project}/evals/{evalName}/run",
    "POST /v1/projects/{project}/flows/{flow}/run",
    "POST /v1/projects/{project}/runs/{runId}/rerun",
    "POST /v1/projects/{project}/deploy",
    "POST /v1/projects/{project}/assets",
    "POST /v1/projects/{project}/flows",
    "PUT /v1/secrets",
    "POST /v1/keys",
    "POST /v1/projects/{project}/runs/{runId}/approve",
    "POST /v1/projects/{project}/runs/{runId}/answer",
    "POST /v1/projects/{project}/runs/{runId}/message",
    "POST /v1/billing/checkout",
    "POST /v1/billing/card",
    "POST /v1/billing/portal",
    "POST /v1/projects/{project}/flows/draft",
    "POST /v1/projects/{project}/hooks/{flow}/rotate",
    "POST /v1/projects/{project}/notify/test",
    "POST /v1/projects/{project}/runs/{runId}/stop",
    "POST /v1/organization/gallery",
    "POST /v1/oauth/start",
    "POST /v1/oauth/reconnect",
    "POST /v1/oauth/clients",
  ];
  const have = new Set(ROUTES.flatMap((r) => (r.idempotent ?? []).map((m) => `${m} ${r.path}`)));
  assert.deepEqual(must.filter((m) => !have.has(m)), []);
});

// --------------------------------------------------------------- versions

test("Foldrun-Version: echoed, unknown is a 400, malformed is a 400", async () => {
  resetApiGateCaches();
  const { key } = await createApiKey("versioned", "ci", undefined, undefined, "editor");
  const ok = await apiGate(req("GET", "/v1/projects", key, { "foldrun-version": V.CURRENT_API_VERSION }));
  assert.equal(ok.refuse, undefined);
  assert.equal(ok.headers["foldrun-version"], V.CURRENT_API_VERSION);
  assert.equal(ok.requestHeaders[V.RESOLVED_VERSION_HEADER], V.CURRENT_API_VERSION);

  const unknown = await apiGate(req("GET", "/v1/projects", key, { "foldrun-version": "2001-01-01" }));
  assert.equal(unknown.refuse?.status, 400);
  const { error: refused } = (await unknown.refuse!.json()) as { error: { message: string; code: string; known: string[] } };
  assert.match(refused.message, /unknown API version 2001-01-01/);
  // What the CLI reads to say "update me" or "this server is older", not the English.
  assert.equal(refused.code, "unknown_api_version");
  assert.deepEqual(refused.known, V.releasedVersions());

  const bad = await apiGate(req("GET", "/v1/projects", key, { "foldrun-version": "latest" }));
  assert.equal(bad.refuse?.status, 400);
  assert.equal(((await bad.refuse!.json()) as { error: { code: string } }).error.code, "bad_api_version");
  // Open routes too: the header is checked before anything else.
  assert.equal((await apiGate(req("GET", "/v1/healthz", undefined, { "foldrun-version": "nope" }))).refuse?.status, 400);
});

test("the account's pin answers requests that send no header", async () => {
  const known = [V.CURRENT_API_VERSION, "2026-01-15"];
  assert.deepEqual(V.resolveVersion(null, "2026-01-15", known), { version: "2026-01-15" });
  assert.deepEqual(V.resolveVersion(V.CURRENT_API_VERSION, "2026-01-15", known), { version: V.CURRENT_API_VERSION }, "the header beats the pin");
  assert.deepEqual(V.resolveVersion(null, "2020-02-02", known), { version: V.CURRENT_API_VERSION }, "a retired pin falls forward");
  assert.deepEqual(V.resolveVersion(null, null, known), { version: V.CURRENT_API_VERSION });

  // End to end through the stored pin.
  resetApiGateCaches();
  const { key } = await createApiKey("pinned", "ci", undefined, undefined, "editor");
  await updateAdminState("pinned", { apiVersion: V.CURRENT_API_VERSION }, "test", "api-version");
  const g = await apiGate(req("GET", "/v1/projects", key));
  assert.equal(g.headers["foldrun-version"], V.CURRENT_API_VERSION);
});

test("the pin is for keys: the dashboard always gets the current version", async () => {
  // A pin is code the account wrote against an older API. The dashboard ships
  // with the server, so feeding it a body it predates would break it.
  const change: import("../server/api-version.ts").VersionChange = { version: "2099-02-02", summary: "test", routes: [], downgrade: (b) => b };
  V.VERSION_CHANGES.push(change);
  try {
    resetApiGateCaches();
    const tenant = "pinned-dash";
    const { key } = await createApiKey(tenant, "ci", undefined, undefined, "editor");
    const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
    const { value } = await mintSession(await createUser("owner@pinned-dash.test", "a long and unusual passphrase 42!", tenant, { request: "free" }));
    await updateAdminState(tenant, { apiVersion: "2099-02-02" }, "test", "api-version");
    const viaKey = await apiGate(req("GET", "/v1/projects", key));
    assert.equal(viaKey.headers["foldrun-version"], "2099-02-02", "a key gets the account's pin");
    const viaDashboard = await apiGate(new NextRequest("http://localhost:3900/v1/projects", { headers: { cookie: `${SESSION_COOKIE}=${value}` } }));
    assert.equal(viaDashboard.refuse, undefined);
    assert.equal(viaDashboard.headers["foldrun-version"], V.CURRENT_API_VERSION, "a signed-in person gets the current version");
  } finally {
    V.VERSION_CHANGES.splice(V.VERSION_CHANGES.indexOf(change), 1);
  }
});

test("a registered change downgrades the body for callers pinned before it", async () => {
  const change: import("../server/api-version.ts").VersionChange = {
    version: "2099-01-01",
    summary: "runs: `cost` became `usd`",
    routes: [{ method: "GET", path: /^\/v1\/projects\/[^/]+\/runs$/, file: "app/v1/projects/[workspace]/runs/route.ts" }],
    downgrade: (b) => {
      const { usd, ...rest } = b as { usd: number };
      return { ...rest, cost: usd };
    },
  };
  const ctx = { method: "GET", path: "/v1/projects/w/runs", status: 200 };
  assert.deepEqual(V.downgradeBody({ usd: 2 }, "2098-12-31", ctx, [change]), { cost: 2 });
  assert.deepEqual(V.downgradeBody({ usd: 2 }, "2099-01-01", ctx, [change]), { usd: 2 }, "pinned on or after: today's shape");
  assert.deepEqual(V.downgradeBody({ usd: 2 }, "2098-12-31", { ...ctx, path: "/v1/keys" }, [change]), { usd: 2 }, "other routes untouched");

  const r = req("GET", "/v1/projects/w/runs", undefined, { [V.RESOLVED_VERSION_HEADER]: "2098-12-31" });
  assert.deepEqual(await V.versionedJson(r, { usd: 3 }, {}, [change]).json(), { cost: 3 });
});

test("every route a version change names answers through versionedJson", () => {
  for (const c of V.VERSION_CHANGES) {
    for (const r of c.routes) {
      const file = path.join(import.meta.dirname, "..", r.file);
      // A hosted route (laid by foldrun-admin's overlay) is absent from the
      // public build; foldrun-admin's check runs this with it laid.
      if (!fs.existsSync(file) && /^app\/v1\/billing\//.test(r.file)) continue;
      const src = fs.readFileSync(file, "utf8");
      const partnerRenderer = r.file.startsWith("app/v1/billing/partner/") && /\bpartnerJson\(/.test(src);
      assert.ok(partnerRenderer || /versioned(Json|Body)\(/.test(src), `${r.file} is named by the ${c.version} change but never calls a versioned response renderer`);
    }
  }
  for (const v of V.releasedVersions()) assert.match(v, /^\d{4}-\d{2}-\d{2}$/);
});

test("Deprecation and Sunset headers", () => {
  const h = V.deprecationHeaders({ deprecatedAt: "2026-10-01", sunsetAt: "2027-04-01", link: "https://docs.foldrun.io/api-usage" });
  assert.equal(h.deprecation, `@${Date.parse("2026-10-01") / 1000}`);
  assert.equal(h.sunset, "Thu, 01 Apr 2027 00:00:00 GMT");
  assert.match(h.link, /rel="deprecation"/);
  const list = [{ method: "GET", path: /^\/v1\/old$/, route: "GET /v1/old", deprecatedAt: "2026-10-01" }];
  assert.ok(V.deprecationFor("get", "/v1/old", list));
  assert.equal(V.deprecationFor("GET", "/v1/new", list), null);
});

test("the API changelog: every pinnable version newest first, what each broke, what is deprecated", () => {
  const change = { version: "2027-01-15", summary: "runs: finishedAt is endedAt", routes: [], downgrade: (b: unknown) => b };
  const dep = { method: "DELETE", path: /^\/v1\/old$/, route: "DELETE /v1/old", deprecatedAt: "2026-11-01", sunsetAt: "2027-05-01" };
  const log = V.apiChangelog([change], [dep]);
  assert.equal(log.current, V.CURRENT_API_VERSION);
  assert.equal(log.supportMonths, V.VERSION_SUPPORT_MONTHS);
  assert.deepEqual(log.versions[0], { version: "2027-01-15", changes: ["runs: finishedAt is endedAt"] });
  assert.ok(log.versions.some((v) => v.version === V.CURRENT_API_VERSION));
  assert.deepEqual(log.deprecations, [{ route: "DELETE /v1/old", deprecatedAt: "2026-11-01", sunsetAt: "2027-05-01", link: null }]);
  assert.deepEqual(V.apiChangelog().versions.map((v) => v.version), [V.CURRENT_API_VERSION, "2026-12-28", "2026-12-27", "2026-12-26", "2026-12-25", "2026-12-24", "2026-12-23", "2026-12-22", "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18", "2026-12-17", "2026-12-16", "2026-12-14", "2026-12-13", "2026-11-30", "2026-11-29", "2026-11-22", "2026-10-26", V.FIRST_API_VERSION]);
  assert.equal(V.CURRENT_API_VERSION, "2026-12-29");
  const [requests, moves, current, connections, keyRetirement, ...previous] = V.apiChangelog().versions;
  assert.match(requests.changes[0], /Requests use project names/);
  assert.match(moves.changes[0], /Project move offers/);
  assert.match(current.changes[0], /project and organization/);
  assert.match(connections.changes[0], /project: null/);
  assert.match(keyRetirement.changes[0], /modelAccess/);
  assert.match(previous[0].changes[0], /Organization fields/);
  assert.match(previous[1].changes[0], /budget.*ceiling/);
  assert.match(previous[2].changes[0], /loose scripts/);
  assert.equal(previous[3].changes.length, 1);
  assert.match(previous[3].changes[0], /spendable credits/);
  assert.match(previous[4].changes[0], /retired plan balance/);
  const flowChange = previous[5].changes[0];
  assert.match(flowChange, /Parsed flow lines/);
  assert.match(flowChange, /Setting model or effort on a flow line returns 400 on every API pin/);
  assert.match(flowChange, /Both PATCH options forms accept null to clear either legacy setting/);
  assert.match(previous[6].changes[0], /skill attachments/);
  assert.match(previous[7].changes[0], /agentLocal/);
  assert.match(previous[8].changes[0], /credits_empty/);
  assert.match(previous[9].changes[0], /no "step" in the API/);
  assert.match(previous[10].changes[0], /hook events are renamed/);
  assert.match(previous[11].changes[0], /old platform plans are gone/);
  assert.match(previous[12].changes[0], /walletUsd.*may be null/);
  assert.match(previous[13].changes[0], /Anthropic's error body/);
  assert.match(previous[14].changes[0], /ledger\.providerCostUsd/);
  assert.deepEqual(previous[15], { version: "2026-10-01", changes: [] });
  // Older pins get a number where today's body may say null.
  const wallet = V.VERSION_CHANGES.find((c) => c.version === "2026-11-29")!;
  assert.deepEqual(wallet.downgrade({ keys: [{ gateway: { walletUsd: null } }, { gateway: { walletUsd: 5 } }], modelAccess: { walletUsd: null } }, { method: "GET", path: "/v1/keys", status: 200 }), { keys: [{ gateway: { walletUsd: 100_000 } }, { gateway: { walletUsd: 5 } }], modelAccess: { walletUsd: 100_000 } });
});

test("organization response fields follow the requested version", async () => {
  const sessionBody = { user: { accounts: [{ tenant: "acme", role: "owner" }], accountAvatar: null } };
  const headers = { "foldrun-version": "2026-12-23" };
  const current = new Request("https://app.example/v1/auth/session");
  const prior = new Request(current.url, { headers });
  assert.deepEqual(await V.versionedJson(current, sessionBody).json(), {
    user: { organizations: [{ organization: "acme", role: "owner" }], organizationAvatar: null },
  });
  assert.deepEqual(await V.versionedJson(prior, sessionBody).json(), sessionBody);
  const pause = { account: null, paused: { scope: "account" } };
  const organization = new Request("https://app.example/v1/organization/pause");
  assert.deepEqual(await V.versionedJson(organization, pause).json(), {
    organization: null, paused: { scope: "organization" },
  });
  assert.deepEqual(await V.versionedJson(new Request(organization.url, { headers }), pause).json(), pause);
  const projectPause = { account: null, paused: { scope: "workspace" } };
  for (const method of ["GET", "POST", "DELETE"]) {
    const url = "https://app.example/v1/projects/desk/pause";
    assert.deepEqual(await V.versionedJson(new Request(url, { method }), projectPause).json(), {
      organization: null, paused: { scope: "project" },
    });
    assert.deepEqual(await V.versionedJson(new Request(url, { method, headers }), projectPause).json(), projectPause);
  }
});

// ---------------------------------------------------------------- openapi

test("the spec lists every route and method that exists, and nothing else", () => {
  const live = gen.walkRoutes() as { path: string; methods: string[] }[];
  const want = live.map((r) => `${gen.openapiPath(r.path)} ${r.methods.join(",")}`).sort();
  const have = ROUTES.map((r) => `${r.path} ${r.methods.join(",")}`).sort();
  const missing = want.filter((x) => !have.includes(x));
  // The list is generated where billing is present; without billing its
  // routes are absent, not phantom (and openapiDocument leaves them out).
  const phantom = have.filter((x) => !want.includes(x) && (billingPresent || !isBillingRoute(x)));
  assert.deepEqual(
    { missing, phantom },
    { missing: [], phantom: [] },
    "server/openapi-routes.ts is stale — run `node scripts/gen-openapi.mjs`",
  );
});

// The spec offers billing's routes when the PLATFORM has billing wired in
// (openapi.ts asks billing()); the route files are this repo's. A real build
// has both or neither. A checkout with one of them laid over and not the
// other (this web as committed beside a platform with foldrun-admin laid
// over it, as a pre-push worktree is) is not a build, and this check says so
// instead of failing on it.
const { billing, freeBilling } = await import("@/platform/billing");
const mixedEdition = billingPresent !== (billing() !== freeBilling) ? "web and platform are different editions here (one has foldrun-admin laid over it)" : false;

test("the spec offers exactly the operations this build serves — no billing route without billing", { skip: mixedEdition }, () => {
  const doc = openapiDocument("https://example.test", "https://gateway.example.test") as { paths: Record<string, Record<string, unknown>> };
  const offered = Object.entries(doc.paths).flatMap(([p, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`)).sort();
  const served = [...gen.walkRoutes(), ...V1_BATCH_ROUTES]
    .flatMap((r) => r.methods.filter((m) => m !== "HEAD").map((m) => `${m} ${gen.openapiPath(r.path)}`))
    .sort();
  assert.deepEqual(offered, served, "the document and the route files disagree");
  const billingOps = offered.filter((o) => isBillingRoute(o));
  if (billingPresent) assert.ok(billingOps.length > 10, "with billing, its routes are offered");
  else assert.deepEqual(billingOps, [], "without billing, no /v1/billing or /v1/admin operation is offered");
});

test("openapi.json is OpenAPI 3.1 with bearer auth, the common headers, and an operation per method", () => {
  const doc = openapiDocument("https://example.test") as {
    openapi: string;
    info: { version: string };
    security: unknown[];
    paths: Record<string, Record<string, { operationId: string; parameters: { $ref?: string }[]; security?: unknown[]; responses: Record<string, unknown> }>>;
    components: { securitySchemes: Record<string, { scheme: string }>; headers: Record<string, unknown> };
  };
  assert.equal(doc.openapi, "3.1.0");
  assert.equal(doc.info.version, V.CURRENT_API_VERSION);
  assert.equal(doc.components.securitySchemes.bearer.scheme, "bearer");
  for (const h of ["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Foldrun-Version"]) assert.ok(doc.components.headers[h], h);
  assert.equal(doc.paths["/v1/projects/{project}/runs"]?.get?.operationId, "getV1ProjectsWorkspaceRuns");
  const ids = new Set<string>();
  for (const r of ROUTES.filter((x) => billingPresent || !isBillingRoute(x.path))) {
    for (const m of r.methods.filter((x) => x !== "HEAD")) {
      const op = doc.paths[r.path]?.[m.toLowerCase()];
      assert.ok(op, `${m} ${r.path} has an operation`);
      assert.ok(!ids.has(op.operationId), `operationId ${op.operationId} is unique`);
      ids.add(op.operationId);
      assert.ok(op.responses["429"], "every operation documents 429");
      const idem = op.parameters.some((p) => p.$ref?.endsWith("IdempotencyKey"));
      assert.equal(idem, (r.idempotent ?? []).includes(m), `${m} ${r.path}: Idempotency-Key documented exactly where honoured`);
    }
  }
  assert.deepEqual(doc.paths["/v1/healthz"].get.security, [], "open routes need no key");
  assert.ok(doc.paths["/v1/projects/{project}/deploy"].post, "deploy is there");
});

// FOL-75: /v1/metrics takes the scraper's token, never a key or a session,
// and hides behind a 404 — the document said bearer auth and 401/403.
test("openapi: /v1/metrics says its own credential and its 404, not the bearer key's 401/403", () => {
  const doc = openapiDocument("https://example.test") as {
    paths: Record<string, Record<string, { security?: unknown[]; responses: Record<string, unknown>; deprecated?: boolean }>>;
    components: { securitySchemes: Record<string, { scheme: string; description?: string }> };
  };
  const m = doc.paths["/v1/metrics"].get;
  assert.deepEqual(m.security, [{ metricsToken: [] }]);
  assert.match(doc.components.securitySchemes.metricsToken.description ?? "", /FOLDRUN_METRICS_TOKEN/);
  assert.ok(m.responses["404"]);
  assert.equal(m.responses["401"], undefined);
  assert.equal(m.responses["403"], undefined);
  // The old step POST and DELETE are gone (sunset 5 Nov 2026), not just marked.
  const flow = doc.paths["/v1/projects/{project}/flows/{flow}"];
  assert.equal(flow.post, undefined);
  assert.equal(flow.delete, undefined);
  assert.equal(flow.patch.deprecated, undefined, "PATCH { edit } is the one mechanism");
  assert.equal(doc.paths["/v1/projects/{project}/flows/draft"].post.deprecated, undefined, "drafting a flow is not deprecated");
});

test("a standalone credit error downgrade retains the old wallet catalog entry", async () => {
  const { errorBody } = await import("../server/error-shape.ts");
  const body = { type: "error", error: { type: "credits_empty", message: "No credits", balances: { credits: 0, subscription_credit: null } } };
  const ctx = { method: "POST", path: "/v1/extract", status: 402 };
  const expected = errorBody("No credits", 402, { code: "wallet_only_unfunded" }, "anthropic");
  for (const pin of ["2026-11-22", "2026-12-14"]) assert.deepEqual(V.downgradeBody(body, pin, ctx), expected);
  for (const pin of [V.CREDIT_ERROR_VERSION, V.CURRENT_API_VERSION]) assert.deepEqual(V.downgradeBody(body, pin, ctx), body);
});

test("OpenAPI lists the credit refusal at extraction submission and polling", () => {
  const doc = openapiDocument("https://example.test") as { paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };
  for (const [method, route] of [["post", "/v1/extract"], ["get", "/v1/extract/{id}"], ["post", "/v1/projects/{project}/storage/extract"]]) {
    assert.ok(doc.paths[route][method].responses["402"], route);
  }
});

test("headerless API keys pull and deploy under the last contract without attachments", async () => {
  const { key } = await createApiKey("no-attachment-pin", "ci", "ci@acme.test", undefined, "admin", null);
  assert.equal((await apiGate(req("GET", "/v1/projects/desk/source", key))).headers["foldrun-version"], "2026-12-17");
  await updateAdminState("no-attachment-pin", { apiVersion: V.CURRENT_API_VERSION }, "test", "api-version");
  resetApiGateCaches();
  for (const [method, route] of [["GET", "/v1/projects/desk/source"], ["GET", "/v1/organization/skills"], ["GET", "/v1/organization/gallery"], ["POST", "/v1/projects/desk/deploy"]]) {
    assert.equal((await apiGate(req(method, route, key))).headers["foldrun-version"], "2026-12-17");
    assert.equal((await apiGate(req(method, route, key, { "foldrun-version": "2026-12-18" }))).headers["foldrun-version"], "2026-12-18");
  }
  await updateAdminState("no-attachment-pin", { apiVersion: V.FIRST_API_VERSION }, "test", "api-version");
  resetApiGateCaches();
  assert.equal((await apiGate(req("GET", "/v1/projects/desk/source", key))).headers["foldrun-version"], V.FIRST_API_VERSION);
});

test("flow settings downgrade restores written options on every parsed-flow response", async () => {
  const { parseFlow } = await import("@/lib/store");
  const { toPublic } = await import("../server/public-names.ts");
  const flow = parseFlow("f.md", "1. [[a]]\n   model: [haiku, opus]\n   effort: high\n   retry: {times: 1, model: opus}\n");
  const routes = ["projects", "workspaces"].flatMap((prefix) => [
    ["GET", `/v1/${prefix}/w`],
    ["GET", `/v1/${prefix}/w/flows`],
    ["PATCH", `/v1/${prefix}/w/flows/f`],
    ["POST", `/v1/${prefix}/w/flows/draft`],
  ]);
  for (const [method, path] of routes) {
    const body = toPublic(method, path, method === "GET" ? { flows: [flow] } : { flow });
    const read = (version: string) => {
      const json = JSON.parse(JSON.stringify(V.downgradeBody(body, version, { method, path, status: 200 })));
      const f = json.flow ?? json.flows[0];
      return (version < V.NO_STEP_VERSION ? f.steps : f.agents)[0];
    };
    const now = read(V.CURRENT_API_VERSION);
    assert.equal(now.model, undefined);
    assert.deepEqual(now.retryModels, ["opus"]);
    for (const pin of ["2026-12-18", "2026-12-13"]) {
      const old = read(pin);
      assert.deepEqual([old.model, old.models, old.effort], ["haiku", ["haiku", "opus"], "high"]);
      assert.equal(old.retryModels, undefined);
    }
  }
});

test("older API pins keep the last valid flow-line model and the legacy parse problem", async () => {
  const { parseFlow } = await import("@/lib/store");
  const { toPublic } = await import("../server/public-names.ts");
  const flow = parseFlow("f.md", [
    "1. [[a]]", "   model: opus", "   model: [haiku,]",
    "2. [[b]]", "   model: [opus, sonnet]", "   model: [haiku",
    "3. [[c]]", "   model: []",
  ].join("\n"));
  const method = "GET";
  const path = "/v1/workspaces/w/flows";
  const body = toPublic(method, path, { flows: [flow] });
  const read = (version: string) => JSON.parse(JSON.stringify(V.downgradeBody(body, version, { method, path, status: 200 }))).flows[0].agents;
  const problem = (value: string) => `model: ${value} — one model, or a list of them, one per attempt: [haiku, sonnet, opus]`;
  const old = read("2026-12-18");
  assert.deepEqual(old.map((s: { model?: string; models?: string[]; problems?: string[] }) => [s.model, s.models, s.problems]), [
    ["opus", undefined, [problem("[haiku,]")]],
    ["opus", ["opus", "sonnet"], [problem("[haiku")]],
    [undefined, undefined, [problem("[]")]],
  ]);
  for (const step of read(V.CURRENT_API_VERSION)) {
    assert.equal(step.model, undefined);
    assert.equal(step.models, undefined);
    assert.equal(step.problems, undefined);
  }
});

test("legacy flow PATCH options refuse removed model and effort in both forms", async () => {
  const { PATCH } = await import("../app/v1/projects/[workspace]/flows/[flow]/route.ts");
  const tenant = "legacy-flow-edit";
  const { key } = await createApiKey(tenant, "ci", "ci@acme.test", undefined, "editor");
  const dir = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces/desk/flows");
  const file = path.join(dir, "publish.md");
  const before = "1. [[writer]]\n   retry: 2\n";
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, before);
  const ctx = { params: Promise.resolve({ workspace: "desk", flow: "publish" }) };
  for (const version of ["2026-12-18", V.CURRENT_API_VERSION]) {
    for (const setting of ["model", "effort"]) {
      const options = { [setting]: setting === "model" ? "opus" : "high" };
      for (const body of [{ edit: { op: "options", at: 0, set: options } }, { at: 0, options }]) {
        const response = await PATCH(req("PATCH", "/v1/workspaces/desk/flows/publish", key, { "foldrun-version": version }, JSON.stringify(body)), ctx);
        const json = await response.json();
        assert.equal(response.status, 400, JSON.stringify(json));
        const advice = setting === "model" ? "a bigger model" : "a different effort";
        assert.equal(typeof json.error === "string" ? json.error : json.error.message, `${setting}: on a flow line was removed (16 Dec 2026): set it on the agent, or in the flow's top; ${advice} on a retry is retry: {times, ${setting}}`);
        assert.equal(fs.readFileSync(file, "utf8"), before);
      }
    }
  }
});

test("flow PATCH keeps retry count normalization on older pins and validates it on the new pin", async () => {
  const { PATCH } = await import("../app/v1/projects/[workspace]/flows/[flow]/route.ts");
  const tenant = "flow-retry-pins";
  const { key } = await createApiKey(tenant, "ci", "ci@acme.test", undefined, "editor");
  const dir = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces/desk/flows");
  const file = path.join(dir, "publish.md");
  const before = "1. [[writer]]\n   retry: 2\n";
  fs.mkdirSync(dir, { recursive: true });
  const ctx = { params: Promise.resolve({ workspace: "desk", flow: "publish" }) };
  const patch = (headers: Record<string, string>, retry: number | string | null) =>
    PATCH(req("PATCH", "/v1/workspaces/desk/flows/publish", key, headers, JSON.stringify({ at: 0, options: { retry } })), ctx);

  for (const headers of [
    { "foldrun-version": "2026-12-18" },
    { [V.RESOLVED_VERSION_HEADER]: "2026-12-13" },
  ] as Record<string, string>[]) {
    for (const [retry, written] of [[10, 5], [" -2 ", 0], [2.5, 2.5]] as const) {
      fs.writeFileSync(file, before);
      const response = await patch(headers, retry);
      const json = await response.json();
      assert.equal(response.status, 200, JSON.stringify(json));
      assert.match(json.text, new RegExp(`   retry: ${String(written).replace(".", "\\.")}\\n`));
      assert.equal(fs.readFileSync(file, "utf8"), json.text);
    }
  }

  fs.writeFileSync(file, before);
  const headers = { "foldrun-version": V.CURRENT_API_VERSION };
  for (const retry of [10, 2.5]) {
    const response = await patch(headers, retry);
    assert.equal(response.status, 400, await response.text());
    assert.equal(fs.readFileSync(file, "utf8"), before);
  }
  const response = await patch(headers, "{times: 2, model: opus}");
  const json = await response.json();
  assert.equal(response.status, 200, JSON.stringify(json));
  assert.match(json.text, /retry: \{times: 2, model: opus\}/);
});

test("flow PATCH clears legacy model and effort in both options forms and batched edits", async () => {
  const { PATCH } = await import("../app/v1/projects/[workspace]/flows/[flow]/route.ts");
  const tenant = "legacy-flow-clear";
  const { key } = await createApiKey(tenant, "ci", "ci@acme.test", undefined, "editor");
  const dir = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces/desk/flows");
  const file = path.join(dir, "publish.md");
  const before = "1. [[writer]]\n   model: opus\n   effort: high\n   retry: 2\n2. [[writer]]\n   model: haiku\n";
  const after = "1. [[writer]]\n   retry: 2\n2. [[writer]]\n   model: haiku\n";
  fs.mkdirSync(dir, { recursive: true });
  const ctx = { params: Promise.resolve({ workspace: "desk", flow: "publish" }) };
  const options = { model: null, effort: null };
  const edit = { op: "options", at: 0, set: options };
  for (const version of ["2026-12-18", V.CURRENT_API_VERSION]) {
    for (const body of [{ at: 0, options }, { edit }, { edits: [edit] }]) {
      fs.writeFileSync(file, before);
      const response = await PATCH(req("PATCH", "/v1/workspaces/desk/flows/publish", key, { "foldrun-version": version }, JSON.stringify(body)), ctx);
      const json = await response.json();
      assert.equal(response.status, 200, JSON.stringify(json));
      assert.equal(json.text, after);
      assert.equal(fs.readFileSync(file, "utf8"), after);
    }
  }
});

test("flow draft documents agent retries and puts subflow retries inside the called flow on every pin", async () => {
  const { POST } = await import("../app/v1/projects/[workspace]/flows/draft/route.ts");
  const { setDraftCompleter } = await import("../server/flow-draft.ts");
  const { parseFlow } = await import("@/lib/store");
  const tenant = "flow-draft-contract";
  const { key } = await createApiKey(tenant, "ci", "ci@acme.test", undefined, "editor");
  const workspace = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces/desk");
  const agents = path.join(workspace, "agents/writer");
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(workspace, "AGENTS.md"), "---\nname: desk\n---\n");
  fs.writeFileSync(path.join(agents, "agent.md"), "---\nname: writer\ndescription: Writes drafts.\n---\nWrite.\n");
  const content = "---\nname: publish\nmodel: sonnet\neffort: low\n---\n1. [[writer]] — Draft.\n   retry: {times: 2, model: opus, effort: high}";
  setDraftCompleter(async ({ prompt }) => {
    assert.match(prompt, /retry: \{times: 2, model: opus, effort: high\}/);
    assert.match(prompt, /Put model: and effort: in the agent file or in the flow's top frontmatter/);
    assert.match(prompt, /Never put standalone model: or effort: under numbered lines/);
    assert.match(prompt, /A \[\[flow:other\]\] call ignores retry:\. Put retry rules\s+on the relevant agent lines inside the called flow\./);
    return { text: `<file path="flows/publish.md">\n${content}\n</file>`, costUsd: 0, supply: "mock" };
  });
  try {
    const ctx = { params: Promise.resolve({ workspace: "desk" }) };
    for (const version of ["2026-12-18", V.CURRENT_API_VERSION]) {
      const response = await POST(req("POST", "/v1/workspaces/desk/flows/draft", key, { "foldrun-version": version }, JSON.stringify({ description: "Draft and retry on a larger model" })), ctx);
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.deepEqual(body.issues, []);
      assert.equal(body.ok, true);
      assert.equal(body.flow, undefined);
      assert.equal(body.files[0].path, "flows/publish.md");
      assert.equal(body.files[0].before, null);
      const flow = parseFlow("publish.md", body.files[0].content);
      assert.deepEqual([flow.model, flow.effort], ["sonnet", "low"]);
      assert.deepEqual([flow.steps[0].retry, flow.steps[0].retryModels, flow.steps[0].retryEffort], [2, ["opus"], "high"]);
      assert.equal(fs.existsSync(path.join(workspace, "flows/publish.md")), false);
    }
  } finally {
    setDraftCompleter(null);
  }
});
