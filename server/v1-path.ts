// One URL format (owner, 23 Nov 2026: "a unified format for our URLs", the
// dashboard too): every route of this app is under /v1 — `app/v1/…` — on
// the dashboard's address for its own pages' calls and on the API host
// (`https://api.foldrun.dev/v1/…`) for programs. The path carries the
// generation, v1; the dated `Foldrun-Version` header carries every change
// inside it. There is no /api.
//
// On the API host the gateway answers the model routes below, before this
// app (foldrun-infra public-ingress.yaml), so no route of this app may take
// one of their names: tests/v1-path.test.ts holds that, and the account's
// own usage is `/v1/organization/usage` because `/v1/usage` is one key's spend.

/** The gateway's routes on the API host (exact paths). */
export const V1_MODEL_ROUTES: readonly string[] = [
  "/v1/messages",
  "/v1/messages/count_tokens",
  "/v1/models",
  "/v1/usage",
  "/v1/transcribe",
  "/v1/browse",
  "/v1/review",
  "/v1/docs",
  // One file made and sent back (24 Dec 2026): Claude Code's /slides and /design.
  "/v1/generate",
  // code_execution's REST form (FOL-303; owner, 26 Dec 2026): a command in a sandbox of its own; GET /v1/code_execution/{id} under the prefix below.
  "/v1/code_execution",
];

/** Names under /v1 that belong to the gateway as a whole (anything below
 *  them too): never a route of this app. */
//  `/v1/foldrun` stays here after its routes moved to flat names (FOL-518,
//  29 Nov 2026: no platform name in an API path), so nginx answers an old
//  caller with where the route went, never this app.
export const V1_GATEWAY_PREFIXES: readonly string[] = ["/v1/messages", "/v1/models", "/v1/usage", "/v1/transcribe", "/v1/browse", "/v1/review", "/v1/docs", "/v1/generate", "/v1/code_execution", "/v1/foldrun"];

/** The gateway's direct tool routes on the API host (FOL-520), by method AND path: nginx sends exactly these to the
 *  gateway (its `$fr_tool_upstream` map) and every other method or path under the same names to this app — so
 *  `/v1/search`, `/v1/fetch` and `/v1/debate` are neither model routes nor gateway names above, and the old
 *  `GET /v1/search?q=` still answers here, where it moved. `{id}` is a call id, `[A-Za-z0-9_-]{1,64}` at nginx. */
export const V1_TOOL_ROUTES: readonly (readonly ["POST" | "GET", string])[] = [
  ["POST", "/v1/search"],
  ["POST", "/v1/fetch"],
  ["POST", "/v1/debate"],
  ["GET", "/v1/search/{id}"],
  ["GET", "/v1/fetch/{id}"],
  ["GET", "/v1/debate/{id}"],
];

// Ingress forwards these paths under the reserved Messages prefix to the gateway.
// They are also part of the
// public OpenAPI document and the cross-repository surface coverage check.
export const V1_BATCH_ROUTES = [
  { path: "/v1/messages/batches", methods: ["GET", "POST"] },
  { path: "/v1/messages/batches/{id}", methods: ["GET", "DELETE"] },
  { path: "/v1/messages/batches/{id}/cancel", methods: ["POST"] },
  { path: "/v1/messages/batches/{id}/results", methods: ["GET"] },
];

