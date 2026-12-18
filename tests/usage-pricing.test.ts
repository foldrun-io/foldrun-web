// The usage and pricing API of 7 Nov 2026 (FOL-125): GET /v1/pricing (open,
// exact-origin CORS, ETag, five minutes' cache, 404 where nothing is sold, 503
// when prices cannot be read), GET /v1/organization/usage/rates, and ?from&to on
// GET /v1/organization/usage with the credits, tokens and compute blocks. File-mode store.
//
//   node --import ./tests/register.mjs --test tests/usage-pricing.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-usage-pricing-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_SIGNUP_ORIGINS;

const { createApiKey } = await import("../server/auth.ts");
const { createUser } = await import("../server/users.ts");
const { billing } = await import("@/platform/billing");
const { unmetered } = await import("../server/api-limits.ts");
const { workspaceDir } = await import("@/lib/store");
const pricing = await import("../app/v1/pricing/route.ts");
const rates = await import("../app/v1/organization/usage/rates/route.ts");
const usage = await import("../app/v1/organization/usage/route.ts");
import type { MeterRates, PricingCatalogue, AccountCredits } from "../../foldrun-platform/src/billing.ts";

const RATES: MeterRates = { creditUsd: 0.01, vcpuUsdPerHour: 0.06, ramUsdPerGibHour: 0.02, diskUsdPerGibMonth: 0.16, storageUsdPerGbMonth: 0.1, networkUsdPerGb: 0.2, networkInUsdPerGb: 0.05, networkOutUsdPerGb: 0.2, margin: 1.2 };
const PLAN = { id: "pro", name: "Pro", feeUsd: 25, creditsPerMonth: 0, storageGb: 5, computeAtOnce: { vcpu: 4, memGiB: 8 }, lane: "normal" as const, paysForTokens: true as const };
const CATALOGUE: PricingCatalogue = {
  version: 3, creditUsd: 0.01,
  subscriptions: [{ id: "pro", name: "Pro", priceUsd: 25, periodDays: 30, model: { weekUsd: 100, monthUsd: 425 }, storageGb: 5, fable: false, upgradeTo: "max" }],
  contact: { label: "Contact us" },
  meters: [{ meter: "vcpu", unit: "vCPU-hour", usd: 0.06 }],
  example: { name: "default step", vcpu: 2, memGiB: 2, creditsPerHour: 16 },
  models: { margin: 1.2, providers: ["anthropic"], soon: ["zai"], prices: [] },
};
const CREDITS: AccountCredits = { pots: { boughtUsd: 5 }, plan: { ...PLAN, status: "active", resetsAt: "2026-12-01T00:00:00.000Z" }, boughtOldestExpiresAt: null };

type Hooks = { catalogue?: () => PricingCatalogue; meterRates?: () => MeterRates; accountCredits?: (t: string) => Promise<AccountCredits> };
/** Give billing these hooks for the length of `fn`, whichever billing this build carries. */
async function withBilling<T>(hooks: Hooks, fn: () => Promise<T> | T): Promise<T> {
  const b = billing() as Hooks;
  const saved = (Object.keys(hooks) as (keyof Hooks)[]).map((k) => [k, Object.prototype.hasOwnProperty.call(b, k), b[k]] as const);
  Object.assign(b, hooks);
  try {
    return await fn();
  } finally {
    for (const [k, had, v] of saved) {
      if (had) (b as Record<string, unknown>)[k] = v;
      else delete (b as Record<string, unknown>)[k];
    }
  }
}

const tenant = "price-co";
const owner = await createUser("owner@price.test", "a long and unusual passphrase 42!", tenant, { request: "free" });
fs.mkdirSync(workspaceDir(tenant, "desk"), { recursive: true });
fs.writeFileSync(path.join(workspaceDir(tenant, "desk"), "AGENTS.md"), "---\ndescription: d\n---\n\nContext.\n");
const key = async (workspaces: string[] | null = null) => (await createApiKey(tenant, "k", owner.email, undefined, "admin", workspaces)).key;
const call = (route: { GET: (r: NextRequest) => Promise<Response> }, url: string, k: string | null, headers: Record<string, string> = {}) =>
  route.GET(new NextRequest(`http://localhost${url}`, { headers: { ...(k ? { authorization: `Bearer ${k}` } : {}), ...headers } }));

