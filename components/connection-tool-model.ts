import { unpinnedMcpRunner } from "@/lib/tool-sort";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type ToolKind = "stdio" | "http" | "sse" | "rest" | "graphql" | "websocket" | "grpc";

export function draftSecretExists(
  secrets: readonly { name: string; scope: string }[], name: string, workspace?: string, connectionFlow?: string,
): boolean {
  return !!connectionFlow && connectionFlow !== "dashboard" &&
    secrets.some((secret) => secret.name === name && secret.scope === (workspace ? "workspace" : "account"));
}

export function isConnectionUrl(value: string, protocols: string[]): boolean {
  const text = value.trim();
  if (!/^[a-z]+:\/\/[^/\s]/i.test(text) || /[\s\\]/.test(text)) return false;
  try {
    const url = new URL(text);
    return protocols.includes(url.protocol) && !!url.hostname && !url.username && !url.password && !url.hash && url.port !== "0";
  } catch {
    return false;
  }
}

type ToolFields = {
  kind: ToolKind;
  name: string;
  address: string;
  args: string;
  methods: string[];
  header: string;
  secret: string;
  bearer: boolean;
  proto: string;
};

export function toolAddressValid(kind: ToolKind, address: string, authenticated: boolean): boolean {
  const value = address.trim();
  if (kind === "stdio") return /^[^\s\0]+$/.test(value);
  if (kind === "websocket") return isConnectionUrl(value, authenticated ? ["wss:"] : ["ws:", "wss:"]);
  if (kind === "grpc") return /^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/i.test(value) && isConnectionUrl(`https://${value}`, ["https:"]);
  return isConnectionUrl(value, authenticated ? ["https:"] : ["http:", "https:"]);
}

export const headerNameValid = (name: string) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name);
export const argumentLines = (text: string) => text.split(/\r?\n/).filter((line) => line.trim());
export const unpinnedConnectionProgram = (command: string, args: string) =>
  unpinnedMcpRunner(command.trim().split("/").at(-1), argumentLines(args));

export function connectionToolFiles(fields: ToolFields): { path: string; content: string }[] {
  const { kind, name, methods, secret, header, bearer, proto } = fields;
  const address = fields.address.trim();
  // JSON string/array/object literals are also YAML. Quoting data keeps it
  // out of the surrounding frontmatter and preserves YAML-looking names.
  const definition: Record<string, unknown> = { name };
  if (kind === "stdio") Object.assign(definition, { transport: "mcp", command: address, args: argumentLines(fields.args) });
  if (kind === "http" || kind === "sse") Object.assign(definition, { transport: "mcp", url: address, ...(kind === "sse" ? { type: "sse" } : {}) });
  if (kind === "rest") Object.assign(definition, { base: address, methods });
  if (kind === "graphql") Object.assign(definition, { url: address, mutations: false });
  if (kind === "websocket") definition.url = address;
  if (kind === "grpc") Object.assign(definition, { target: address, proto: ["service.proto"] });
  if (secret && kind !== "stdio") {
    const reference = `\${${secret}}`;
    definition.headers = { [header]: bearer ? `Bearer ${reference}` : reference };
  }
  const manifest = Object.entries(definition).map(([key, value]) => `${key}: ${key === "transport" ? value : JSON.stringify(value)}`).join("\n");
  return [
    ...(kind === "grpc" ? [{ path: `${name}/service.proto`, content: proto }] : []),
    { path: `${name}/tool.md`, content: `---\n${manifest}\n---\n` },
  ];
}

type VaultEntry = { name: string; kind?: string; scope: "account" | "workspace"; workspaces?: string[] };
type VaultGrant = { name: string; workspace?: string };

export function toolSignInChoices(entries: VaultEntry[], grants: VaultGrant[], workspace: string, oauth: boolean) {
  return entries.filter((entry) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(entry.name) || (entry.workspaces && !entry.workspaces.includes(workspace))) return false;
    if (!oauth) return true;
    return entry.kind === "oauth2" || entry.kind === "service-account" ||
      (!entry.kind && grants.some((grant) => grant.name === entry.name &&
        grant.workspace === (entry.scope === "workspace" ? workspace : undefined)));
  });
}
