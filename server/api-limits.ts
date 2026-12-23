// Rate limits for the authenticated API, and the per-request gate the proxy
// runs in front of every /v1 route.
//
// Two buckets per request, both must have room:
//   · the CREDENTIAL — one API key, or one signed-in person — so one runaway
//     script cannot spend the whole account's allowance;
//   · the ACCOUNT — every key and person together — so twenty keys are not
//     twenty allowances.
// Reads (GET, HEAD, OPTIONS) and writes count separately: a dashboard polling
// runs must not use up the budget a deploy needs, and writes cost more.
//
// The counters are server/limits.ts's — the platform cache: Redis when the
// install has it, so every web pod counts against the same number, and an
// in-process counter otherwise (one pod, the common laptop case). Fixed
// one-minute windows.
//
// Every answer carries X-RateLimit-Limit / -Remaining / -Reset for whichever
// bucket is closer to empty (Reset is a Unix time, in seconds, as GitHub
// sends it). Over the limit: 429, Retry-After, and { error, retry_after }.
//
// Requests with no credential are not counted here: they are refused by the
// route (401), or are the open routes that carry their own proof and their
// own flood control (webhooks, sign-in).

import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { rateLimit } from "@/platform/cache";
import { recordApiCall } from "@/platform/api-usage";
import { billing } from "@/platform/billing";
import { planApiRate } from "@/platform/plan-limits";
import { adminState } from "@/platform/admin";
import { apiKeyFor } from "./auth.ts";
import { ACCESS_PREFIX as MCP_ACCESS_PREFIX, APP_ACCESS_PREFIX, resolveAccessToken } from "./mcp-oauth.ts";
import { verifySession, SESSION_COOKIE } from "./users.ts";
import { supportExempt } from "./view-as.ts";
import { attachmentDefault, resolveVersion, deprecationFor, deprecationHeaders, errorShapeFor, RESOLVED_VERSION_HEADER, ERROR_SHAPE_HEADER, BOTH_NAMES_HEADER, CURRENT_API_VERSION, type ErrorShape } from "./api-version.ts";
import { errorBody } from "./error-shape.ts";
import { LEGACY_ALIAS_DEPRECATED_AT, LEGACY_ALIAS_LINK, LEGACY_ALIAS_VERSION, legacyAliasOpen, legacySunset, type LegacyAlias } from "./legacy-routes.ts";
import { opsLog } from "@/lib/ops-log.ts";
import { brandForHost } from "./locale-host.ts";

export const WINDOW_SEC = 60;

export interface Tier {
  /** Requests per minute for one key or one person. */
  read: number;
  write: number;
}

/** Per-credential limits by the account's subscription size. The account's
 *  bucket is ACCOUNT_MULTIPLE times this. An account with no subscription
 *  (wallet only, the `self-hosted` edition) is `none`. Keyed by the old
 *  platform plans until FOL-396 removed them: none and Starter have what
 *  Free had, Pro what the old Starter had, Max what the old Pro had — the
 *  same mapping as the sizes' compute limits (coding-plans.ts SIZE_LIMITS). */
export const TIERS: Record<"none" | "starter" | "pro" | "max" | "ultra", Tier> = {
  none: { read: 300, write: 60 },
  starter: { read: 300, write: 60 },
  pro: { read: 600, write: 120 },
  max: { read: 3000, write: 600 },
  // More Claude use, not a bigger platform: Max's own rate (owner, 23 Dec 2026).
  ultra: { read: 3000, write: 600 },
};
export const ACCOUNT_MULTIPLE = 3;

export type TierName = keyof typeof TIERS;

export function tierOf(planId: string | null | undefined): TierName {
  return planId && planId in TIERS ? (planId as TierName) : "none";
}

/** The per-credential rates that hold an account: with plan limits on
 *  (FOL-713 step 6, slice 5), the base (`none`, the no-plan figure) times
 *  the plan's API rate; otherwise its size's tier, as before. */