// ------------------------------------------------------------ /v1/pricing

test("GET /v1/pricing: open, the catalogue whole, an ETag and five minutes' cache", async () => {
  await withBilling({ catalogue: () => CATALOGUE }, async () => {
    const res = await call(pricing, "/v1/pricing", null);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), CATALOGUE);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300");
    const etag = res.headers.get("etag");
    assert.match(etag ?? "", /^"[A-Za-z0-9_-]{22}"$/);
    const again = await call(pricing, "/v1/pricing", null, { "if-none-match": etag! });
    assert.equal(again.status, 304, "an unchanged catalogue is not sent twice");
  });
});

test("GET /v1/pricing: no size carries the anti-abuse run cap; the old plans are gone, and older pins get plans: []", async () => {
  await withBilling({ catalogue: () => CATALOGUE }, async () => {
    const body = (await (await call(pricing, "/v1/pricing", null)).json()) as PricingCatalogue & { plans?: unknown };
    assert.ok(!("plans" in body), "the old platform plans are not in the catalogue (FOL-396)");
    for (const p of body.subscriptions ?? []) assert.ok(!("concurrency" in p) && !("runsAtOnce" in p), "runs at once is not advertised");
    const old = await call(pricing, "/v1/pricing", null, { "x-foldrun-resolved-version": "2026-11-29" });
    assert.deepEqual(await old.json(), { ...CATALOGUE, plans: [] }, "a caller pinned before 2026-11-30 keeps the key, empty");
    assert.notEqual(old.headers.get("etag"), (await call(pricing, "/v1/pricing", null)).headers.get("etag"), "a different body, a different ETag");
  });
});

test("GET /v1/pricing: readable cross-origin from the sign-up origins only, with no credentials", async () => {
  await withBilling({ catalogue: () => CATALOGUE }, async () => {
    const ok = await call(pricing, "/v1/pricing", null, { origin: "https://foldrun.io" });
    assert.equal(ok.headers.get("access-control-allow-origin"), "https://foldrun.io");
    assert.equal(ok.headers.get("access-control-allow-credentials"), null);
    const other = await call(pricing, "/v1/pricing", null, { origin: "https://evil.example" });
    assert.equal(other.headers.get("access-control-allow-origin"), null);
    assert.match(other.headers.get("vary") ?? "", /Origin/i);
    const pre = await pricing.OPTIONS(new NextRequest("http://localhost/v1/pricing", { method: "OPTIONS", headers: { origin: "https://foldrun.io" } }));
    assert.equal(pre.status, 204);
  });
});

test("GET /v1/pricing: 404 where nothing is sold, 503 and never cached when prices cannot be read", async () => {
  await withBilling({ catalogue: undefined }, async () => {
    delete (billing() as Hooks).catalogue;
    const res = await call(pricing, "/v1/pricing", null);
    assert.equal(res.status, 404);
    assert.equal(typeof ((await res.json()) as { error: string }).error, "string");
  });
  await withBilling({ catalogue: () => { throw new Error("margin unavailable"); } }, async () => {
    const res = await call(pricing, "/v1/pricing", null);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await res.text(), /margin unavailable/, "the cause is not echoed");
  });
});

test("the public pricing read is not counted against any key", () => {
  assert.equal(unmetered("GET", "/v1/pricing"), true);
  assert.equal(unmetered("POST", "/v1/pricing"), false);
});

// ------------------------------------------------------------ /v1/organization/usage/rates

