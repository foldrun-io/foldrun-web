import type { ToolKind } from "./connection-tool-model";

const DRAFT_KEY = "foldrun.connection-tool-draft";

export type ConnectionToolDraft = {
  id: string;
  tenant: string;
  project?: string;
  source: string;
  mcp: boolean;
  name: string;
  kind: ToolKind;
  address: string;
  args: string;
  proto: string;
  methods: string[];
  pending?: string;
  selected?: string;
};

export function readConnectionToolDraft(): string {
  try { return sessionStorage.getItem(DRAFT_KEY) ?? ""; } catch { return ""; }
}

export function parseConnectionToolDraft(raw: string): ConnectionToolDraft | undefined {
  if (!raw) return;
  try { return JSON.parse(raw) as ConnectionToolDraft; } catch { return; }
}

export function writeConnectionToolDraft(draft: ConnectionToolDraft) {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
}

export function clearConnectionToolDraft() {
  try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* Storage may be disabled. */ }
}

export function connectionToolSource(draft: ConnectionToolDraft) {
  const url = new URL(draft.source, window.location.origin);
  const expectedTab = draft.mcp ? "mcp" : "services";
  if (url.origin !== window.location.origin || url.searchParams.get("tab") !== expectedTab ||
      !/^\/dashboard\/(?:library|[^/]+)\/connections$/.test(url.pathname)) return null;
  return url.pathname + url.search;
}

export function draftForConnection(tenant: string, workspace: string | undefined, flow: string) {
  const draft = parseConnectionToolDraft(readConnectionToolDraft());
  return draft?.id === flow && draft.tenant === tenant && draft.project === workspace ? draft : undefined;
}

export function returnToConnectionTool(tenant: string, workspace: string | undefined, flow: string, name: string) {
  const draft = draftForConnection(tenant, workspace, flow);
  const source = draft && connectionToolSource(draft);
  if (!draft || !source) return false;
  writeConnectionToolDraft({ ...draft, selected: name });
  window.location.replace(source);
  return true;
}
