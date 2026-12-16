// The authorization matrix, as data: for every API route and method, who may
// call it, from the documented design — foldrun-docs api.md, the role
// standard (platform permissions.ts: viewer reads, editor works, admin runs
// the account, owner pays), and the guard each handler calls (requireTenant /
// requireCaller = any signed-in role; requirePermission(action); requirePerson
// = a signed-in person, not a hand-made key; requireSession / requireOwner =
// the cookie; requireAccountWide = no workspace limit). authz-matrix.test.ts
// turns each row into one expected status per kind of caller, and fails when a
// route in app/v1 has no row, so a new route cannot slip in unclassified.
//
// A row is  [METHOD, path, spec, extras?]. The spec is words:
//   viewer | editor | admin | owner   the least role (default viewer = any signed-in caller)
//   none      no credential needed (a public or sign-in route)
//   token     a link token in the URL is the credential; without a valid one, refused
//   hosted    exists only on the hosted edition: 404 to everyone on a self-hosted one (the rest of the spec applies on the hosted one)
//   gone      answers 410 to everyone
//   wide      shared by every workspace: a caller limited to some workspaces is refused
//   person    a signed-in person; a key made by hand is refused (after the role check)
//   session   the session cookie alone; any key is refused
//   ownerOnly the session of the account owner; any key is refused
//   keyOnly   an API key alone (a session is refused)
// A workspace route (/v1/workspaces/{workspace}/…) is refused to a caller
// limited to other workspaces without being said.
// extras: q (query string), body, params (override), ok (statuses a caller
// that is let in may get), anon (what no credential gets, when not 401).

import { A, IDS, SHARE } from "./authz-matrix-fixture.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export interface Extras {
  q?: string;
  body?: unknown;
  params?: Record<string, string>;
  ok?: number[];
  anon?: number;
}
export type Row = [Method, string, string, Extras?];

/** What a write that is let in may answer when the body is empty or invalid (the matrix never sends a valid destructive one). */
export const WRITE_OK = [200, 201, 202, 204, 400, 404, 409, 411, 413, 415, 422, 423, 502];

