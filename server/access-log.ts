// One line per API request (FOL-760): route, method, status, ms, and the
// account the caller was resolved to. Nothing else — no raw path, query,
// header or body, so no id of an account's thing and no secret can be in it
// (an unmatched path's shape, below, keeps only words).
//
// serve.mts (the web's entry point) takes the line when the response ends; a
// route cannot know its own final status (a route may refuse in a helper, a
// proxy may answer first), the server can. The route is one of the app's own
// patterns (openapi-routes.ts), `unmatched` for a /v1 path that is none: the
// raw path of an unknown request is what a scanner typed. An unmatched line
// also carries the path's SHAPE (`shapeOf`), so a client still calling a
// removed route can be named (22 Dec 2026: one key sent ~1,000 unmatched GETs
// an hour, and nothing said which path): the app's own route words and plain
// lowercase words are kept, every other segment is `{x}`, and no query.
//
// The tenant is not known to the server, only to resolveTenant (auth.ts),
// which hands it to noteTenant. The store sits on globalThis because a
// bundler can load this file more than once in one process (the same reason
// core's ops-log keeps its boundary there).

import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { ROUTES } from "./openapi-routes.ts";
import { opsLog } from "../../foldrun-core/src/ops-log.ts";

interface Seen {
  tenant?: string;
}
const STORE = Symbol.for("foldrun.access-log.store");
const shared = globalThis as unknown as Record<symbol, AsyncLocalStorage<Seen> | undefined>;
function store(): AsyncLocalStorage<Seen> {
  return (shared[STORE] ??= new AsyncLocalStorage<Seen>());
}

/** Run one request's handling so noteTenant can find where to write. */
export function withAccessLog<T>(fn: () => T): { result: T; seen: Seen } {
  const seen: Seen = {};
  const result = store().run(seen, fn);
  return { result, seen };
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

const WORD = /^[a-z]+(-[a-z]+)*$/;
const SECRETISH = /secret|token|password|passwd|key|sk-|bearer|auth/;
let literals: Set<string> | null = null;

/** An unmatched path as a shape: a segment that is one of the app's route
 *  words, or a plain lowercase word of at most 24 letters and dashes with no
 *  digit and nothing that reads like a credential, is kept; any other (an id,
 *  a token, a name with a digit, an encoded character) is `{x}`. At most 12
 *  segments and 120 characters (`...` marks a cut); the query never. */
export function shapeOf(pathname: string): string {
  literals ??= new Set(ROUTES.flatMap((r) => r.path.split("/").filter((seg) => seg && !/^\{/.test(seg))));
  const segs = pathname.split("/").slice(1);
  const kept = segs.slice(0, 12).map((seg) => (literals!.has(seg) || (seg.length <= 24 && WORD.test(seg) && !SECRETISH.test(seg)) ? seg : "{x}"));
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
