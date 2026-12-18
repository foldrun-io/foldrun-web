// Route-specific wire changes. Stored records and provider payloads keep their own field names.
import { renameFromPublic, renameToPublic, type PublicNameRoute } from "./public-names.ts";

export const ORGANIZATION_NAME_ROUTES: PublicNameRoute[] = [
  { method: "GET", path: /^\/v1\/me$/, file: "app/v1/me/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "GET", path: /^\/v1\/auth\/session$/, file: "app/v1/auth/session/route.ts", renames: [{ from: "user.accounts", to: "organizations" }, { from: "user.accountAvatar", to: "organizationAvatar" }] },
  { method: "POST", path: /^\/v1\/auth\/session$/, file: "app/v1/auth/session/route.ts", renames: [] },
  { method: "POST", path: /^\/v1\/auth\/signup$/, file: "app/v1/auth/signup/route.ts", renames: [] },
  { method: "POST", path: /^\/v1\/auth\/reset$/, file: "app/v1/auth/reset/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "GET", path: /^\/v1\/me\/inbox$/, file: "app/v1/me/inbox/route.ts", renames: [{ from: "items[].bucket", to: "bucket", values: { team: "organization" } }, { from: "counts.team", to: "organization" }] },
  { method: "GET", path: /^\/v1\/organization\/model$/, file: "app/v1/organization/model/route.ts", renames: [{ from: "runsOn", to: "runsOn", values: { account: "organization", workspace: "project" } }] },
  { method: "PUT", path: /^\/v1\/organization\/model$/, file: "app/v1/organization/model/route.ts", renames: [{ from: "runsOn", to: "runsOn", values: { account: "organization", workspace: "project" } }] },
  { method: "DELETE", path: /^\/v1\/organization\/model$/, file: "app/v1/organization/model/route.ts", renames: [{ from: "runsOn", to: "runsOn", values: { account: "organization", workspace: "project" } }] },
  { method: "GET", path: /^\/v1\/me\/shared$/, file: "app/v1/me/shared/route.ts", renames: [{ from: "sessions[].team", to: "organization" }] },
  { method: "GET", path: /^\/v1\/me\/invites$/, file: "app/v1/me/invites/route.ts", renames: [{ from: "invites[].account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/me\/invites\/[^/]+$/, file: "app/v1/me/invites/[id]/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/cli\/organization$/, file: "app/v1/cli/organization/route.ts", renames: [{ from: "team", to: "organization" }] },
  { method: "GET", path: /^\/v1\/cli\/login\/[^/]+$/, file: "app/v1/cli/login/[id]/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/auth\/providers\/[^/]+\/device\/token$/, file: "app/v1/auth/providers/[provider]/device/token/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/signin\/token$/, file: "server/oauth-sign-in.ts", renames: [{ from: "account", to: "organization" }, { from: "account.team", to: "organization" }] },
  { method: "GET", path: /^\/v1\/mcp\/oauth\/authorize$/, file: "app/v1/mcp/oauth/authorize/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "GET", path: /^\/v1\/organization\/jobs$/, file: "app/v1/organization/jobs/route.ts", renames: [{ from: "jobs[].fields[].account", to: "organization" }] },
  { method: "GET", path: /^\/v1\/organization\/backups$/, file: "app/v1/organization/backups/route.ts", renames: [{ from: "last.accounts", to: "organizations" }, { from: "backups[].accounts", to: "organizations" }] },
  { method: "GET", path: /^\/v1\/organization\/export$/, file: "app/v1/organization/export/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "GET", path: /^\/v1\/organization\/usage\/budget$/, file: "app/v1/organization/usage/budget/route.ts", renames: [{ from: "account", to: "organization" }, { from: "accountHidden", to: "organizationHidden" }] },
  { method: "GET", path: /^\/v1\/organization\/usage\/members$/, file: "app/v1/organization/usage/members/route.ts", renames: [{ from: "scope", to: "scope", values: { team: "organization" } }] },
  { method: "GET", path: /^\/v1\/organization\/pause$/, file: "app/v1/organization/pause/route.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "POST", path: /^\/v1\/organization\/pause$/, file: "server/pause.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "DELETE", path: /^\/v1\/organization\/pause$/, file: "server/pause.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "GET", path: /^\/v1\/projects\/[^/]+\/pause$/, file: "app/v1/projects/[workspace]/pause/route.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "POST", path: /^\/v1\/projects\/[^/]+\/pause$/, file: "server/pause.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "DELETE", path: /^\/v1\/projects\/[^/]+\/pause$/, file: "server/pause.ts", renames: [{ from: "account", to: "organization" }, { from: "paused.scope", to: "scope", values: { account: "organization", workspace: "project" } }] },
  { method: "POST", path: /^\/v1\/billing\/partner\/plans$/, file: "app/v1/billing/partner/plans/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/billing\/partner\/plans\/offer$/, file: "app/v1/billing/partner/plans/offer/route.ts", renames: [{ from: "account", to: "organization" }] },
  { method: "POST", path: /^\/v1\/billing\/partner\/topups$/, file: "app/v1/billing/partner/topups/route.ts", renames: [] },
  { method: "POST", path: /^\/v1\/billing\/partner\/topups\/quote$/, file: "app/v1/billing/partner/topups/quote/route.ts", renames: [{ from: "account", to: "organization" }] },
];

/** Headerless signed storefronts select a contract after the route reads the body. */
export function partnerSelectsVersion(req: Request, path: string): boolean {
  return !req.headers.has("foldrun-version") && path.startsWith("/v1/billing/partner/")
    && ORGANIZATION_NAME_ROUTES.some((route) => route.method === req.method && route.path.test(path));
}

export function organizationNames(method: string, path: string, body: unknown, older = false): unknown {
  const route = ORGANIZATION_NAME_ROUTES.find((r) => r.method === method && r.path.test(path));
  if (!route) return body;
  return older ? renameFromPublic(body, route.renames) : renameToPublic(body, route.renames);
}
