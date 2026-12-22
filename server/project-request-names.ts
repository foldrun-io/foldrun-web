// Requests say project, as answers do since Foldrun-Version 2026-12-27
// (server/project-response-names.ts). The routes still read the names they
// always read (`workspace`, `workspaces`, `allWorkspaces`): this turns a
// request's new names into those, once, before any route reads it, so every
// route takes both spellings without each one learning the new name.
//
// Only Foldrun's own request fields: the top level of a JSON body and the
// query string. A payload nested in a body (a hook test's `event`, a tool
// test's `args`, a flow's `inputs`) is the caller's data and is never
// touched, and the doors that carry someone else's bodies (inbound
// deliveries, repo webhooks, A2A, MCP, /v1/messages) are left alone.
// Sending both spellings of one field is refused, as the routes that read
// both already refused it. The old names stay readable for the same 30 days
// as the old routes (api.legacy_sunset); owner, 22 Dec 2026.
export const PROJECT_REQUEST_NAMES: readonly (readonly [string, string])[] = [
  ["project", "workspace"],
  ["projects", "workspaces"],
  ["allProjects", "allWorkspaces"],
];

/** Paths whose query and body belong to someone else's protocol. */
const FOREIGN = /^\/v1\/(?:inbound(?:\/|$)|repos\/webhooks(?:\/|$)|a2a(?:\/|$)|mcp\/?$|messages(?:\/|$)|hooks\/)/;

export function foreignRequestPath(pathname: string): boolean {
  return FOREIGN.test(pathname);
}

function both(next: string, old: string): string {
  return `send only one of ${next} and ${old}: ${old} is the older name of ${next}`;
}

/** The body's top-level new names moved to the names routes read, in place.
 *  Anything but a plain object is left as it came. Returns a refusal
 *  message when both spellings of one name are sent (the caller answers 400). */
export function projectRequestBody(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const o = body as Record<string, unknown>;
  for (const [next, old] of PROJECT_REQUEST_NAMES) {
    if (!Object.prototype.hasOwnProperty.call(o, next)) continue;
    if (Object.prototype.hasOwnProperty.call(o, old)) return both(next, old);
    o[old] = o[next];
    delete o[next];
  }
  return null;
}

/** The query string's new names moved to the names routes read, in place.
 *  Returns a refusal message when both spellings of one name are sent. */
export function projectRequestQuery(params: URLSearchParams): { changed: boolean; refusal?: string } {
  let changed = false;
  for (const [next, old] of PROJECT_REQUEST_NAMES) {
    if (!params.has(next)) continue;
    if (params.has(old)) return { changed, refusal: both(next, old) };
    for (const v of params.getAll(next)) params.append(old, v);
    params.delete(next);
    changed = true;
  }
  return { changed };
}