export const TABLE: Row[] = [
  // ---- the account --------------------------------------------------------
  ["GET", "/v1/account", "viewer"],
  ["PATCH", "/v1/account", "admin wide"],
  ["GET", "/v1/account/agents-md", "viewer wide"],
  ["PUT", "/v1/account/agents-md", "admin wide"],
  ["GET", "/v1/account/api", "viewer"],
  ["PATCH", "/v1/account/api", "admin wide"],
  ["GET", "/v1/account/backups", "viewer"],
  ["GET", "/v1/account/backups/requests", "viewer"],
  ["POST", "/v1/account/backups/requests", "admin"],
  ["POST", "/v1/account/close", "hosted owner ownerOnly"],
  ["GET", "/v1/account/export", "owner"],
  ["GET", "/v1/account/flags", "viewer"],
  ["GET", "/v1/account/limits", "viewer"],
  ["GET", "/v1/account/connections", "viewer"],
  ["GET", "/v1/account/ways-in", "viewer"],
  ["GET", "/v1/account/jobs", "viewer"],
  ["GET", "/v1/account/beta", "viewer"],
  ["PUT", "/v1/account/beta", "admin wide"],
  ["GET", "/v1/account/model", "viewer"],
  ["PUT", "/v1/account/model", "admin wide"],
  ["DELETE", "/v1/account/model", "admin wide"],
  ["GET", "/v1/account/pause", "viewer"],
  ["POST", "/v1/account/pause", "admin wide"],
  ["DELETE", "/v1/account/pause", "admin wide"],
  ["GET", "/v1/account/providers", "viewer"],
  ["POST", "/v1/account/providers", "editor wide"],
  ["POST", "/v1/account/telemetry/test", "admin wide"],
  ["GET", "/v1/approvals", "viewer"],
  ["GET", "/v1/assistant/conversations", "viewer"],
  ["GET", "/v1/assistant/conversations/{id}", "viewer", { ok: [404] }],
  ["DELETE", "/v1/assistant/conversations/{id}", "viewer", { ok: [404] }],
  ["GET", "/v1/audit", "admin wide"],
  ["GET", "/v1/changelog", "viewer"],
  ["GET", "/v1/customers", "viewer wide"],
  ["PATCH", "/v1/customers", "admin wide"],
  ["PUT", "/v1/customers/{customer}/block", "admin wide"],
  ["DELETE", "/v1/customers/{customer}/block", "admin wide"],
  ["GET", "/v1/customers/usage", "viewer wide"],
  // Plan limits slice 1b: the end customers the plan counts — an admin's over every project alone (list, add, forget).
  ["GET", "/v1/customers/tracked", "admin wide"],
  ["POST", "/v1/customers/tracked", "admin wide", { body: { customers: ["c-matrix"] } }],
  ["POST", "/v1/customers/tracked/forget", "admin wide", { body: { customers: ["c-matrix"] } }],
  // FOL-683: the account's webhook subscriptions — the account's wiring, read and changed by an admin over every workspace.
  ["GET", "/v1/webhooks", "admin wide"],
  ["POST", "/v1/webhooks", "admin wide"],
  ["GET", "/v1/webhooks/{id}", "admin wide", { ok: [200, 404] }],
  ["PATCH", "/v1/webhooks/{id}", "admin wide"],
  ["DELETE", "/v1/webhooks/{id}", "admin wide"],
  ["POST", "/v1/webhooks/{id}/test", "admin wide"],
  ["GET", "/v1/webhooks/{id}/deliveries", "admin wide", { ok: [200, 404] }],
  ["POST", "/v1/webhooks/{id}/deliveries/{delivery}/redeliver", "admin wide"],
  ["GET", "/v1/identity", "viewer"],
  ["GET", "/v1/insights", "viewer"],
  ["GET", "/v1/issues", "viewer"],
  ["GET", "/v1/issues/{id}", "viewer", { ok: [404] }],
  ["POST", "/v1/issues/{id}", "editor"],
  ["GET", "/v1/observe", "viewer"],
  ["GET", "/v1/schedule", "viewer"],
  ["POST", "/v1/schedule", "admin wide"],
  ["GET", "/v1/account/search", "viewer", { q: "q=canary" }],
  ["GET", "/v1/account/usage", "viewer"],
  ["GET", "/v1/account/usage/budget", "viewer"],
  ["GET", "/v1/account/usage/compute", "viewer"],
  ["GET", "/v1/account/usage/history", "viewer"],
  ["GET", "/v1/account/usage/calls", "viewer wide", { q: "ids=mu_0123456789abcdef01", ok: [200] }],
  ["GET", "/v1/account/usage/members", "viewer"],
  ["GET", "/v1/account/diagnostics", "viewer wide"],
  ["GET", "/v1/account/diagnostics/calls", "viewer wide"],
  ["GET", "/v1/account/diagnostics/trace", "admin wide"],
  ["POST", "/v1/account/diagnostics/trace", "admin wide"],
  ["DELETE", "/v1/account/diagnostics/trace", "admin wide"],
  ["GET", "/v1/account/usage/rates", "viewer"],
  ["GET", "/v1/me", "viewer"],
  ["GET", "/v1/feedback", "viewer"],
  ["POST", "/v1/feedback", "viewer"],
  ["GET", "/v1/me/inbox", "viewer"],
  ["POST", "/v1/me/inbox", "viewer"],
  ["GET", "/v1/me/invites", "viewer person"],
  // FOL-688: the shared sessions a person can reach, in every team they are in.
  ["GET", "/v1/me/shared", "viewer person"],
  ["POST", "/v1/me/invites/{id}", "viewer person", { ok: [400] }],
  ["GET", "/v1/me/notifications", "viewer"],
  ["PATCH", "/v1/me/notifications", "viewer"],
  ["GET", "/v1/me/onboarding", "viewer"],
  ["PATCH", "/v1/me/onboarding", "session"],
  ["GET", "/v1/me/preferences", "viewer"],
  ["PATCH", "/v1/me/preferences", "viewer"],
  ["POST", "/v1/extract", "editor", { ok: [200, 202, 400, 404, 411, 413, 415, 422, 501, 503] }],
  // The Files API (Anthropic's shape) on a project's storage: the project is
  // the key's own or anthropic-workspace-id's, so a team-wide caller with no
  // header may get 400 naming it.
  ["GET", "/v1/files", "viewer", { ok: [200, 400, 404] }],
  ["POST", "/v1/files", "editor"],
  ["GET", "/v1/files/{id}", "viewer", { params: { id: "file_aaaaaaaaaaaaaaaaaaaaaaaa" }, ok: [200, 400, 404] }],
  ["DELETE", "/v1/files/{id}", "editor", { params: { id: "file_aaaaaaaaaaaaaaaaaaaaaaaa" } }],
  ["GET", "/v1/files/{id}/content", "viewer", { params: { id: "file_aaaaaaaaaaaaaaaaaaaaaaaa" }, ok: [200, 400, 404] }],
  ["GET", "/v1/extract/{id}", "viewer", { ok: [404] }],
  ["GET", "/v1/library/{kind}", "viewer wide", { params: { kind: "knowledge" } }],
  ["POST", "/v1/library/{kind}", "admin wide", { params: { kind: "knowledge" } }],
  ["PUT", "/v1/library/{kind}", "admin wide", { params: { kind: "knowledge" } }],
  ["DELETE", "/v1/library/{kind}", "admin wide", { params: { kind: "knowledge" } }],
  // A library file's versions: the same reading as GET /v1/library/{kind}, so the same row and the same known gap.
  ["GET", "/v1/library/{kind}/history", "viewer wide", { params: { kind: "knowledge" } }],
  ["GET", "/v1/library/gallery", "viewer"],
  ["POST", "/v1/library/gallery", "admin wide"],
  // Import one skill into the library (server/skill-import.ts): a library write, so the same rule as POST /v1/library/{kind}.
  ["POST", "/v1/library/skills/import", "admin wide"],
  ["GET", "/v1/avatars/{kind}/{id}", "viewer", { params: { kind: "account", id: A.tenant }, ok: [200, 404] }],
  ["PUT", "/v1/avatars/{kind}/{id}", "admin wide", { params: { kind: "account", id: A.tenant } }],
  ["DELETE", "/v1/avatars/{kind}/{id}", "admin wide", { params: { kind: "account", id: A.tenant } }],

  // ---- keys, team, sign-in ---------------------------------------------------
  ["GET", "/v1/keys", "admin"],
  ["POST", "/v1/keys", "admin"],
  ["DELETE", "/v1/keys", "admin", { body: { id: "no-such-key" } }],
  ["PATCH", "/v1/keys/{id}", "admin wide", { params: { id: "no-such-key" } }],
  ["DELETE", "/v1/keys/{id}", "admin", { params: { id: "no-such-key" } }],
  ["POST", "/v1/keys/{id}/rotate", "admin", { params: { id: "no-such-key" } }],
  ["GET", "/v1/team", "viewer"],
  ["POST", "/v1/team", "admin person"],
  ["GET", "/v1/team/invites", "admin"],
  ["DELETE", "/v1/team/invites/{id}", "admin", { ok: [404] }],
  ["POST", "/v1/team/invites/{id}/resend", "admin person", { ok: [404] }],
  ["POST", "/v1/team/invites/{id}/link", "admin person", { ok: [404] }],
  ["PATCH", "/v1/team/members/{id}", "admin person", { ok: [404, 400] }],
  ["DELETE", "/v1/team/members/{id}", "admin person", { ok: [404, 400] }],
  ["POST", "/v1/team/transfer", "owner person"],
  ["POST", "/v1/auth/email", "session"],
  ["POST", "/v1/auth/forgot", "none", { ok: [200, 400, 429] }],
  ["POST", "/v1/auth/login", "none", { ok: [400, 401, 429] }],
  ["POST", "/v1/auth/login/code", "none", { ok: [200, 400, 404, 429] }],
  ["POST", "/v1/auth/login/code/verify", "none", { ok: [400, 401, 404, 429] }],
  ["POST", "/v1/auth/passkeys/signin/options", "none", { ok: [200, 429] }],
  ["POST", "/v1/auth/passkeys/signin/verify", "none", { ok: [400, 401, 429] }],
  ["GET", "/v1/auth/passkeys", "session"],
  ["POST", "/v1/auth/passkeys", "session"],
  ["POST", "/v1/auth/passkeys/register/options", "session"],
  ["DELETE", "/v1/auth/passkeys/{id}", "session"],
  ["POST", "/v1/auth/logout", "none"],
  ["POST", "/v1/auth/mfa/disable", "session", { ok: [400, 401, 403] }],
  ["POST", "/v1/auth/mfa/enable", "session"],
  ["POST", "/v1/auth/mfa/setup", "session"],
  ["POST", "/v1/auth/mfa/verify", "none", { ok: [400, 401, 429] }],
  ["POST", "/v1/auth/name", "session"],
  // FOL-767: a person's GitHub / GitLab sign-ins — read by them (or their own foldrun login), removed in the browser only.
  ["GET", "/v1/auth/identities", "session"],
  // FOL-767: a team's GitHub / GitLab connections. The callback's credential is its sealed state, the webhook's its signature.
  ["GET", "/v1/repos/connections", "viewer"],
  ["POST", "/v1/repos/connections", "admin person"],
  ["POST", "/v1/repos/connections/confirm", "admin person"],
  ["DELETE", "/v1/repos/connections/{id}", "admin person", { ok: [404] }],
  ["GET", "/v1/repos/connections/{id}/repos", "editor", { ok: [404] }],
  ["GET", "/v1/repos/callback/{provider}", "none", { params: { provider: "github" }, ok: [400], anon: 400 }],
  ["POST", "/v1/repos/webhooks/github", "none", { ok: [401], anon: 401 }],
  ["DELETE", "/v1/auth/identities", "session"],
  ["POST", "/v1/auth/password", "session"],
  ["POST", "/v1/auth/reset", "none", { ok: [400, 401, 429] }],
  ["GET", "/v1/auth/session", "none"],
  // FOL-539: no provider is registered in the matrix's install, so each answers 404 (the list, empty).
  ["GET", "/v1/auth/providers", "none"],
  ["POST", "/v1/auth/providers/{provider}/device", "none", { ok: [404] }],
  ["POST", "/v1/auth/providers/{provider}/device/token", "none", { ok: [404] }],
  // The session moves to another account of its login (FOL-464): the cookie alone.
  ["POST", "/v1/auth/session", "session"],
  ["GET", "/v1/auth/sessions", "session"],
  ["DELETE", "/v1/auth/sessions", "session"],
  ["POST", "/v1/auth/signup", "none", { ok: [400, 403, 429] }],
  ["POST", "/v1/auth/signup/code", "none", { ok: [200, 400, 403, 404, 429] }],
  ["POST", "/v1/auth/signup/code/verify", "none", { ok: [400, 401, 404, 409, 429] }],
  ["GET", "/v1/auth/phone", "session"],
  ["POST", "/v1/auth/phone", "session"],
  ["DELETE", "/v1/auth/phone", "session"],
  ["POST", "/v1/auth/phone/verify", "session"],
  ["POST", "/v1/auth/timezone", "session"],
  ["GET", "/v1/auth/verify", "none", { ok: [303] }],
  // A bad or missing token goes to /login?verify=invalid: a 303 for every caller (FOL-319).
  ["POST", "/v1/auth/verify", "none", { ok: [303] }],
  ["POST", "/v1/auth/verify/resend", "session"],
  ["GET", "/v1/cli/authorize", "none", { ok: [404, 400, 307] }],
  ["POST", "/v1/cli/authorize", "session"],
  ["POST", "/v1/cli/login", "none"],
  ["GET", "/v1/signin/authorize", "none", { ok: [302, 400] }],
  ["POST", "/v1/signin/device", "none"],
  ["GET", "/v1/signin/verify", "none", { ok: [302] }],
  ["POST", "/v1/signin/token", "none", { ok: [200, 400] }],
  ["POST", "/v1/signin/revoke", "none", { ok: [200, 400] }],
  ["GET", "/v1/cli/login/{id}", "none", { ok: [200, 404] }],
  // FOL-689: a person's own `foldrun login` key only — a browser moves teams with the account menu, a key made by hand is not a person.
  ["POST", "/v1/cli/team", "viewer person keyOnly", { ok: [403] }],
  ["POST", "/v1/mcp", "keyOnly", { ok: [200, 202, 400, 404, 405] }],
  ["POST", "/v1/mcp/clients", "admin"],
  ["GET", "/v1/mcp/connections", "viewer"],
  ["GET", "/v1/mcp/connections/{id}", "viewer", { ok: [404] }],
  ["DELETE", "/v1/mcp/connections/{id}", "viewer", { ok: [404] }],
  ["GET", "/v1/mcp/oauth/authorize", "session", { ok: [400, 302, 307] }],
  ["POST", "/v1/mcp/oauth/authorize", "session"],
  ["POST", "/v1/mcp/oauth/register", "none"],
  ["POST", "/v1/mcp/oauth/revoke", "none", { ok: [200, 400, 401] }],
  ["POST", "/v1/mcp/oauth/token", "none", { ok: [400, 401] }],
  ["GET", "/v1/oauth/callback", "none", { ok: [302, 307, 400] }],
  ["GET", "/v1/oauth/client-metadata", "none"],
  ["GET", "/v1/oauth/clients", "viewer"],
  ["POST", "/v1/oauth/clients", "admin wide"],
  ["DELETE", "/v1/oauth/clients", "admin wide"],
  ["GET", "/v1/oauth/connections", "viewer"],
  ["POST", "/v1/oauth/device", "admin"],
  ["POST", "/v1/oauth/device/{id}", "admin"],
  ["POST", "/v1/oauth/discover", "admin"],
  ["POST", "/v1/oauth/handoff/{id}", "admin person", { ok: [404, 400] }],
  ["POST", "/v1/oauth/reconnect", "admin"],
  ["POST", "/v1/oauth/start", "admin"],
  ["GET", "/v1/secrets", "viewer wide"],
  ["PUT", "/v1/secrets", "admin"],
  ["PATCH", "/v1/secrets", "admin"],
  ["DELETE", "/v1/secrets", "admin"],
  ["POST", "/v1/unsubscribe", "none", { ok: [400, 403, 404] }],

  // ---- links whose token is the credential ----------------------------------
  ["GET", "/v1/approve/{tenant}/{workspace}/{runId}", "token", { q: "token=forged" }],
  ["POST", "/v1/approve/{tenant}/{workspace}/{runId}", "token", { q: "token=forged" }],
  ["POST", "/v1/events/{tenant}/{workspace}/{runId}", "token", { q: "token=forged" }],
  ["POST", "/v1/hooks/{tenant}/{workspace}/{flow}", "token", { q: "token=forged" }],
  ["GET", "/v1/hooks/{tenant}/{workspace}/{flow}", "token", { q: "token=forged" }],
  ["POST", "/v1/inbox/{tenant}/{workspace}/{flow}", "token", { q: "token=forged" }],

  // ---- public ---------------------------------------------------------------
  ["GET", "/v1/healthz", "none"],
  ["GET", "/v1/metrics", "token", { ok: [404] }],
  ["GET", "/v1/network/bytes", "none"],
  ["POST", "/v1/network/bytes", "none"],
  ["GET", "/v1/openapi.json", "none"],
  ["GET", "/v1/schemas/{kind}", "none", { params: { kind: "agent" } }],
  ["GET", "/v1/asyncapi.json", "none"],
  ["GET", "/v1/pricing", "none", { ok: [200, 404] }],
  ["GET", "/v1/signup", "none"],
  ["POST", "/v1/signup/waitlist", "none", { ok: [200, 400, 404, 409, 429] }],
  ["GET", "/v1/signup/spots", "none"],
  ["GET", "/v1/signup/waitlist/estimate", "none", { ok: [200, 400, 429] }],
  ["GET", "/v1/status", "none"],
  ["GET", "/v1/status/history", "none"],
  ["GET", "/v1/version", "none"],

  // ---- workspaces -------------------------------------------------------------
  ["GET", "/v1/workspaces", "viewer"],
  ["POST", "/v1/workspaces", "admin"],
  ["GET", "/v1/workspaces/{workspace}", "viewer"],
  ["PATCH", "/v1/workspaces/{workspace}", "admin"],
  ["DELETE", "/v1/workspaces/{workspace}", "admin"],
  ["GET", "/v1/workspaces/{workspace}/a2a", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/agents", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/agents", "editor"],
  ["PATCH", "/v1/workspaces/{workspace}/agents/{agent}", "editor"],
  ["POST", "/v1/workspaces/{workspace}/agents/{agent}/run", "editor"],
  ["GET", "/v1/workspaces/{workspace}/agents/import", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/agents/import", "editor"],
  ["POST", "/v1/workspaces/{workspace}/assets", "editor"],
  ["POST", "/v1/workspaces/{workspace}/assistant", "editor"],
  ["GET", "/v1/workspaces/{workspace}/check", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/deploy", "editor"],
  ["GET", "/v1/workspaces/{workspace}/evals", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/evals", "editor"],
  ["GET", "/v1/workspaces/{workspace}/evals/{evalName}/compare", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/evals/{evalName}/compare", "editor"],
  ["POST", "/v1/workspaces/{workspace}/evals/{evalName}/grade", "editor"],
  ["GET", "/v1/workspaces/{workspace}/evals/{evalName}/grades", "viewer", { ok: [200, 400] }],
  ["POST", "/v1/workspaces/{workspace}/evals/{evalName}/improve", "editor"],
  ["GET", "/v1/workspaces/{workspace}/evals/{evalName}/run", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/evals/{evalName}/run", "editor"],
  ["GET", "/v1/workspaces/{workspace}/evals/trends", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/export", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/flows", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/flows", "editor"],
  ["PATCH", "/v1/workspaces/{workspace}/flows/{flow}", "editor"],
  ["POST", "/v1/workspaces/{workspace}/flows/{flow}/filter", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/flows/{flow}/run", "editor"],
  ["POST", "/v1/workspaces/{workspace}/flows/draft", "editor"],
  ["PATCH", "/v1/workspaces/{workspace}/flows/draft", "editor"],
  ["DELETE", "/v1/workspaces/{workspace}/flows/draft", "gone"],
  ["GET", "/v1/workspaces/{workspace}/history", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/hooks", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/hooks/{flow}", "admin"],
  ["POST", "/v1/workspaces/{workspace}/hooks/{flow}/rotate", "admin"],
  ["POST", "/v1/workspaces/{workspace}/hooks/{flow}/test", "editor"],
  ["POST", "/v1/workspaces/{workspace}/import", "editor"],
  ["GET", "/v1/workspaces/{workspace}/notify/deliveries", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/notify/deliveries/{id}/redeliver", "editor", { ok: [404] }],
  ["POST", "/v1/workspaces/{workspace}/notify/test", "editor"],
  ["GET", "/v1/workspaces/{workspace}/observe", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/pause", "viewer"],
  // FOL-767: a project's linked repository.
  ["GET", "/v1/workspaces/{workspace}/repo", "viewer"],
  ["PUT", "/v1/workspaces/{workspace}/repo", "editor"],
  ["DELETE", "/v1/workspaces/{workspace}/repo", "editor"],
  ["POST", "/v1/workspaces/{workspace}/pause", "admin"],
  ["DELETE", "/v1/workspaces/{workspace}/pause", "admin"],
  ["GET", "/v1/workspaces/{workspace}/proposals", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/proposals/{id}", "viewer", { ok: [400, 404] }],
  ["POST", "/v1/workspaces/{workspace}/proposals/{id}", "editor"],
  ["POST", "/v1/workspaces/{workspace}/restore", "editor"],
  ["GET", "/v1/workspaces/{workspace}/runs", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/runs/bulk", "editor"],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}", "viewer"],
  ["DELETE", "/v1/workspaces/{workspace}/runs/{runId}", "admin"],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/answer", "editor"],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/approve", "editor"],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/archive", "viewer", { q: "agent=writer&path=report.md" }],
  // editor and above since S1 (a call holds a tool's inputs and outputs); a viewer is refused before any lookup
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/calls/{callId}", "editor", { ok: [404] }],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/compare", "viewer", { ok: [404] }],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/files", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/live", "viewer"],
  // FOL-659: the live view as SSE, as …/live; the matrix's run is over with nothing held, so 204.
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/live/stream", "viewer", { ok: [200, 204] }],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/message", "editor"],
  // Session messages: Postgres only — 503 where the matrix runs without one.
  ["GET", "/v1/workspaces/{workspace}/sessions", "viewer"],
  ["PATCH", "/v1/workspaces/{workspace}/sessions/{context}", "editor", { ok: [200, 400] }],
  ["POST", "/v1/workspaces/{workspace}/sessions/{context}/messages/take", "editor", { ok: [200, 400, 503] }],
  ["GET", "/v1/workspaces/{workspace}/sessions/{context}/messages", "viewer", { ok: [200, 503] }],
  // FOL-550: the project's shared coding agent — a person (a browser session or their own `foldrun login`), never a hand-made key.
  // In/Out S2: a project's service accounts — a person who manages the project (workspace:manage = admin).
  ["GET", "/v1/workspaces/{workspace}/service-accounts", "admin person"],
  ["POST", "/v1/workspaces/{workspace}/service-accounts", "admin person", { ok: WRITE_OK }],
  ["PATCH", "/v1/workspaces/{workspace}/service-accounts/{id}", "admin person", { ok: WRITE_OK }],
  ["DELETE", "/v1/workspaces/{workspace}/service-accounts/{id}", "admin person", { ok: WRITE_OK }],
  ["GET", "/v1/workspaces/{workspace}/shared-agent", "viewer person", { ok: [200, 503] }],
  ["POST", "/v1/workspaces/{workspace}/shared-agent", "editor person", { ok: [...WRITE_OK, 503] }],
  ["GET", "/v1/workspaces/{workspace}/shared-agent/revision", "viewer person", { ok: [200, 404, 410, 503] }],
  ["POST", "/v1/workspaces/{workspace}/shared-agent/revision", "editor person", { ok: [...WRITE_OK, 503] }],
  ["POST", "/v1/workspaces/{workspace}/shared-agent/stop", "editor person", { ok: [...WRITE_OK, 403, 503] }],
  // FOL-688: a look at the shared session, or entering it (join): any member, a person only.
  ["POST", "/v1/workspaces/{workspace}/shared-agent/seen", "viewer person", { ok: [...WRITE_OK, 503] }],
  // FOL-690: the shared session live (SSE), as GET …/shared-agent: any member, a person only.
  ["GET", "/v1/workspaces/{workspace}/shared-agent/stream", "viewer person", { ok: [200, 503] }],
  ["GET", "/v1/workspaces/{workspace}/sessions/{context}/owner", "viewer", { ok: [200, 503] }],
  ["POST", "/v1/workspaces/{workspace}/sessions/{context}/owner", "editor", { ok: [200, 201, 403, 503] }],
  // FOL-466: a session's grants are its owner's alone, as the person signed in (403 for anyone else, 409 unregistered).
  ["GET", "/v1/workspaces/{workspace}/sessions/{context}/trust", "viewer", { ok: [200, 403, 409, 503] }],
  ["POST", "/v1/workspaces/{workspace}/sessions/{context}/trust", "editor", { ok: [200, 400, 403, 409, 503] }],
  ["DELETE", "/v1/workspaces/{workspace}/sessions/{context}/trust", "editor", { ok: [200, 400, 403, 409, 503] }],
  ["POST", "/v1/workspaces/{workspace}/sessions/{context}/messages", "editor", { ok: [201, 400, 409, 503] }],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/promote", "editor"],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/rerun", "editor"],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/stop", "editor"],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/stream", "viewer"],
  // FOL-687: the run socket. A plain GET answers 426 (open a WebSocket) to a caller who may; a key or token only, never the cookie.
  ["GET", "/v1/workspaces/{workspace}/socket", "viewer keyOnly", { ok: [426] }],
  ["GET", "/v1/workspaces/{workspace}/runs/{runId}/trace", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/runtimes", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/shares", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/shares", "editor"],
  ["DELETE", "/v1/workspaces/{workspace}/shares", "editor"],
  ["POST", "/v1/workspaces/{workspace}/snapshots", "editor"],
  ["GET", "/v1/workspaces/{workspace}/source", "viewer"],
  ["PUT", "/v1/workspaces/{workspace}/source", "editor"],
  ["PATCH", "/v1/workspaces/{workspace}/source", "editor"],
  ["DELETE", "/v1/workspaces/{workspace}/source", "editor"],
  ["POST", "/v1/workspaces/{workspace}/source/share", "admin wide"],
  ["GET", "/v1/workspaces/{workspace}/storage", "viewer"],
  ["POST", "/v1/workspaces/{workspace}/storage", "editor"],
  ["PUT", "/v1/workspaces/{workspace}/storage", "editor"],
  ["DELETE", "/v1/workspaces/{workspace}/storage", "editor"],
  ["GET", "/v1/workspaces/{workspace}/storage/download", "viewer", { q: "path=public/report.txt", ok: [200, 400, 404] }],
  ["POST", "/v1/workspaces/{workspace}/storage/extract", "editor"],
  ["GET", "/v1/workspaces/{workspace}/storage/preview", "viewer", { q: "path=public/report.txt", ok: [200, 400, 404] }],
  ["POST", "/v1/workspaces/{workspace}/storage/upload-url", "editor"],
  ["POST", "/v1/workspaces/{workspace}/tools/{tool}/test", "editor"],
  ["GET", "/v1/workspaces/{workspace}/triggers", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/vocabulary", "viewer"],
  ["GET", "/v1/workspaces/{workspace}/connections", "viewer"],
];

/** The hosted edition's own routes (private foldrun-admin overlay: wallet, plans, card, partner top-ups, support views). Their rows count only when the files are laid over this tree (`bash foldrun-admin/overlay.sh`) and the run says FOLDRUN_EDITION=hosted; in the public tree they are not there and are skipped. */
export const OVERLAY_ROWS: Row[] = [
  ["GET", "/v1/billing", "hosted viewer"],
  ["POST", "/v1/billing", "hosted owner", { ok: [404] }],
  ["POST", "/v1/billing/card", "hosted owner"],
  ["POST", "/v1/billing/checkout", "hosted owner"],
  ["GET", "/v1/billing/coding-plan", "hosted viewer"],
  ["POST", "/v1/billing/coding-plan", "hosted owner"],
  ["PATCH", "/v1/billing/coding-plan", "hosted owner"],
  ["DELETE", "/v1/billing/coding-plan", "hosted owner"],
  ["GET", "/v1/billing/confirm", "hosted none", { ok: [307, 400, 401, 403, 404, 502] }],
  ["GET", "/v1/billing/details", "hosted viewer wide"],
  ["PUT", "/v1/billing/details", "hosted owner"],
  ["GET", "/v1/billing/invoices", "hosted viewer wide"],
  ["POST", "/v1/billing/partner/plans", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/plans/offer", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/signups", "hosted token", { ok: [400, 401, 403, 404, 429, 503] }],
  ["POST", "/v1/billing/partner/topups", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["GET", "/v1/billing/partner/topups", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["GET", "/v1/billing/partner/topups/{id}", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/topups/{id}/authority", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/topups/{id}/failed", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/topups/{id}/paid", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/partner/topups/quote", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["GET", "/v1/billing/partner/topups/rate", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["POST", "/v1/billing/portal", "hosted owner"],
  ["GET", "/v1/billing/statement", "hosted viewer wide"],
  ["POST", "/v1/billing/stripe", "hosted token", { ok: [400, 401, 403, 404, 503] }],
  ["GET", "/v1/billing/wallet", "hosted viewer"],
  ["PUT", "/v1/billing/wallet", "hosted owner"],
  // A support view enters on the operator console's one-minute signed ticket, from this app's own page only.
  ["POST", "/v1/support/enter", "hosted token", { ok: [400, 401, 403, 404, 409] }],
  ["POST", "/v1/support/exit", "hosted none", { ok: [200, 400, 401, 403, 404] }],
];

/** Routes in the generated route list that this public tree has no handler for: the hosted edition's wallet, plans and partner top-ups live in the private foldrun-admin overlay and are laid over this tree at build time. */
export const OVERLAY_ONLY = /^\/v1\/billing(\/|$)/;

/** Routes another change is rewriting right now (the 14 Nov batches): classified here as "does not leak another account's data" and asserted for nothing else. */
export const IN_FLUX = new Set(["GET /v1/version", "GET /v1/healthz"]);

/** Known gaps: a cell that is wrong by the design above and has not been fixed — each with why, so it is never silent. Keyed `METHOD path as caller`. */
export const KNOWN_GAPS: Record<string, string> = {
  // INFO. The library is what every workspace inherits, so a caller limited to one workspace already uses it from there; only its writes (and the account's AGENTS.md, read and write) are account-wide. Product call: close the read too, or document it.
  "GET /v1/library/{kind} as scopedKey": "library read is open to a workspace-limited caller",
  "GET /v1/library/{kind} as scopedSession": "library read is open to a workspace-limited caller",
  "GET /v1/library/{kind}/history as scopedKey": "library read is open to a workspace-limited caller (its versions, as the read)",
  "GET /v1/library/{kind}/history as scopedSession": "library read is open to a workspace-limited caller (its versions, as the read)",
};

/**
 * The same routes again, this time with a REAL, destructive request aimed at
 * A's real things — A's run, A's key ids, A's members, A's secret, A's share
 * token. Whoever the design refuses must leave A exactly as it was; whoever it
 * lets in (A's own roles) really does it, and the harness puts A back after.
 * The spec is the base row's.
 */
export const REAL_WRITES: Row[] = [
  ["PUT", "/v1/workspaces/{workspace}/source", "editor", { body: { path: "AGENTS.md", content: "---\nname: desk\n---\nHIJACKED\n" } }],
  ["PATCH", "/v1/workspaces/{workspace}/source", "editor", { body: { from: "knowledge/notes.md", to: "knowledge/moved.md" } }],
  ["DELETE", "/v1/workspaces/{workspace}/source", "editor", { body: { path: "knowledge/notes.md" } }],
  ["POST", "/v1/workspaces/{workspace}/deploy", "editor", { body: { files: [{ path: "AGENTS.md", content: "---\nname: desk\n---\nHIJACKED\n" }] } }],
  ["POST", "/v1/workspaces/{workspace}/restore", "editor", { body: { to: "1 hour ago", confirm: "desk" } }],
  ["DELETE", "/v1/workspaces/{workspace}/storage", "editor", { q: "path=public/report.txt" }],
  ["POST", "/v1/workspaces/{workspace}/shares", "editor", { body: { path: "storage/public/report.txt" } }],
  ["DELETE", "/v1/workspaces/{workspace}/shares", "editor", { body: { token: SHARE.token, id: SHARE.token.slice(0, 8) }, q: `token=${SHARE.token}` }],
  ["DELETE", "/v1/workspaces/{workspace}/runs/{runId}", "admin"],
  // Run ids in a body: B's own `desk` takes A's run id and must touch nothing of A's.
  ["POST", "/v1/workspaces/{workspace}/runs/bulk", "admin", { body: { action: "delete", runIds: [A.run] } }],
  ["POST", "/v1/workspaces/{workspace}/runs/bulk", "editor", { body: { action: "stop", runIds: [A.run] } }],
  ["POST", "/v1/workspaces/{workspace}/runs/bulk", "editor", { body: { action: "rerun", runIds: [A.run] } }],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/stop", "editor"],
  ["POST", "/v1/workspaces/{workspace}/runs/{runId}/rerun", "editor", { body: { confirm: true } }],
  ["PATCH", "/v1/workspaces/{workspace}", "admin", { body: { name: "renamed-by-attacker" } }],
  ["DELETE", "/v1/workspaces/{workspace}", "admin"],
  ["POST", "/v1/workspaces/{workspace}/pause", "admin", { body: { reason: "attacker" } }],
  ["POST", "/v1/workspaces/{workspace}/hooks/{flow}/rotate", "admin"],
  ["PUT", "/v1/secrets", "admin", { body: { name: "EVIL_TOKEN", value: "evil", workspace: "desk" } }],
  ["DELETE", "/v1/secrets", "admin", { body: { name: A.secretName, workspace: "desk" }, q: `name=${A.secretName}&workspace=desk` }],
  ["DELETE", "/v1/keys", "admin", { body: { id: IDS.keyAdmin } }],
  ["POST", "/v1/keys/{id}/rotate", "admin", { params: { id: IDS.keyViewer }, body: { grace: 0 } }],
  ["DELETE", "/v1/keys/{id}", "admin", { params: { id: IDS.keyViewer } }],
  ["PATCH", "/v1/keys/{id}", "admin wide", { params: { id: IDS.keyViewer }, body: { label: "taken", role: "admin" } }],
  ["POST", "/v1/keys", "admin", { body: { label: "minted-by-attacker", role: "admin" } }],
  ["PATCH", "/v1/team/members/{id}", "admin person", { params: { id: IDS.viewer }, body: { role: "admin" } }],
  ["PATCH", "/v1/team/members/{id}", "admin person", { params: { id: IDS.owner }, body: { role: "viewer" } }],
  ["DELETE", "/v1/team/members/{id}", "admin person", { params: { id: IDS.editor } }],
  ["DELETE", "/v1/team/members/{id}", "admin person", { params: { id: IDS.owner } }],
  ["POST", "/v1/team/transfer", "owner person", { body: { to: IDS.viewer, password: A.password } }],
  ["POST", "/v1/team", "admin person", { body: { email: "planted@attacker.test", role: "admin" } }],
  ["PATCH", "/v1/account", "admin wide", { body: { timezone: "Pacific/Auckland" } }],
  ["PUT", "/v1/account/agents-md", "admin wide", { body: { content: "---\nname: acct\n---\nHIJACKED\n" } }],
  ["PUT", "/v1/library/{kind}", "admin wide", { params: { kind: "knowledge" }, body: { path: "shared.md", content: "HIJACKED" } }],
  ["DELETE", "/v1/library/{kind}", "admin wide", { params: { kind: "knowledge" }, body: { path: "shared.md" } }],
  ["POST", "/v1/account/pause", "admin wide", { body: { reason: "attacker" } }],
  ["POST", "/v1/account/diagnostics/trace", "admin wide", { body: { minutes: 5 } }],
];
