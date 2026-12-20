// R1a/b/c (17-18 Dec 2026) took the pre-rename routes away with no alias, and
// production still called them: 6-19 Dec, about 62% of its /v1 requests (the
// CLI before 75, cloudhost's Agent). For 30 days every operation that existed
// answers again as an alias of the route that took its place (owner, 19 Dec
// 2026). The proxy rewrites the path, so the new route's own sign-in, scopes
// and version layer answer it; it adds Deprecation and Sunset and logs one
// api.legacy_route line per call (server/api-limits.ts). Past the sunset the
// old path is a 404 naming its new one. The sunset is the console setting
// api.legacy_sunset, set on the deploy day (30 days ahead): unset, the
// aliases answer with no Sunset header and no end. R2's sender URLs
// (/v1/hooks/<t>/<p>/<f>, /v1/inbox, /v1/events, old /a2a) stay gone.

import { LIBRARY_KINDS } from "@/lib/library";
import { setting } from "@/platform/settings";
import type { Deprecation } from "./api-version.ts";
import { accountRouteRemovals, organizationRouteRemovals, projectRouteRemovals, shelfRouteRemovals } from "./v1-path.ts";

export const LEGACY_ALIAS_DEPRECATED_AT = "2026-12-20";
/** What production answered the old routes with (v2026.12.15.3): a caller
 *  that sends no Foldrun-Version and has no pin keeps those shapes. */
export const LEGACY_ALIAS_VERSION = "2026-12-14";
export const LEGACY_ALIAS_LINK = "https://docs.foldrun.io/api";

export interface LegacyAlias {
  /** The old operation as people read it: `GET /v1/workspaces/<workspace>/runs`. */
  route: string;
  /** The operation that answers it: `GET /v1/projects/<workspace>/runs`. */
  target: string;
  /** The old path as a log line's route: `/v1/workspaces/{workspace}/runs`. */
  template: string;
  /** This request's path on the new route. */
  to: string;
}

/** The new path for an old one, or null when it is not an R1 path. */
export function legacyTarget(pathname: string): string | null {
  if (pathname === "/v1/account") return "/v1/organization/defaults";
  if (pathname === "/v1/cli/team") return "/v1/cli/organization";
  const m = /^\/v1\/(workspaces|account|team|library|hooks|knowledge|memory|tools)(\/.*)?$/.exec(pathname);
  if (!m) return null;
  const rest = m[2] ?? "";
  if (m[1] === "workspaces") return "/v1/projects" + rest;
  if (m[1] === "account" || m[1] === "team" || m[1] === "library") return "/v1/organization" + rest;
  return `/v1/organization/${m[1]}${rest}`;
}

const readable = (template: string) => template.replace(/\{(\w+)\}/g, "<$1>");

function pattern(template: string): RegExp {
  const body = template.split("/").map((seg) => {
    if (seg === "{kind}") return `(?:${LIBRARY_KINDS.join("|")})`;
    if (/^\{\w+\}$/.test(seg)) return "[^/]+";
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return new RegExp(`^${body}$`);
}

/** Every R1 operation that has an alias: the frozen removal lists, never R2's. */
export const LEGACY_OPERATIONS: readonly { method: string; path: string }[] =
  [...projectRouteRemovals, ...accountRouteRemovals, ...organizationRouteRemovals, ...shelfRouteRemovals]
    .map(({ method, path }) => ({ method, path }));

const TABLE = LEGACY_OPERATIONS.map((op) => ({ ...op, re: pattern(op.path) }));

/** The alias this request takes, or null. */
export function legacyAlias(method: string, pathname: string): LegacyAlias | null {
  const verb = method.toUpperCase();
  const op = TABLE.find((o) => o.method === verb && o.re.test(pathname));
  const to = op ? legacyTarget(pathname) : null;
  if (!op || !to) return null;
  return { route: `${verb} ${readable(op.path)}`, target: `${verb} ${readable(legacyTarget(op.path) ?? op.path)}`, template: op.path, to };
}

/** The path a request's route answers for. The proxy's rewrite leaves the old
 *  URL on the request, so an alias reads as its new path: every check that
 *  matches /v1/projects/<name> (a key's projects, an app's scope) and the
 *  version layer see what the route serves. */
export function routedPath(req: { method: string; url: string }): string {
  const path = new URL(req.url).pathname;
  return legacyAlias(req.method, path)?.to ?? path;
}

/** The day the aliases stop answering (YYYY-MM-DD, UTC), or null while
 *  the operator has not set one. */
export function legacySunset(): string | null {
  const v = setting("api.legacy_sunset");
  return typeof v === "string" && v ? v : null;
}

/** The aliases as deprecations, for API keys → API's dates beside their use. Not in
 *  DEPRECATIONS: What's new and the spec would list every operation. */
export function legacyDeprecations(sunsetAt = legacySunset()): Deprecation[] {
  return TABLE.map((op) => ({
    method: op.method,
    path: op.re,
    route: `${op.method} ${readable(op.path)}`,
    deprecatedAt: LEGACY_ALIAS_DEPRECATED_AT,
    ...(sunsetAt ? { sunsetAt } : {}),
    link: LEGACY_ALIAS_LINK,
    movedTo: `${op.method} ${readable(legacyTarget(op.path) ?? op.path)}`,
  }));
}

/** Whether the aliases still answer on `day` (YYYY-MM-DD, UTC). */
export function legacyAliasOpen(day = new Date().toISOString().slice(0, 10), sunsetAt = legacySunset()): boolean {
  return !sunsetAt || day < sunsetAt;
}
