// These paths describe Foldrun-owned response fields. User data and request schemas are opaque.
import { renameFromPublic, renameToPublic, type PublicNameRoute, type Rename } from "./public-names.ts";

function route(methods: string, pattern: string, fields: string, file?: string): PublicNameRoute[] {
  const path = new RegExp(`^${pattern.replace(/\{[^}]+\}/g, "[^/]+")}$`);
  const source = file ?? `app${pattern.replace(/\{([^}]+)\}/g, (_match, name: string) => `[${name === "project" ? "workspace" : name}]`)}/route.ts`;
  const renames = fields.split(" ").map((field) => {
    const [from, to] = field.split(":");
    return { from, to };
  });
  return methods.split(" ").map((method) => ({ method, path, file: source, renames }));
}

export const PROJECT_RESPONSE_ROUTES: PublicNameRoute[] = [
  ...route("GET", "/v1/approvals", "approvals[].workspace:project questions[].workspace:project"),
  ...route("GET", "/v1/audit", "entries[].detail.workspace:project entries[].detail.workspaces:projects"),
  ...route("GET", "/v1/assistant/conversations", "conversations[].workspace:project"),
  ...route("GET", "/v1/assistant/conversations/{id}", "messages[].meta.workspace:project workspace:project"),
  ...route("POST", "/v1/auth/login", "tenant:organization workspace:project"),
  ...route("POST", "/v1/auth/login/code/verify", "tenant:organization workspace:project"),
  ...route("POST", "/v1/auth/mfa/verify", "tenant:organization workspace:project"),
  ...route("POST", "/v1/auth/passkeys/signin/verify", "tenant:organization workspace:project"),
  ...route("GET", "/v1/auth/session", "user.organizations[].tenant:organization user.tenant:organization"),
  ...route("POST", "/v1/auth/session", "tenant:organization"),
  ...route("GET", "/v1/auth/sessions", "sessions[].tenant:organization"),
  ...route("POST", "/v1/auth/signup", "tenant:organization workspace:project"),
  ...route("POST", "/v1/auth/signup/code/verify", "tenant:organization workspace:project"),
  ...route("GET", "/v1/billing", "entries[].workspace:project"),
  ...route("GET", "/v1/billing/statement", "rows[].workspace:project"),
  ...route("POST", "/v1/cli/organization", "workspaces:projects"),
  ...route("GET", "/v1/extract/{id}", "workspace:project"),
  ...route("GET", "/v1/insights", "insights[].evidence[].workspace:project insights[].workspace:project"),
  ...route("GET", "/v1/issues", "issues[].runs[].workspace:project issues[].workspace:project issues[].workspaces:projects"),
  ...route("GET POST", "/v1/issues/{id}", "issue.runs[].workspace:project issue.workspace:project issue.workspaces:projects"),
  ...route("GET", "/v1/keys", "keys[].a2a.workspace:project keys[].scope.workspace:project keys[].tenant:organization keys[].workspaces:projects"),
  ...route("POST", "/v1/keys", "workspace:project workspaces:projects"),
  ...route("POST", "/v1/keys/{id}/rotate", "workspaces:projects"),
  ...route("GET", "/v1/mcp/connections", "connections[].workspaces:projects"),
  ...route("GET", "/v1/mcp/connections/{id}", "connection.workspaces:projects"),
  ...route("GET", "/v1/mcp/oauth/authorize", "allWorkspaces:allProjects workspaces:projects"),
  ...route("GET", "/v1/me", "workspaces:projects"),
  ...route("GET", "/v1/me/inbox", "items[].workspace:project"),
  ...route("GET", "/v1/me/invites", "invites[].workspaces:projects"),
  ...route("POST", "/v1/me/invites/{id}", "workspaces:projects"),
  ...route("GET PATCH", "/v1/me/notifications", "categories[].perWorkspace:perProject categories[].workspaces:projects"),
  ...route("GET", "/v1/me/onboarding", "checklist.workspace:project"),
  ...route("GET", "/v1/oauth/connections", "connections[].workspace:project"),
  ...route("POST", "/v1/oauth/device/{id}", "workspace:project"),
  ...route("GET", "/v1/observe", "agents[].workspace:project causes[].newest.workspace:project desks[].lastBad.workspace:project desks[].workspace:project tools[].workspaces:projects"),
  ...route("GET", "/v1/organization", "members[].workspaces:projects"),
  ...route("POST", "/v1/organization", "workspaces:projects"),
  ...route("GET PATCH", "/v1/organization/api", "limits.perAccount:perOrganization"),
  ...route("GET", "/v1/organization/backups", "requests[].tenant:organization requests[].workspace:project workspaces:projects"),
  ...route("GET", "/v1/organization/backups/requests", "requests[].tenant:organization requests[].workspace:project"),
  ...route("POST", "/v1/organization/backups/requests", "request.tenant:organization request.workspace:project"),
  ...route("GET", "/v1/organization/diagnostics/calls", "calls[].tenant:organization"),
  ...route("GET", "/v1/organization/export", "ledger[].workspace:project members[].workspaces:projects runs[].workspace:project workspaces:projects"),
  ...route("GET", "/v1/organization/invites", "invites[].workspaces:projects"),
  ...route("DELETE", "/v1/organization/invites/{id}", "invite.workspaces:projects"),
  ...route("GET", "/v1/organization/jobs", "jobs[].fields[].workspace:project workspace:project"),
  ...route("PATCH", "/v1/organization/members/{id}", "workspaces:projects"),
  ...route("DELETE", "/v1/organization/pause", "workspaces:projects", "server/pause.ts"),
  ...route("GET", "/v1/organization/pause", "workspaces:projects"),
  ...route("POST", "/v1/organization/pause", "failed[].workspace:project workspaces:projects", "server/pause.ts"),
  ...route("GET", "/v1/organization/search", "hits[].workspace:project"),
  ...route("GET", "/v1/organization/usage", "tenant:organization workspaces:projects workspaces[].workspace:project"),
  ...route("GET", "/v1/organization/usage/budget", "workspaces:projects workspaces[].workspace:project"),
  ...route("GET", "/v1/organization/usage/compute", "runs[].workspace:project waiting[].workspace:project workspaces:projects workspaces[].workspace:project"),
  ...route("GET", "/v1/organization/usage/history", "byWorkspace:byProject"),
  ...route("GET", "/v1/projects", "workspaces:projects"),
  ...route("POST", "/v1/projects", "tenant:organization"),
  ...route("GET", "/v1/projects/{project}/agents/import", "workspaces:projects"),
  ...route("POST", "/v1/projects/{project}/assistant", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/check", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/evals/trends", "workspace:project"),
  ...route("POST", "/v1/projects/{project}/evals/{evalName}/improve", "workspace:project"),
  ...route("POST", "/v1/projects/{project}/import", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/notify/deliveries", "deliveries[].tenant:organization deliveries[].workspace:project"),
  ...route("POST", "/v1/projects/{project}/notify/deliveries/{id}/redeliver", "delivery.tenant:organization delivery.workspace:project"),
  ...route("GET", "/v1/projects/{project}/observe", "workspace:project"),
  ...route("DELETE", "/v1/projects/{project}/pause", "workspace:project", "server/pause.ts"),
  ...route("GET", "/v1/projects/{project}/pause", "workspace:project"),
  ...route("POST", "/v1/projects/{project}/pause", "failed[].workspace:project workspace:project", "server/pause.ts"),
  ...route("GET", "/v1/projects/{project}/proposals", "proposals[].workspace:project"),
  ...route("GET POST", "/v1/projects/{project}/proposals/{id}", "workspace:project"),
  ...route("POST", "/v1/projects/{project}/restore", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/runtimes", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/sessions/{context}/messages", "messages[].workspace:project"),
  ...route("POST", "/v1/projects/{project}/sessions/{context}/messages", "message.workspace:project"),
  ...route("POST", "/v1/projects/{project}/sessions/{context}/messages/take", "taken[].workspace:project"),
  ...route("GET", "/v1/projects/{project}/shared-agent", "workspace:project"),
  ...route("GET", "/v1/projects/{project}/shared-agent/stream", "workspace:project"),
  ...route("GET", "/v1/repos/connections", "connections[].tenant:organization"),
  ...route("POST", "/v1/repos/connections/confirm", "connection.tenant:organization"),
  ...route("GET", "/v1/schedule", "scheduled[].workspace:project"),
  ...route("GET", "/v1/secrets", "secrets[].workspaces:projects"),
  ...route("PATCH PUT", "/v1/secrets", "workspaces:projects"),
  ...route("POST", "/v1/unsubscribe", "workspace:project"),
  ...route("GET", "/v1/webhooks", "subscriptions[].tenant:organization subscriptions[].workspaces:projects"),
  ...route("POST", "/v1/webhooks", "subscription.tenant:organization subscription.workspaces:projects"),
  ...route("GET PATCH", "/v1/webhooks/{id}", "subscription.tenant:organization subscription.workspaces:projects"),
  ...route("GET", "/v1/webhooks/{id}/deliveries", "deliveries[].tenant:organization deliveries[].workspace:project"),
  ...route("POST", "/v1/webhooks/{id}/deliveries/{delivery}/redeliver", "delivery.tenant:organization delivery.workspace:project"),
  ...route("POST", "/v1/webhooks/{id}/test", "delivery.tenant:organization delivery.workspace:project"),
 ];

export function projectResponseRoute(method: string, path: string): PublicNameRoute | undefined {
  return PROJECT_RESPONSE_ROUTES.find((route) => route.method === method && route.path.test(path));
}

export function projectResponseNames(method: string, path: string, body: unknown, older = false): unknown {
  const route = projectResponseRoute(method, path);
  if (!route) return body;
  const renamed = older ? renameFromPublic(body, route.renames) : renameToPublic(body, route.renames);
  if (older && path === "/v1/schedule") {
    // This response already included project as an alias on older pins.
    const schedule = renamed as { scheduled?: { workspace: string }[] } | null;
    if (Array.isArray(schedule?.scheduled)) {
      return { ...schedule, scheduled: schedule.scheduled.map((row) => Object.hasOwn(row, "workspace") ? { ...row, project: row.workspace } : row) };
    }
  }
  return renamed;
}

/** Apply the same field paths to a response schema without touching shared request schemas. */
export function projectResponseSchema(schema: Record<string, unknown>, renames: Rename[]): Record<string, unknown> {
  let result = schema;
  for (const { from, to } of [...renames].sort((a, b) => b.from.split(".").length - a.from.split(".").length)) {
    result = renameSchemaField(result, from.split("."), to);
  }
  return result;
}

type Schema = Record<string, unknown>;

function renameSchemaField(schema: Schema, [field, ...rest]: string[], to: string): Schema {
  const result = { ...schema };
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    const variants = schema[key];
    if (Array.isArray(variants)) result[key] = variants.map((variant) => renameSchemaField(variant, [field, ...rest], to));
  }
  const properties = schema.properties as Record<string, Schema> | undefined;
  const each = field.endsWith("[]");
  const key = each ? field.slice(0, -2) : field;
  if (!properties || !Object.hasOwn(properties, key)) return result;
  const property = properties[key];
  if (!rest.length) {
    const { [key]: old, ...others } = properties;
    result.properties = { ...others, [to]: old };
    if (Array.isArray(schema.required)) result.required = [...new Set(schema.required.map((name) => name === key ? to : name))];
  } else if (each) {
    const container = property.items ? "items" : "additionalProperties";
    const item = property[container];
    if (item && typeof item === "object") result.properties = { ...properties, [key]: { ...property, [container]: renameSchemaField(item as Schema, rest, to) } };
  } else {
    result.properties = { ...properties, [key]: renameSchemaField(property, rest, to) };
  }
  return result;
}
