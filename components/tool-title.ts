// The one title a tool call shows on a page (FOL-608). foldrun-core's
// tool-titles.ts says which tool a name is and how its title varies:
// { id, variant, params, hue }. This file turns that into words. The words are
// messages, values.tool.<id> for a title with one form and
// values.tool.<id>_<variant> for the others, each a literal $t call below;
// nothing here compares or slices the English title core also returns, so a
// copy edit in core never changes which translation appears.
//
// The raw name stays what a person searches and what the recorded call holds:
// it is the hover and the "Tool" line of a recorded call, never the label.
// Every call on the run page is in the cloud, so no line carries a place tag
// (the step header says cloud once).

import { $t } from "@/i18n";
import { toolTitle, grantTitles, TOOL_TITLES, type ToolHue } from "@/lib/tool-titles";

/** The recorded form of a title (core's DisplayRecord): ids and one short declared name. */
export interface ToolDisplay {
  id: string;
  variant: string;
  params?: Record<string, string>;
}

/**
 * The words of one title. The message is the row's id, plus `_<variant>` when
 * the variant is not "default". A key with no message (an unknown tool, a
 * variant core adds later) gives the fallback.
 */
function words(id: string, variant: string, name: string, fallback: string): string {
  const key = variant === "default" ? id : `${id}_${variant}`;
  switch (key) {
    case "read": return $t("values.tool.read");
    case "find": return $t("values.tool.find");
    case "list": return $t("values.tool.list");
    case "search": return $t("values.tool.search");
    case "write": return $t("values.tool.write");
    case "edit": return $t("values.tool.edit");
    case "run": return $t("values.tool.run");
    case "cloud_jobs": return $t("values.tool.cloud_jobs");
    case "install": return $t("values.tool.install");
    case "symbols": return $t("values.tool.symbols");
    case "web_search": return $t("values.tool.web_search");
    case "web_fetch": return $t("values.tool.web_fetch");
    case "web_browse": return $t("values.tool.web_browse");
    case "web_any": return $t("values.tool.web_any");
    case "extract_text": return $t("values.tool.extract_text");
    case "extract_transcribe": return $t("values.tool.extract_transcribe");
    case "docs": return $t("values.tool.docs");
    case "generate": return $t("values.tool.generate");
    case "debate": return $t("values.tool.debate");
    case "review": return $t("values.tool.review");
    case "ask": return $t("values.tool.ask");
    case "peers_list": return $t("values.tool.peers_list");
    case "peers_message": return $t("values.tool.peers_message");
    case "recall_runs": return $t("values.tool.recall_runs");
    case "read_run": return $t("values.tool.read_run");
    case "recall_desk_runs": return $t("values.tool.recall_desk_runs");
    case "read_desk_run": return $t("values.tool.read_desk_run");
    case "search_files": return $t("values.tool.search_files");
    case "todos": return $t("values.tool.todos");
    case "delegate": return $t("values.tool.delegate");
    case "consult": return $t("values.tool.consult");
    case "call": return $t("values.tool.call");
    case "api": return $t("values.tool.api");
    case "a2a_send": return $t("values.tool.a2a_send");
    case "delegate_name": return $t("values.tool.delegate_name", { name });
    case "delegate_any": return $t("values.tool.delegate_any");
    case "consult_name": return $t("values.tool.consult_name", { name });
    case "consult_any": return $t("values.tool.consult_any");
    case "call_name": return $t("values.tool.call_name", { name });
    case "call_any": return $t("values.tool.call_any");
    case "api_name": return $t("values.tool.api_name", { name });
    case "api_owner": return $t("values.tool.api_owner", { name });
    case "api_any": return $t("values.tool.api_any");
    case "a2a_send_to": return $t("values.tool.a2a_send_to", { name });
    case "a2a_send_any": return $t("values.tool.a2a_send_any");
    case "a2a_status": return $t("values.tool.a2a_status");
    case "a2a_reply": return $t("values.tool.a2a_reply");
    case "a2a_cancel": return $t("values.tool.a2a_cancel");
    case "session_send": return $t("values.tool.session_send");
    default: return fallback;
  }
}

const ARG_KEYS = new Set(["action", "query", "url", "path", "file", "mime", "type", "remote"]);