test("GET /v1/organization/usage/rates: needs a key; answers the rates, the plan and the catalogue", async () => {
  assert.equal((await call(rates, "/v1/organization/usage/rates", null)).status, 401);
  await withBilling({ catalogue: () => CATALOGUE, meterRates: () => RATES, accountCredits: async () => CREDITS }, async () => {
    const res = await call(rates, "/v1/organization/usage/rates", await key());
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as { rates: MeterRates; plan: { id: string; status: string }; catalogue: PricingCatalogue };
    assert.deepEqual(body.rates, RATES);
    assert.deepEqual(body.plan, CREDITS.plan);
    assert.equal(body.plan.id, "pro");
    assert.equal(body.plan.status, "active");
    assert.deepEqual(body.catalogue, CATALOGUE);
    const old = (await (await call(rates, "/v1/organization/usage/rates", await key(), { "x-foldrun-resolved-version": "2026-11-29" })).json()) as { catalogue: unknown };
    assert.deepEqual(old.catalogue, { ...CATALOGUE, plans: [] }, "pinned before 2026-11-30: the old plans' key, empty");
  });
});

test("GET /v1/organization/usage/rates: a key limited to some workspaces does not read the account's plan; rates stay", async () => {
  await withBilling({ catalogue: () => CATALOGUE, meterRates: () => RATES, accountCredits: async () => CREDITS }, async () => {
    const body = (await (await call(rates, "/v1/organization/usage/rates", await key(["desk"]))).json()) as { rates: MeterRates | null; plan: unknown };
    assert.equal(body.plan, null);
    assert.deepEqual(body.rates, RATES);
  });
});

test("GET /v1/organization/usage/rates: nothing billed means nulls, not an error", async () => {
  await withBilling({}, async () => {
    const b = billing() as Hooks;
    const saved = { c: b.catalogue, m: b.meterRates, a: b.accountCredits };
    delete b.catalogue; delete b.meterRates; delete b.accountCredits;
    try {
      const res = await call(rates, "/v1/organization/usage/rates", await key());
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { rates: null, plan: null, catalogue: null });
    } finally {
      Object.assign(b, Object.fromEntries(Object.entries({ catalogue: saved.c, meterRates: saved.m, accountCredits: saved.a }).filter(([, v]) => v)));
    }
  });
});

// ------------------------------------------------------------ /v1/organization/usage ?from&to

type Usage = { period: { from: string; to: string; basis: string }; credits: unknown; tokens: { totals: { calls: number }; byModel: unknown[] }; compute: { meters: { meter: string }[]; planFee: unknown; bySize: unknown[] }; billed: unknown; totals: { runs: number } };

test("GET /v1/organization/usage: ?from&to bound the period; default the month so far; the new blocks are always there", async () => {
  const k = await key();
  const def = (await (await call(usage, "/v1/organization/usage", k)).json()) as Usage;
  assert.match(def.period.from, /^\d{4}-\d{2}-01$/);
  assert.equal(def.period.basis, "consumption");
  assert.deepEqual(def.compute.meters.map((m) => m.meter), ["vcpu", "ram", "disk", "storage", "network", "network_in", "network_out", "search", "browser", "warm"]);
  assert.equal(def.tokens.totals.calls, 0);
  assert.deepEqual(def.tokens.byModel, []);
  const chosen = (await (await call(usage, "/v1/organization/usage?from=2026-10-01&to=2026-10-31", k)).json()) as Usage;
  assert.deepEqual(chosen.period, { from: "2026-10-01", to: "2026-10-31", basis: "consumption" });
  assert.equal(typeof chosen.totals.runs, "number", "the older totals are still there");
});

test("GET /v1/organization/usage: a bad or too-long period is a 400 that says why", async () => {
  const k = await key();
  for (const [q, why] of [["from=nope", /YYYY-MM-DD/], ["from=2026-11-05&to=2026-11-01", /after/], ["from=2024-01-01&to=2026-01-01", /year/]] as const) {
    const res = await call(usage, `/v1/organization/usage?${q}`, k);
    assert.equal(res.status, 400, q);
    assert.match(((await res.json()) as { error: string }).error, why);
  }
});

