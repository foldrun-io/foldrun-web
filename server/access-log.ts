// One line per API request (FOL-760): route, method, status, ms, and the
// account the caller was resolved to. Nothing else — no raw path, query,
// header or body, so no id of an account's thing and no secret can be in it
// (an unmatched path's shape, below, keeps only the app's own route words).
//
// serve.mts (the web's entry point) takes the line when the response ends; a
// route cannot know its own final status (a route may refuse in a helper, a
// proxy may answer first), the server can. The route is one of the app's own
// patterns (openapi-routes.ts), `unmatched` for a /v1 path that is none: the
// raw path of an unknown request is what a scanner typed. An unmatched line
// also carries the path's SHAPE (`shapeOf`), so a client still calling a
// removed route can be named (22 Dec 2026: one key sent ~1,000 unmatched GETs
// an hour, and nothing said which path): a segment is kept only when it is
// one of the app's own route words, today's (ROUTES) or a removed or renamed
// route's (v1-path.ts: the R1 team/account/workspaces/library lists and R2's
// sender URLs), so a name a customer chose (an organization, project or flow)
// is `{x}` like every id; no query.
//
// The tenant is not known to the server, only to resolveTenant (auth.ts),
// which hands it to noteTenant. The store sits on globalThis because a
// bundler can load this file more than once in one process (the same reason
// core's ops-log keeps its boundary there).

import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { ROUTES } from "./openapi-routes.ts";
import { accountRouteRemovals, inboundRouteRemovals, organizationRouteRemovals, projectRouteRemovals, shelfRouteRemovals } from "./v1-path.ts";
import { opsLog } from "../../foldrun-core/src/ops-log.ts";
import { withMoneyScope } from "../../foldrun-platform/src/money-scope.ts";

interface Seen {
  tenant?: string;
  /** The id on the answer's `request-id` header, for the refusal's body. */
  requestId?: string;
}
const STORE = Symbol.for("foldrun.access-log.store");
const shared = globalThis as unknown as Record<symbol, AsyncLocalStorage<Seen> | undefined>;
function store(): AsyncLocalStorage<Seen> {
  return (shared[STORE] ??= new AsyncLocalStorage<Seen>());
}

/** Run one request's handling so noteTenant can find where to write. */
export function withAccessLog<T>(fn: () => T, requestId?: string): { result: T; seen: Seen } {
  const seen: Seen = requestId ? { requestId } : {};
  const result = store().run(seen, () => withMoneyScope(fn));
  return { result, seen };
}

/** The running request's id; undefined outside one. */
export function currentRequestId(): string | undefined {
  return store().getStore()?.requestId;
}

/** The caller resolved to this account (first answer wins). */
export function noteTenant(tenant: string | null | undefined): void {
  const seen = store().getStore();
  if (seen && tenant && !seen.tenant) seen.tenant = tenant;
}

interface Compiled {
  path: string;
  re: RegExp;
  literals: number;
}
let compiled: Compiled[] | null = null;
function table(): Compiled[] {
  return (compiled ??= ROUTES.map((r) => ({
    path: r.path,
    re: new RegExp("^" + r.path.split("/").map((seg) => (/^\{[^}]+\}$/.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/") + "/?$"),
    literals: r.path.split("/").filter((seg) => seg && !/^\{/.test(seg)).length,
  })));
}

/** The app's own pattern for this path (the most literal that fits), or
 *  "unmatched". Path only, no query. */
export function routeOf(pathname: string): string {
  let best: Compiled | null = null;
  for (const c of table()) if (c.re.test(pathname) && (!best || c.literals > best.literals)) best = c;
  return best ? best.path : "unmatched";
}

let words: Set<string> | null = null;

/** Every literal segment of the app's routes, current and retired. */
export function routeWords(): Set<string> {
  const retired = [...accountRouteRemovals, ...inboundRouteRemovals, ...organizationRouteRemovals, ...projectRouteRemovals, ...shelfRouteRemovals];
  return (words ??= new Set([...ROUTES, ...retired].flatMap((r) => r.path.split("/").filter((seg) => seg && !/^\{/.test(seg)))));
}

/** An unmatched path as a shape: a segment that is one of the app's route
 *  words (routeWords) is kept; any other (a name a customer chose, an id, a
 *  token, an encoded character) is `{x}`. At most 12 segments and 120
 *  characters (`...` marks a cut); the query never. */
export function shapeOf(pathname: string): string {
  const known = routeWords();
  const segs = pathname.split("/").slice(1);
  const kept = segs.slice(0, 12).map((seg) => (known.has(seg) ? seg : "{x}"));
  const shape = "/" + kept.join("/") + (segs.length > 12 ? "/..." : "");
  // core's ops log holds it to the route form: 120 characters at most.
  return shape.length <= 120 ? shape : shape.slice(0, 116) + "/...";
}

/** Is this request one the line is for: the API (/v1 and /v1/…) or a route the app names. */
export function loggedPath(pathname: string): boolean {
  return pathname === "/v1" || pathname.startsWith("/v1/") || routeOf(pathname) !== "unmatched";
}

/** One request's id (9 Dec 2026, a customer's report: /v1 answers carried
 *  none, the gateway's do). The gateway's form (platform gateway-door.ts
 *  refusalId), so a person quotes one kind of id whichever answered; made
 *  here, never taken from the caller, and written on the access line. */
export function newRequestId(): string {
  return `req_fr_${crypto.randomBytes(12).toString("base64url")}`;
}

/** The request's path, without its query. */
export function pathOf(rawUrl: string | undefined): string {
  return (rawUrl ?? "").split("?")[0] ?? "";
}

/** The line, written when the response has ended. */
export function accessLine(method: string | undefined, rawUrl: string | undefined, status: number, startedAt: number, seen: Seen, requestId?: string): void {
  const pathname = pathOf(rawUrl);
  if (!loggedPath(pathname)) return;
  const route = routeOf(pathname);
  opsLog(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "api.request", {
    route,
    ...(route === "unmatched" ? { shape: shapeOf(pathname) } : {}),
    method: (method ?? "").toUpperCase(),
    status,
    ms: Math.round(performance.now() - startedAt),
    tenant: seen.tenant,
    ...(requestId ? { requestId } : {}),
  });
}