/** The few arguments that pick a variant, read from a line's "k=v, k=v" text. */
export function toolInput(args: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of args.split(/,\s*(?=\w+=)/)) {
    const m = /^(\w+)=([\s\S]*)$/.exec(part.trim());
    if (m && ARG_KEYS.has(m[1]!)) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

export interface ToolLabel {
  /** The core id ("other" for a tool the table does not know). */
  id: string;
  variant: string;
  params: Record<string, string>;
  /** What the page shows. */
  title: string;
  hue: ToolHue;
  /** The raw name as recorded. */
  raw: string;
  /** The server of an MCP tool (null for a built-in or a bare name), and the tool. */
  server: string | null;
  tool: string;
  /** "server · tool" for an MCP tool, else the name: the hover. */
  hover: string;
}

const MCP = /^mcp__(.+?)__(.+)$/;

/** "mcp__server__tool" → { server, tool }; any other name is the tool alone. */
export function wireName(raw: string): { server: string | null; tool: string } {
  const m = MCP.exec(raw);
  return m ? { server: m[1]!, tool: m[2]! } : { server: null, tool: raw };
}

/** "mcp__server__tool" → "server · tool"; any other name as it is. */
export function rawName(raw: string): string {
  const w = wireName(raw);
  return w.server ? `${w.server} · ${w.tool}` : raw;
}

/** A recorded display that names a row core has (the server checked its names when it recorded them). */
function usable(d: ToolDisplay | null | undefined): d is ToolDisplay {
  return !!d && typeof d.id === "string" && typeof d.variant === "string" && TOOL_TITLES.some((r) => r.id === d.id);
}

/**
 * The title of one call. A recorded `display` wins; else core resolves the
 * raw name (and the input, when there is one). A missing input is core's
 * fallback: an old `web` line is "Web", an extract with no media kind is
 * "Extract". `input` is a line's "k=v" text or an object.
 */
export function toolLabel(raw: string, input: string | Record<string, unknown> = "", display?: ToolDisplay | null): ToolLabel {
  const wire = wireName(raw);
  const base = { raw, server: wire.server, tool: wire.tool, hover: rawName(raw) };
  if (usable(display)) {
    const params = display.params ?? {};
    const row = TOOL_TITLES.find((r) => r.id === display.id)!;
    return { ...base, id: display.id, variant: display.variant, params, hue: row.hue, title: words(display.id, display.variant, params.name ?? "", row.title) };
  }
  const core = toolTitle(raw, typeof input === "string" ? toolInput(input) : input);
  return { ...base, id: core.id, variant: core.variant, params: core.params, hue: core.hue, title: words(core.id, core.variant, core.params.name ?? "", core.title) };
}

// ---------- hue: one mapping on every screen ----------

/** Text colour of a tool's name, by hue: read blue, change amber, run violet, web pink, other cyan. */
export const HUE_TEXT: Record<ToolHue, string> = {
  read: "text-blue-600 dark:text-blue-400",
  change: "text-amber-600 dark:text-amber-400",
  run: "text-violet-600 dark:text-violet-400",
  web: "text-pink-600 dark:text-pink-400",
  other: "text-cyan-600 dark:text-cyan-400",
};

/** Bar colour of a tool's span, by hue. */
export const HUE_BAR: Record<ToolHue, string> = {
  read: "bg-blue-400/80 hover:bg-blue-600",
  change: "bg-amber-400/80 hover:bg-amber-600",
  run: "bg-violet-400/80 hover:bg-violet-600",
  web: "bg-pink-400/80 hover:bg-pink-600",
  other: "bg-cyan-400/80 hover:bg-cyan-600",
};

// ---------- grants ----------

/** One `tools:` entry as the file wrote it. */
export interface GrantEntry {
  name: string;
  /** Written `[[name]]`: one of the author's own files, never a built-in grant. */
  linked: boolean;
  mode?: string | null;
}

export interface GrantView {
  /** The titles of the tools it gives, " · "-joined; a linked or unknown entry as written. */
  title: string;
  /** The entry in its original spelling. */
  hover: string;
  hue: ToolHue;
}

/** The entry as written: `[[name]]`, `name`, or `name: mode`. */
export function grantSpelling(g: GrantEntry): string {
  const base = g.linked ? `[[${g.name}]]` : g.name;
  return g.mode ? `${base}: ${g.mode}` : base;
}

/** What a list's search reads of an agent's grants: each entry as the file wrote it (`[[read]]`, `bash: ask`). */
export function grantSearchText(entries: GrantEntry[]): string {
  return entries.map(grantSpelling).join(" ");
}

/**
 * A `tools:` entry as the titles of the tools it grants (`read` → Read · Find
 * · Search, `web` → Search the web · Fetch · Browse, `text` → Extract ·
 * Transcribe), one per variant core lists. A linked `[[x]]` is the author's
 * own file, so it is not looked up as a built-in grant: it keeps its spelling.
 */
export function grantView(g: GrantEntry): GrantView {
  const hover = grantSpelling(g);
  if (g.linked) return { title: `[[${g.name}]]`, hover, hue: "other" };
  const out: string[] = [];
  let hue: ToolHue = "other";
  for (const t of grantTitles(g.name)) {
    const w = words(t.id, t.variant, "", t.title);
    if (!out.length) hue = t.hue;
    if (!out.includes(w)) out.push(w);
  }
  return out.length ? { title: out.join(" · "), hover, hue } : { title: g.name, hover, hue };
}

/** What `apis:`, `agents:` and `subagents:` give, by their named messages. */
export function namedTitle(kind: "call" | "consult" | "delegate", name: string): string {
  return words(kind, "name", name, name);
}
