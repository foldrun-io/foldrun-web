// One line per API request (FOL-760): route, method, status, ms, and the
// account the caller was resolved to. Nothing else — no path, query, header
// or body, so no id of an account's thing and no secret can be in it.
//
// serve.mts (the web's entry point) takes the line when the response ends; a
// route cannot know its own final status (a route may refuse in a helper, a
// proxy may answer first), the server can. The route is one of the app's own
// patterns (openapi-routes.ts), `unmatched` for a /v1 path that is none: the
// raw path of an unknown request is what a scanner typed.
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
  opsLog(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "api.request", {
    route: routeOf(pathname),
    method: (method ?? "").toUpperCase(),
    status,
    ms: Math.round(performance.now() - startedAt),
    tenant: seen.tenant,
    ...(requestId ? { requestId } : {}),
  });
}