test("GET /v1/organization/usage: credits come from the billing hook, and a scoped key gets none of the account's money", async () => {
  await withBilling({ meterRates: () => RATES, accountCredits: async () => CREDITS }, async () => {
    const full = (await (await call(usage, "/v1/organization/usage", await key())).json()) as Usage & { credits: { pots: AccountCredits["pots"]; plan: { id: string } } };
    assert.deepEqual(full.credits.pots, { boughtUsd: 5 });
    assert.deepEqual(full.credits.plan, CREDITS.plan);
    const pin = { "x-foldrun-resolved-version": "2026-12-19" };
    const legacy = { ...CREDITS.plan, rollover: false, rolloverCapCredits: 0 };
    const old = await (await call(usage, "/v1/organization/usage", await key(), pin)).json();
    assert.deepEqual(old.credits.pots, { planUsd: 0, boughtUsd: 5 });
    assert.deepEqual(old.credits.plan, legacy);
    assert.deepEqual((await (await call(rates, "/v1/organization/usage/rates", await key(), pin)).json()).plan, legacy);
    assert.equal((await (await call(usage, "/v1/organization/usage", await key(["desk"]), pin)).json()).credits, null);
    assert.equal(full.credits.plan.id, "pro");
    const scoped = (await (await call(usage, "/v1/organization/usage", await key(["desk"]))).json()) as Usage;
    assert.equal(scoped.credits, null);
    assert.equal(scoped.compute.planFee, null);
    assert.equal(scoped.billed, null);
  });
});

// ------------------------------------------------------------ the waiting-runs limit, per plan

test("GET /v1/organization/usage/compute: the waiting-runs limit is the plan's own figure, named as such", async () => {
  const computeRoute = await import("../app/v1/organization/usage/compute/route.ts");
  const b = billing() as { plan: unknown };
  const prev = b.plan;
  b.plan = async () => ({ name: "starter", concurrency: 20, waitingRuns: 100 });
  try {
    const body = (await (await call(computeRoute, "/v1/organization/usage/compute", await key())).json()) as { runsWaiting: { limit: number; source: string } };
    assert.deepEqual([body.runsWaiting.limit, body.runsWaiting.source], [100, "plan"]);
  } finally {
    b.plan = prev;
  }
});

test("GET /v1/organization/usage: every pod meter and the storage basis are in the answer", async () => {
  const body = (await (await call(usage, "/v1/organization/usage", await key())).json()) as { compute: { meters: { meter: string; sessions?: number; networkGb?: number; basis?: string }[] } };
  const by = Object.fromEntries(body.compute.meters.map((m) => [m.meter, m]));
  for (const k of ["search", "browser", "warm"]) assert.deepEqual([by[k]!.sessions, by[k]!.networkGb], [0, 0], k);
  assert.equal(by.storage!.basis, "filesystem");
});

test("Usage shows fast only for calls metered fast and displays the configured top-up rates", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { RatesTab, TokensTab } = await import("../app/dashboard/usage/tabs.tsx");
  const model = "claude-opus-5-5";
  const standard = { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: null, cacheWritePerMTok: null };
  const fast = { ...standard, inputPerMTok: 7, outputPerMTok: 31 };
  const prices = [{ provider: "anthropic", model, ...standard, fast }];
  const catalogue = { ...CATALOGUE, models: { ...CATALOGUE.models, prices } };
  const rates = renderToStaticMarkup(RatesTab({ rates: null, catalogue, planId: null }));
  assert.match(rates, /Fast · top-ups only/);
  assert.ok(rates.includes("$7.00") && rates.includes("$31.00"));

  const row = { provider: "anthropic", model, supply: "foldrun" as const, calls: 1,
    inputTokens: 3, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, billedCredits: 1 };
  const tokens = renderToStaticMarkup(TokensTab({ u: {
    period: { from: "2026-12-01", to: "2026-12-01", basis: "consumption" },
    tokens: { totals: { calls: 2, billedCredits: 2, byokTokens: 0 }, byModel: [row, { ...row, model: model + " (fast)", speed: "fast" }] },
    credits: null, billed: null, compute: { meters: [], bySize: [], planFee: null },
  } }));
  assert.equal(tokens.match(/>Fast</g)?.length, 1);
  assert.doesNotMatch(tokens, /\(fast\)/);
});