export function rateOf(tier: TierName, multiple: number | null = null): Tier {
  if (multiple === null) return TIERS[tier];
  // Floored past float noise: 300 × 1.13 is 338.99999999999994, meant 339.
  const of = (base: number) => Math.max(1, Math.floor(base * multiple + 1e-9));
  return { read: of(TIERS.none.read), write: of(TIERS.none.write) };
}

/** What API keys → API and GET /v1/organization/api show. `multiple`:
 *  the plan's API rate while plan limits hold the account (null: none). */
export function limitsFor(tier: TierName, multiple: number | null = null) {
  const t = rateOf(tier, multiple);
  return {
    plan: tier,
    windowSeconds: WINDOW_SEC,
    perCredential: { read: t.read, write: t.write },
    perAccount: { read: t.read * ACCOUNT_MULTIPLE, write: t.write * ACCOUNT_MULTIPLE },
    ...(multiple !== null ? { multiple } : {}),
  };
}

export const isRead = (method: string) => ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());

/** FOLDRUN_API_RATE_LIMIT=off switches counting off (a load test, an install
 *  behind its own gateway). Headers for the version still go out. */
const limitingOn = () => (process.env.FOLDRUN_API_RATE_LIMIT ?? "").toLowerCase() !== "off";

// ---------------------------------------------------------- who is calling
//
// The route resolves the caller again, properly, and refuses a revoked key
// there. This lookup only decides which counters to bump, so it is cached
// for a short while per pod: two database reads per request for a counter
// would cost more than the counter protects.

interface Caller {
  tenant: string;
  /** key:<id>, user:<id>, or support:<who> for a support view */
  credential: string;
  /** Who it is, for a person reading API usage: `key "ci" (fr_ab12cd34ef…)`,
   *  `a signed-in person (user <id>)`. Never the secret. */
  who: string;
}

/** What kind of credential called, for a log line: never which one. */
function credentialKind(caller: Caller | null): string {
  if (!caller) return "none";
  if (caller.credential.startsWith("key:mcp-")) return "mcp";
  if (caller.credential.startsWith("key:app-")) return "app";
  if (caller.credential.startsWith("key:")) return "key";
  return caller.credential.startsWith("support:") ? "support" : "session";
}

const CALLER_TTL_MS = 30_000;
const callerCache = new Map<string, { caller: Caller | null; until: number }>();

