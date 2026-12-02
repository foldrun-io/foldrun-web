// When the Connections form's submit button may be pressed. Its own module so
// a test can hold it: an MCP server needs a name and its URL, an OAuth app a
// saved app or a new one (Codex, FOL-677: MCP was held by the OAuth rule and
// could never be sent).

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
