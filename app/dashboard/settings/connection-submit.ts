// When the Connections form's submit button may be pressed. Its own module so
// a test can hold it: an MCP server needs a name and its URL, an OAuth app a
// saved app or a new one (Codex, FOL-677: MCP was held by the OAuth rule and
// could never be sent).

import { isConnectionDraftId } from "@/shared/oauth-connection-location";

export function connectionSubmitBlocked(f: {
  busy: boolean;
  name: string;
  kind: string;
  savedApp: boolean;
  newApp: boolean;
  mcpUrl?: string;
}): boolean {
  if (f.busy || !f.name) return true;
  if (f.kind === "oauth") return !f.savedApp && !f.newApp;
  if (f.kind === "mcp") return !(f.mcpUrl ?? "").trim();
  return false;
}

/** A credential for an organization tool must be available in every project. */
export function newConnectionProjectChoices(projects: string[] | undefined, flow?: string) {
  return isConnectionDraftId(flow) ? undefined : projects;
}

type AppRegistration = { name: string; public_jwk?: Record<string, unknown> };

export async function finishOAuthAppRegistration(
  response: Response,
  select: (name: string) => void,
  next: (app: AppRegistration) => Promise<void>,
  errorMessage: () => string,
) {
  const answer = (await response.json().catch(() => ({}))) as Partial<AppRegistration> & { error?: string };
  if (!response.ok || !answer.name) throw new Error(answer.error ?? errorMessage());
  // Registration succeeded even if starting consent or presenting the key fails.
  select(answer.name);
  await next({ name: answer.name, public_jwk: answer.public_jwk });
}

/** The API type with an address and no usable header or username: most often
 *  a link typed under the wrong type. A line without "Name: value" is no header. */
export function apiIsOnlyALink(f: { base_url?: string; headers?: string; basic_user?: string }): boolean {
  return !!f.base_url?.trim() && !f.basic_user && !(f.headers ?? "").split(/\r?\n/).some((line) => /^\s*[^:\s][^:]*:\s*\S/.test(line));
}
