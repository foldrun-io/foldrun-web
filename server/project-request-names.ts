// Requests say project, as answers do since Foldrun-Version 2026-12-27
// (server/project-response-names.ts). The routes still read the names they
// always read (`workspace`, `workspaces`, `allWorkspaces`, `ifWorkspaces`):
// this turns a request's new names into those, once, before any route reads
// it, so no route has to learn the new name.
//
// From Foldrun-Version 2026-12-29 (PROJECT_REQUEST_VERSION) the documented
// names are the new ones. The old names stay readable on every pin for the
// same 30 days as the old routes (owner, 22 Dec 2026): until the console's
// api.legacy_sunset has passed (server/legacy-routes.ts), a request that
// uses one is answered, with the Deprecation, Sunset and Link headers the
// old routes carry. Past the sunset an old name is a 400 that names the new
// one, on every pin, as an old route is a 404 on every pin then. Unset, the
// sunset has no end and old names stay readable. Sending both spellings of
// one field is a 400 on every pin, always.
//
// Only Foldrun's own request fields: the top level of a JSON body, the few
// nested places PROJECT_REQUEST_NESTED names, and the query string. Any
// other payload nested in a body (a hook test's `event`, a tool test's
// `args`, a flow's `inputs`) is the caller's data and is never touched, and
// the doors that carry someone else's bodies (inbound deliveries, repo
// webhooks, A2A, MCP, /v1/messages) are left alone.

/** The version from which requests take only the new names. */
export const PROJECT_REQUEST_VERSION = "2026-12-29";

/** [new name, old name]. */
export const PROJECT_REQUEST_NAMES: readonly (readonly [string, string])[] = [
  ["project", "workspace"],
  ["projects", "workspaces"],
  ["allProjects", "allWorkspaces"],
  ["ifProjects", "ifWorkspaces"],
];

/** Objects inside a body that are Foldrun's own request fields too: their
 *  names follow the same rule as the top level. `[]` is each element of a list. */
export const PROJECT_REQUEST_NESTED: readonly { method: string; path: RegExp; at: string }[] = [
  { method: "PATCH", path: /^\/v1\/me\/onboarding$/, at: "checklist" },
  { method: "PATCH", path: /^\/v1\/me\/notifications$/, at: "preferences[]" },
  { method: "POST", path: /^\/v1\/mcp\/oauth\/authorize$/, at: "shown" },
];

/** Paths whose query and body belong to someone else's protocol. */
const FOREIGN = /^\/v1\/(?:inbound(?:\/|$)|repos\/webhooks(?:\/|$)|a2a(?:\/|$)|mcp\/?$|messages(?:\/|$)|hooks\/)/;

export function foreignRequestPath(pathname: string): boolean {
  return FOREIGN.test(pathname);
}

function both(next: string, old: string): string {
  return `send only one of ${next} and ${old}: ${old} is the older name of ${next}`;
}

function renamed(next: string, old: string, sunset: string): string {
  return `${old} is now ${next} (Foldrun-Version ${PROJECT_REQUEST_VERSION}); the old name was read until ${sunset}: send ${next}`;
}

/** How one request treats the old names. `refusedSince`: the sunset that
 *  has passed (old names are a 400), or null while they are still read.
 *  `seen`: the old names it used, collected for the deprecation headers. */
export interface OldNames {
  refusedSince?: string | null;
  seen?: string[];
}

/** One object's new names moved to the names routes read, in place.
 *  Returns the refusal message (the caller answers 400), or null. */
export function projectRequestBody(body: unknown, old_: OldNames = {}): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const o = body as Record<string, unknown>;
  for (const [next, old] of PROJECT_REQUEST_NAMES) {
    const hasOld = Object.prototype.hasOwnProperty.call(o, old);
    if (!Object.prototype.hasOwnProperty.call(o, next)) {
      if (hasOld && old_.refusedSince) return renamed(next, old, old_.refusedSince);
      if (hasOld) old_.seen?.push(old);
      continue;
    }
    if (hasOld) return both(next, old);
    o[old] = o[next];
    delete o[next];
  }
  return null;
}

/** A whole request body for `method path`: its top level and the nested
 *  places that route names. Returns the first refusal, or null. */
export function projectRequestNames(method: string, path: string, body: unknown, old_: OldNames = {}): string | null {
  const top = projectRequestBody(body, old_);
  if (top) return top;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  for (const n of PROJECT_REQUEST_NESTED) {
    if (n.method !== method || !n.path.test(path)) continue;
    const each = n.at.endsWith("[]");
    const inner = (body as Record<string, unknown>)[each ? n.at.slice(0, -2) : n.at];
    for (const item of each ? (Array.isArray(inner) ? inner : []) : [inner]) {
      const refusal = projectRequestBody(item, old_);
      if (refusal) return `${n.at}: ${refusal}`;
    }
  }
  return null;
}

/** A query string's project names: both spellings of one name (always),
 *  or an old name past the sunset. The refusal (a 400), or null; an old name
 *  still read goes into `seen`. */
export function projectQueryRefusal(params: URLSearchParams, old_: OldNames = {}): string | null {
  for (const [next, old] of PROJECT_REQUEST_NAMES) {
    if (params.has(next) && params.has(old)) return both(next, old);
    if (params.has(old) && old_.refusedSince) return renamed(next, old, old_.refusedSince);
    if (params.has(old)) old_.seen?.push(old);
  }
  return null;
}

/** The project a query string names: `?project=`, or the older `?workspace=`.
 *  Routes read it through projectQuery (server/body.ts), which marks the
 *  old name deprecated (or refuses it past the sunset) first; this plain reader is for the
 *  platform's own bookkeeping (idempotency, freshness), which only needs the
 *  name. Read in the route, because the proxy cannot change the URL a route
 *  handler sees (a rewrite keeps the original, server/legacy-routes.ts). */
export function projectQueryParam(params: URLSearchParams): string | null {
  return params.get("project") ?? params.get("workspace");
}
