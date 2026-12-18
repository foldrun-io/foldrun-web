export const OAUTH_CONNECTIONS_PATH = "/dashboard/library/oauth";

export function oauthConnectionsHref(tenant: string, project?: string, flow?: string) {
  const query = new URLSearchParams();
  if (tenant !== "default") query.set("tenant", tenant);
  if (project) query.set("project", project);
  if (flow) query.set("flow", flow);
  return OAUTH_CONNECTIONS_PATH + (query.size ? `?${query}` : "");
}

export const isConnectionDraftId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