async function callerOf(req: NextRequest): Promise<Caller | null> {
  const authz = req.headers.get("authorization");
  const cookie = req.cookies.get(SESSION_COOKIE)?.value;
  let cacheKey: string;
  if (authz && /^bearer\s/i.test(authz)) cacheKey = "b:" + sha(authz.replace(/^bearer\s+/i, "").trim());
  else if (cookie) cacheKey = "s:" + sha(cookie);
  else return null;
  const readOnly = /^\/v1\/projects\/[^/]+\/move(?:\/targets)?\/?$/.test(req.nextUrl.pathname);
  // A read-only lookup must not suppress the next ordinary request's usage note.
  const lookupKey = readOnly ? `read-only:${cacheKey}` : cacheKey;
  const now = Date.now();
  const hit = callerCache.get(lookupKey);
  if (hit && hit.until > now) return hit.caller;
  let caller: Caller | null = null;
  try {
    if (cacheKey.startsWith("b:") && authz!.replace(/^bearer\s+/i, "").trim().startsWith(MCP_ACCESS_PREFIX)) {
      // An AI app's OAuth token (server/mcp-oauth.ts): counted against its
      // account, in a bucket of its own, the way a key is.
      const got = await resolveAccessToken(authz!.replace(/^bearer\s+/i, "").trim());
      if (got.ok) caller = { tenant: got.grant.tenant, credential: `key:mcp-${got.grant.id}`, who: `AI app "${got.grant.clientName}" (connection ${got.grant.id})` };
    } else if (cacheKey.startsWith("b:") && authz!.replace(/^bearer\s+/i, "").trim().startsWith(APP_ACCESS_PREFIX)) {
      // FOL-682: an OAuth app's token for the REST API — its own bucket, the
      // account's too. Metering only: the route resolves the token again,
      // uncached, so a revoked one is refused there at once.
      const got = await resolveAccessToken(authz!.replace(/^bearer\s+/i, "").trim());
      if (got.ok) caller = { tenant: got.grant.tenant, credential: `key:app-${got.grant.id}`, who: `app "${got.grant.clientName}" (connection ${got.grant.id})` };
    } else if (cacheKey.startsWith("b:")) {
      const k = await apiKeyFor(authz!.replace(/^bearer\s+/i, "").trim(), req.headers, { readOnly });
      // A deploy key is refused by the route; it still counts against its
      // account, by its hash, so a CI loop of refusals is throttled too.
      if (k) caller = { tenant: k.tenant, credential: `key:${cacheKey.slice(2, 18)}`, who: `key "${k.label}" (${k.prefix}…)` };
    } else {
      const s = await verifySession(cookie, { readOnly });
      // A support view reads as the owner (s.id is the owner's), but the
      // browsing is the support person's: their own bucket, not the owner's.
      if (s) caller = { tenant: s.tenant, credential: s.viewAs ? `support:${s.viewAs.by}` : `user:${s.id}`, who: s.viewAs ? "a support view" : `a signed-in person (user ${s.id})` };
    }
  } catch {
    caller = null; // the route will say what is wrong; never fail here
  }
  if (callerCache.size > 5_000) for (const [k, v] of callerCache) if (v.until <= now) callerCache.delete(k);
  callerCache.set(lookupKey, { caller, until: now + CALLER_TTL_MS });
  return caller;
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

// ------------------------------------------------- the account's settings

interface Profile {
  tier: TierName;
  pin: string | null;
  /** The plan's API rate while plan limits hold the account (slice 5). */
  multiple: number | null;
}
const PROFILE_TTL_MS = 30_000;
/** When each account's plan was last read fresh for a refusal (slice 5). */
const freshReadAt = new Map<string, number>();
const profileCache = new Map<string, { p: Profile; until: number }>();

export async function accountProfile(tenant: string): Promise<Profile> {
  const now = Date.now();
  const hit = profileCache.get(tenant);
  if (hit && hit.until > now) return hit.p;
  let tier: TierName = "none";
  let pin: string | null = null;
  try {
    const plan = await billing().planStanding(tenant);
    tier = plan && plan.status !== "cancelled" ? tierOf(plan.id) : "none";
  } catch {}
  try {
    pin = (await adminState(tenant)).apiVersion ?? null;
  } catch {}
  // Never throws: a plan that cannot be read leaves the tier's rate. Its
  // column names the plan (a plan renewing in its grace keeps its own).
  const rate = await planApiRate(tenant);
  if (rate) tier = rate.tier === "wallet" ? "none" : rate.tier;
  const p = { tier, pin, multiple: rate?.multiple ?? null };
  profileCache.set(tenant, { p, until: now + PROFILE_TTL_MS });
  return p;
}

/** After a pin or plan change in this pod; other pods catch up within PROFILE_TTL_MS. */
export function forgetAccountProfile(tenant: string): void {
  profileCache.delete(tenant);
}

// ------------------------------------------------------------- the gate

/**
 * Routes that are neither counted nor refused. A spent bucket must not stop
 * a person signing out (or support ending a view), nor a monitor reading
 * health, status or the version, nor the public site asking whether sign-up
 * is open — none of them costs anything to answer (/v1/signup and
 * /v1/pricing read the settings snapshot and the catalogue in memory, no
 * user rows).
 */
export function unmetered(method: string, pathname: string): boolean {
  const p = pathname.replace(/\/+$/, "");
  if (method === "GET" || method === "HEAD") {
    if (p === "/v1/healthz" || p === "/v1/version" || p === "/v1/status" || p.startsWith("/v1/status/") || p === "/v1/signup" || p === "/v1/pricing") return true;
  }
  if (method === "POST" && p === "/v1/auth/logout") return true;
  if (supportExempt(method, p)) return true;
  return false;
}

export interface Gate {
  /** Answer this instead of running the route. */
  refuse?: NextResponse;
  /** Headers for the response. */
  headers: Record<string, string>;
  /** Headers for the forwarded request (the resolved version). */
  requestHeaders: Record<string, string>;
}

/** A browser's request, signed in or not: it holds the session cookie, or
 *  its fetch says where it came from (Sec-Fetch-Site, Origin — every browser
 *  sends one; a program, the CLI or an SDK sends neither). The sign-in pages
 *  call /v1/auth/* before there is any cookie, and read `{ error }`. */
export function fromBrowser(req: NextRequest): boolean {
  if (/^bearer\s/i.test(req.headers.get("authorization") ?? "")) return false;
  return req.cookies.has(SESSION_COOKIE) || req.headers.has("sec-fetch-site") || req.headers.has("origin");
}

/** The error body a refusal made before the gate (the proxy's own: a bad
 *  path, a cross-site write, a body too large) is answered in — the same
 *  answer the gate gives, the account's pin included, without counting the
 *  request against any limit (Codex review, 22 Nov 2026). */
export async function errorShapeOf(req: NextRequest): Promise<ErrorShape> {
  const bearer = /^bearer\s+/i.test(req.headers.get("authorization") ?? "");
  // No credential to look up when the request already says (Codex review:
  // an early refusal is not a door to key lookups): a browser is legacy, a
  // version asked for decides; only a key with no version needs its pin.
  if (!bearer) return errorShapeFor(CURRENT_API_VERSION, fromBrowser(req));
  const asked = resolveVersion(req.headers.get("foldrun-version"), null);
  if (req.headers.get("foldrun-version")) return errorShapeFor("version" in asked ? asked.version : CURRENT_API_VERSION, false);
  const caller = await callerOf(req).catch(() => null);
  const profile = caller?.credential.startsWith("key:") ? await accountProfile(caller.tenant).catch(() => null) : null;
  const version = resolveVersion(req.headers.get("foldrun-version"), profile?.pin);
  const browser = Boolean(caller && !caller.credential.startsWith("key:")) || (!caller && fromBrowser(req));
  return errorShapeFor("version" in version ? version.version : CURRENT_API_VERSION, browser);
}

/**
 * Everything the proxy asks of an /v1 request before the route runs: which
 * API version answers it, whether it is over its rate limit, and whether the
 * route is deprecated. Never throws.
 */
export async function apiGate(req: NextRequest, alias: LegacyAlias | null = null): Promise<Gate> {
  const headers: Record<string, string> = {};
  const caller = await callerOf(req);
  const profile = caller ? await accountProfile(caller.tenant) : null;

  // The pin is for code the account wrote against an older API — its keys.
  // The dashboard ships with the server, so a signed-in person always gets
  // the current shapes; a pin must never feed it bodies it predates.
  const pin = caller?.credential.startsWith("key:") ? profile?.pin : null;
  const header = req.headers.get("foldrun-version");
  const version = resolveVersion(header, pin);
  // A signed-in browser (the dashboard) keeps the old error body; a program
  // on 2026-11-22 or later gets Anthropic's (server/error-shape.ts).
  const browser = Boolean(caller && !caller.credential.startsWith("key:")) || (!caller && fromBrowser(req));
  if ("error" in version) {
    const shape = errorShapeFor(CURRENT_API_VERSION, browser);
    return { refuse: NextResponse.json(errorBody(version.error, 400, { code: version.code, known: version.known }, shape, brandForHost(req.headers.get("host"))), { status: 400 }), headers, requestHeaders: {} };
  }
  // An old CLI without a header cannot decode attachments, even if the
  // account has since opted into the new contract. Keep an earlier pin.
  if (!header?.trim() && /^bearer\s/i.test(req.headers.get("authorization") ?? "")) {
    const legacy = attachmentDefault(req.method, req.nextUrl.pathname);
    if (legacy && version.version > legacy) version.version = legacy;
  }
  // An R1 alias without a header or a pin answers as production did before
  // the rename (server/legacy-routes.ts).
  if (alias && !header?.trim() && !pin && version.version > LEGACY_ALIAS_VERSION) version.version = LEGACY_ALIAS_VERSION;
  const shape = errorShapeFor(version.version, browser);
  headers["foldrun-version"] = version.version;
  const dep = deprecationFor(req.method, req.nextUrl.pathname);
  if (dep && !alias) Object.assign(headers, deprecationHeaders(dep));
  const sunsetAt = alias ? legacySunset() : null;
  if (alias) {
    Object.assign(headers, deprecationHeaders({ deprecatedAt: LEGACY_ALIAS_DEPRECATED_AT, sunsetAt: sunsetAt ?? undefined, link: LEGACY_ALIAS_LINK }));
    headers.link += `, <${alias.to}>; rel="successor-version"`;
    opsLog("info", "api.legacy_route", { tenant: caller?.tenant ?? "none", method: req.method, route: alias.template, kind: credentialKind(caller) });
  }
  // Who meets which version, and who still calls a route on its way out —
  // what API keys → API shows and the sunset warnings are sent from
  // (platform api-usage.ts). Counted in memory; never waits, never throws.
  const outgoing = alias?.route ?? dep?.route;
  if (caller) recordApiCall({ tenant: caller.tenant, version: version.version, ...(outgoing ? { route: outgoing, credential: caller.who } : {}) });
  if (alias && !legacyAliasOpen(undefined, sunsetAt)) {
    return { refuse: NextResponse.json(errorBody(`${alias.route} was removed on ${sunsetAt}: it is ${alias.target} now. From the foldrun CLI, run \`foldrun update\``, 404, { code: "route_moved" }, shape, brandForHost(req.headers.get("host"))), { status: 404 }), headers, requestHeaders: {} };
  }
  // A route that moved, past its sunset: where it went, never a bare 404.
  if (dep?.movedTo && dep.sunsetAt && dep.sunsetAt <= new Date().toISOString().slice(0, 10)) {
    return { refuse: NextResponse.json(errorBody(`${dep.route} was removed on ${dep.sunsetAt}: it is ${dep.movedTo} now`, 404, { code: "route_moved" }, shape, brandForHost(req.headers.get("host"))), { status: 404 }), headers, requestHeaders: {} };
  }

  const limited = await overLimit(req, caller, profile, headers);
  if (limited) {
    return {
      refuse: NextResponse.json(errorBody(limited.message, 429, { code: "rate_limited", retry_after: limited.retryAfter }, shape, brandForHost(req.headers.get("host"))), { status: 429 }),
      headers,
      requestHeaders: {},
    };
  }
  // A signed-in browser that did not say which version it reads: a tab
  // opened before 2026-12-14's deploy may still be on the page that reads
  // `steps` and `step`, so its answers carry those beside today's names.
  // One release only (api-version.ts BOTH_NAMES_HEADER).
  const bothNames = Boolean(caller && !caller.credential.startsWith("key:")) && !req.headers.get("foldrun-version");
  return { headers, requestHeaders: { [RESOLVED_VERSION_HEADER]: version.version, [ERROR_SHAPE_HEADER]: shape, ...(bothNames ? { [BOTH_NAMES_HEADER]: "1" } : {}) } };
}

/**
 * The rate limit, counted for this request: its X-RateLimit-* headers put in
 * `headers`, and — over either bucket — the sentence and the wait to send
 * back (Retry-After is put in `headers` too). Null within the limit.
 */
async function overLimit(req: NextRequest, caller: Caller | null, profile: Profile | null, headers: Record<string, string>): Promise<{ message: string; retryAfter: number } | null> {
  if (!caller || !profile || !limitingOn() || unmetered(req.method, req.nextUrl.pathname)) return null;
  const kind = isRead(req.method) ? "r" : "w";
  const tier = rateOf(profile.tier, profile.multiple);
  const perCred = kind === "r" ? tier.read : tier.write;
  const perAccount = perCred * ACCOUNT_MULTIPLE;
  const [mine, theirs] = await Promise.all([
    rateLimit(`api:${caller.tenant}:${caller.credential}:${kind}`, perCred, WINDOW_SEC),
    rateLimit(`api:${caller.tenant}:*:${kind}`, perAccount, WINDOW_SEC),
  ]);
  // Report the bucket closer to running out — the one that will refuse first.
  const tight = !theirs.allowed || (mine.allowed && theirs.remaining < mine.remaining) ? { v: theirs, limit: perAccount } : { v: mine, limit: perCred };
  headers["x-ratelimit-limit"] = String(tight.limit);
  headers["x-ratelimit-remaining"] = String(tight.v.remaining);
  headers["x-ratelimit-reset"] = String(Math.floor(Date.now() / 1000) + tight.v.retryAfter);
  if (mine.allowed && theirs.allowed) return null;
  // About to refuse on a figure up to 30 s old: a plan bought since (a
  // larger API rate) is read fresh first, and this request let through.
  // At most once in 10 s per account: a client hammering at its limit must
  // not turn every refusal into a plan read.
  const lastFresh = freshReadAt.get(caller.tenant) ?? 0;
  if ((profile.multiple !== null || billing().enabled()) && Date.now() - lastFresh > 10_000) {
    freshReadAt.set(caller.tenant, Date.now());
    if (freshReadAt.size > 5_000) freshReadAt.clear();
    const now = await planApiRate(caller.tenant, { fresh: true });
    if (now && now.multiple > (profile.multiple ?? 0) && rateOf(now.tier === "wallet" ? "none" : now.tier, now.multiple)[kind === "r" ? "read" : "write"] > perCred) {
      profileCache.set(caller.tenant, { p: { ...profile, tier: now.tier === "wallet" ? "none" : now.tier, multiple: now.multiple }, until: Date.now() + PROFILE_TTL_MS });
      return null;
    }
  }
  const retry = Math.max(!mine.allowed ? mine.retryAfter : 0, !theirs.allowed ? theirs.retryAfter : 0);
  const which = !mine.allowed ? (caller.credential.startsWith("key:") ? "this API key" : "you") : "this organization";
  headers["retry-after"] = String(retry);
  return { message: `rate limit: ${which} may make ${tight.limit} ${kind === "r" ? "reads" : "writes"} a minute — retry in ${retry}s`, retryAfter: retry };
}

/**
 * What the proxy asks of an /a2a request (1 Nov 2026): the rate limit only,
 * counted in the same buckets as the key's account (an A2A key is a
 * credential of its account, with its own bucket). No Foldrun-Version — A2A
 * has its own (A2A-Version, answered by the route) — and no deprecations.
 * Over the limit, the refusal is the sentence and the wait; the proxy writes
 * it as JSON-RPC. Never throws.
 */
export async function a2aGate(req: NextRequest): Promise<{ headers: Record<string, string>; limited: { message: string; retryAfter: number } | null }> {
  const headers: Record<string, string> = {};
  try {
    const caller = await callerOf(req);
    const profile = caller ? await accountProfile(caller.tenant) : null;
    return { headers, limited: await overLimit(req, caller, profile, headers) };
  } catch {
    return { headers, limited: null };
  }
}

/** For tests: forget cached callers and accounts. */
export function resetApiGateCaches(): void {
  callerCache.clear();
  profileCache.clear();
  freshReadAt.clear();
}