// Frozen method/path inventory from before the team settings migration.
export const accountRouteRemovals = [
  { path: "/v1/account", methods: ["GET", "PATCH"] },
  { path: "/v1/account/agents-md", methods: ["GET", "PUT"] },
  { path: "/v1/account/api", methods: ["GET", "PATCH"] },
  { path: "/v1/account/backups", methods: ["GET"] },
  { path: "/v1/account/backups/requests", methods: ["GET", "POST"] },
  { path: "/v1/account/beta", methods: ["GET", "PUT"] },
  { path: "/v1/account/close", methods: ["POST"] },
  { path: "/v1/account/connections", methods: ["GET"] },
  { path: "/v1/account/diagnostics", methods: ["GET"] },
  { path: "/v1/account/diagnostics/calls", methods: ["GET"] },
  { path: "/v1/account/diagnostics/trace", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/account/export", methods: ["GET"] },
  { path: "/v1/account/flags", methods: ["GET"] },
  { path: "/v1/account/jobs", methods: ["GET"] },
  { path: "/v1/account/limits", methods: ["GET"] },
  { path: "/v1/account/model", methods: ["GET", "PUT", "DELETE"] },
  { path: "/v1/account/pause", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/account/providers", methods: ["GET", "POST"] },
  { path: "/v1/account/search", methods: ["GET"] },
  { path: "/v1/account/telemetry/test", methods: ["POST"] },
  { path: "/v1/account/usage", methods: ["GET"] },
  { path: "/v1/account/usage/budget", methods: ["GET"] },
  { path: "/v1/account/usage/calls", methods: ["GET"] },
  { path: "/v1/account/usage/compute", methods: ["GET"] },
  { path: "/v1/account/usage/history", methods: ["GET"] },
  { path: "/v1/account/usage/members", methods: ["GET"] },
  { path: "/v1/account/usage/rates", methods: ["GET"] },
  { path: "/v1/account/ways-in", methods: ["GET"] },
].flatMap(({ path, methods }) => methods.map((method) => ({
  method, path, reason: "R1b owner-approved removal; use the current organization routes.",
})));

// Frozen pre-organization API inventory for the guard and the release record.
export const organizationRouteRemovals = [
  { path: "/v1/cli/team", methods: ["POST"] },
  { path: "/v1/hooks", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/hooks/history", methods: ["GET"] },
  { path: "/v1/knowledge", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/knowledge/history", methods: ["GET"] },
  { path: "/v1/memory", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/memory/history", methods: ["GET"] },
  { path: "/v1/team", methods: ["GET", "POST"] },
  { path: "/v1/team/agents-md", methods: ["GET", "PUT"] },
  { path: "/v1/team/api", methods: ["GET", "PATCH"] },
  { path: "/v1/team/backups", methods: ["GET"] },
  { path: "/v1/team/backups/requests", methods: ["GET", "POST"] },
  { path: "/v1/team/beta", methods: ["GET", "PUT"] },
  { path: "/v1/team/close", methods: ["POST"] },
  { path: "/v1/team/connections", methods: ["GET"] },
  { path: "/v1/team/defaults", methods: ["GET", "PATCH"] },
  { path: "/v1/team/diagnostics", methods: ["GET"] },
  { path: "/v1/team/diagnostics/calls", methods: ["GET"] },
  { path: "/v1/team/diagnostics/trace", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/team/export", methods: ["GET"] },
  { path: "/v1/team/flags", methods: ["GET"] },
  { path: "/v1/team/gallery", methods: ["GET", "POST"] },
  { path: "/v1/team/invites", methods: ["GET"] },
  { path: "/v1/team/invites/{id}", methods: ["DELETE"] },
  { path: "/v1/team/invites/{id}/link", methods: ["POST"] },
  { path: "/v1/team/invites/{id}/resend", methods: ["POST"] },
  { path: "/v1/team/jobs", methods: ["GET"] },
  { path: "/v1/team/limits", methods: ["GET"] },
  { path: "/v1/team/members/{id}", methods: ["PATCH", "DELETE"] },
  { path: "/v1/team/model", methods: ["GET", "PUT", "DELETE"] },
  { path: "/v1/team/pause", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/team/providers", methods: ["GET", "POST"] },
  { path: "/v1/team/search", methods: ["GET"] },
  { path: "/v1/team/skills", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/team/skills/history", methods: ["GET"] },
  { path: "/v1/team/skills/import", methods: ["POST"] },
  { path: "/v1/team/telemetry/test", methods: ["POST"] },
  { path: "/v1/team/transfer", methods: ["POST"] },
  { path: "/v1/team/usage", methods: ["GET"] },
  { path: "/v1/team/usage/budget", methods: ["GET"] },
  { path: "/v1/team/usage/calls", methods: ["GET"] },
  { path: "/v1/team/usage/compute", methods: ["GET"] },
  { path: "/v1/team/usage/history", methods: ["GET"] },
  { path: "/v1/team/usage/members", methods: ["GET"] },
  { path: "/v1/team/usage/rates", methods: ["GET"] },
  { path: "/v1/team/ways-in", methods: ["GET"] },
  { path: "/v1/tools", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/tools/history", methods: ["GET"] },
].flatMap(({ path, methods }) => methods.map((method) => ({
  method, path, reason: "Owner-approved removal in 2026-12-24. Use the organization route.",
})));

// Freeze the retired inventory independently of future project routes.
export const projectRouteRemovals = [
  { path: "/v1/workspaces", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}", methods: ["GET", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/a2a", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/agents", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/agents/{agent}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/agents/{agent}/run", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/agents/import", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/assets", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/assistant", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/check", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/connections", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/deploy", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/compare", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/grade", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/grades", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/improve", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/run", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/trends", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/export", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/flows", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}/filter", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}/run", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/flows/draft", methods: ["POST", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/history", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}/rotate", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/import", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/notify/deliveries", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/notify/deliveries/{id}/redeliver", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/notify/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/observe", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/pause", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/proposals", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/proposals/{id}", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/repo", methods: ["GET", "PUT", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/restore", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}", methods: ["GET", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/answer", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/approve", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/archive", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/calls/{callId}", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/compare", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/files", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/live", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/live/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/message", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/promote", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/rerun", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/stop", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/trace", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/bulk", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runtimes", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/service-accounts", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/service-accounts/{id}", methods: ["PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/sessions", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/messages", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/messages/take", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/owner", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/trust", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/shared-agent", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/revision", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/seen", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/stop", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/shares", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/snapshots", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/socket", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/source", methods: ["GET", "PUT", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/source/share", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/storage", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/storage/download", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/storage/generate", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/storage/extract", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/storage/preview", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/storage/upload-url", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/tools/{tool}/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/triggers", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/vocabulary", methods: ["GET"] },
].flatMap(({ path, methods }) => methods.map((method) => ({ method, path, reason: "R1a owner-approved removal. Use /v1/projects with the same method and suffix." })));

// R2's sender URLs (16 Dec 2026), gone with no alias (legacy-routes.ts).
export const inboundRouteRemovals = [
  { method: "GET", path: "/v1/hooks/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/hooks/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/inbox/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/events/{tenant}/{workspace}/{runId}" },
].map((op) => ({ ...op, reason: "R2 owner-approved removal, 16 Dec 2026. CLI and docs moved to /v1/inbound/{id} in the same release." }));

export const shelfRouteRemovals = [
  { path: "/v1/library/{kind}", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/library/{kind}/history", methods: ["GET"] },
  { path: "/v1/library/skills/import", methods: ["POST"] },
  { path: "/v1/library/gallery", methods: ["GET", "POST"] },
].flatMap(({ path, methods }) => methods.map((method) => ({ method, path, reason: "R1c owner-approved removal. Use the current organization shelf." })));
