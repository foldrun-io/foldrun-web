// FOL-682 (integrations plan I5): what an OAuth app's token may open on the
// REST API, and nothing else.
//
// An app a person connected (server/mcp-oauth.ts, resource `<issuer>/v1`)
// holds scopes, each per area and each with the least role it needs (platform
// permissions.ts). Its token opens a route only when this table names the
// route's method and path AND the token holds that route's scope; a route
// the table does not name is refused to every app (`not_open_to_apps`), so a
// new route is closed to apps until someone decides it belongs here.
//
// Left out on purpose — a person's own acts, and anything that would let an
// app outlive its connection or reach past it: API keys, the team, sign-in,
// MFA, profile and preferences, sessions, secrets and OAuth connections,
// connected apps and machine clients themselves, billing, the console, the
// audit log, account webhooks, flow webhook tokens, share links, the kill
// switch, creating, renaming or deleting projects, the assistant, tool tests,
// snapshots, deleting runs and bulk run actions, /v1/mcp. Also out: storage
// extract (it reads a stored file and may write one, so it needs both scopes
// and its slow answer polls /v1/extract), and importing an agent from another
// project (the source project is in the body, where the funnel cannot
// recheck it on an idempotent replay).
//
// tests/oauth-app-scopes.test.ts holds every rule to a real route in
// server/openapi-routes.ts, and walks every route the table leaves out.

import type { Role } from "@/platform/permissions.ts";

export const APP_SCOPES = {
  "organization:read": "viewer",
  "project:read": "viewer",
  "runs:read": "viewer",
  "storage:read": "viewer",
  "project:write": "editor",
  "flows:run": "editor",
  "storage:write": "editor",
} as const satisfies Record<string, Role>;

export type AppScope = keyof typeof APP_SCOPES;
export const APP_SCOPE_LIST = Object.keys(APP_SCOPES) as AppScope[];

export function isAppScope(s: string): s is AppScope {
  return Object.prototype.hasOwnProperty.call(APP_SCOPES, s);
}

const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/** May a person holding `role` give (or use) this scope? */
export function roleAllows(role: Role, scope: AppScope): boolean {
  return RANK[role] >= RANK[APP_SCOPES[scope]];
}

/** The highest least-role among these scopes: what a grant holding only them needs, and all it gets. */
export function roleCeiling(scopes: readonly AppScope[]): Role {
  return scopes.some((s) => APP_SCOPES[s] === "editor") ? "editor" : "viewer";
}

/** A scope that changes something (anything above viewer). */
export const writes = (s: AppScope) => APP_SCOPES[s] !== "viewer";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const W = "/v1/projects/[^/]+";
const NAME = "[^/]+";

/** [methods, anchored path pattern, scope]. The first rule that matches decides. */
export const APP_ROUTES: ReadonlyArray<readonly [readonly Method[], RegExp, AppScope]> = [
  // ---- the account, read
  // Not GET /v1/organization/defaults or /v1/organization/jobs: they carry notification URLs,
  // which may hold a credential an app could keep after it is disconnected.
  [["GET"], /^\/v1\/organization\/(api|flags|usage|usage\/(budget|compute|history|rates))$/, "organization:read"],
  [["GET"], /^\/v1\/(approvals|issues|schedule|insights|observe|me|me\/inbox)$/, "organization:read"],
  [["GET"], new RegExp(`^/v1/issues/${NAME}$`), "organization:read"],

  // ---- runs (before the project rules: a run path is a project path too)
  [["GET"], new RegExp(`^${W}/runs(/${NAME}(/(archive|compare|files|live|stream|trace|calls/${NAME}))?)?$`), "runs:read"],
  [["POST"], new RegExp(`^${W}/runs/${NAME}/(answer|approve|message|rerun|stop)$`), "flows:run"],
  // Promoting a run writes its cases into an eval file: a source edit.
  [["POST"], new RegExp(`^${W}/runs/${NAME}/promote$`), "project:write"],
  [["POST"], new RegExp(`^${W}/(flows|agents)/${NAME}/run$`), "flows:run"],
  [["GET"], new RegExp(`^${W}/evals/${NAME}/(run|compare)$`), "runs:read"],
  // The run socket (FOL-687): opening it reads runs; each frame is then the
  // REST route it names, checked against this table on its own (a start or
  // an approve needs flows:run, a get runs:read).
  [["GET"], new RegExp(`^${W}/socket$`), "runs:read"],
  [["POST"], new RegExp(`^${W}/evals/${NAME}/(run|compare|grade|improve)$`), "flows:run"],

  // ---- storage
  [["GET"], new RegExp(`^${W}/storage(/(download|preview))?$`), "storage:read"],
  [["POST", "PUT", "DELETE"], new RegExp(`^${W}/storage$`), "storage:write"],
  [["POST"], new RegExp(`^${W}/storage/upload-url$`), "storage:write"],

  // ---- projects and their source
  [["GET"], /^\/v1\/projects$/, "project:read"],
  [["GET"], new RegExp(`^${W}$`), "project:read"],
  [["GET"], new RegExp(`^${W}/(source|links|flows|agents|agents/import|evals|evals/trends|evals/${NAME}/grades|history|check|vocabulary|triggers|a2a|export|proposals|proposals/${NAME}|observe|runtimes|notify/deliveries)$`), "project:read"],
  [["POST"], new RegExp(`^${W}/flows/${NAME}/filter$`), "project:read"],
  [["GET"], /^\/v1\/organization\/(knowledge|tools|hooks|memory|skills|gallery|library\/links)$/, "project:read"],
  [["PUT", "PATCH", "DELETE"], new RegExp(`^${W}/source$`), "project:write"],
  [["POST"], new RegExp(`^${W}/(deploy|flows|agents|evals|import|assets|restore|proposals/${NAME})$`), "project:write"],
  [["POST", "PATCH", "DELETE"], new RegExp(`^${W}/flows/draft$`), "project:write"],
  [["PATCH"], new RegExp(`^${W}/(flows|agents)/${NAME}$`), "project:write"],
  [["POST", "PUT", "DELETE"], /^\/v1\/organization\/(knowledge|tools|hooks|memory|skills)$/, "project:write"],
];

/** A second scope a request needs because of what its query asks (FOL-682,
 *  Codex): a project check with `online` reaches the network on the
 *  project's behalf, which its route gates as a write. */
export function alsoNeeds(method: string, pathname: string, search: URLSearchParams): AppScope | null {
  const online = search.get("online");
  if (new RegExp(`^${W}/check$`).test(pathname) && (online === "1" || online === "true")) return "project:write";
  return null;
}

/** The scope a request needs, or null when no app may make it. HEAD reads as GET. */
export function scopeForRoute(method: string, pathname: string): AppScope | null {
  const m = (method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase()) as Method;
  // A path with an empty, `.` or `..` segment is never ours to judge: the
  // router would read it otherwise (URL parsing already folds these, but a
  // raw path handed on must not slip a segment past an anchored pattern).
  if (/\/\/|\/\.\.?(\/|$)/.test(pathname)) return null;
  for (const [methods, pattern, scope] of APP_ROUTES) {
    if (methods.includes(m) && pattern.test(pathname)) return scope;
  }
  return null;
}
