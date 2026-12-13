// The settings form behind an asset's detail drawer: which fields a tool,
// hook, skill or document has, read from the frontmatter schema
// (@/lib/frontmatter-fields — the same list `foldrun check` and the editor's
// completions read), and how one field is written back.
//
// Writing back keeps the file the source of truth: a field is replaced as its
// own block of lines — the key and anything indented under it — and every
// other line (comments, key order, keys the form does not know, the body) is
// left exactly as it was. Nothing re-serialises the whole frontmatter.

import { $t, localized, localizedList } from "@/i18n";
import { load, dump, CORE_SCHEMA } from "js-yaml";
import type { ReactNode } from "react";
import { FRONTMATTER, type FieldSpec } from "@/lib/frontmatter-fields";
import type { TestOperation } from "@/server/graphql-ops";

/** The project's kinds, and `state`: the files runs carry between them (a dashboard entity, not a core kind). */
export type AssetKind = "skills" | "memory" | "knowledge" | "tools" | "hooks" | "scripts" | "state";
export type Transport = "http" | "script" | "mcp" | "graphql" | "websocket" | "grpc";

/** One row of an asset list, and everything its drawer needs. */
export interface AssetItem {
  /** Workspace-relative, or library-relative for an account entry. */
  path: string;
  name: string;
  description: string;
  kind: AssetKind;
  /** An account-library entry: read and written through the library API. */
  account?: boolean;
  /** The agent whose own folder holds it; null/absent for workspace scope. */
  owner?: string | null;
  transport?: Transport;
  /** A folder tool's or hook's files, manifest first. */
  files?: string[];
  /** Script tools: the names under `args:`, so the test can supply them. */
  scriptArgs?: string[];
  /** GraphQL tools: the named operations the test may run, `[]` for one
   *  with no list (its test reads the schema). gRPC tools: their methods
   *  in the same shape (grpc-ops.ts), `[]` for one read by reflection. */
  graphqlOps?: TestOperation[];
  /** A shared tool that this workspace's own tool of the same name hides:
   *  a test by name would run that one instead. */
  overridden?: boolean;
  /** Where the entry this one runs instead of lives: the team library's or
   *  the project's (an agent's own over a project one). */
  overrides?: "team" | "project";
  /** Hooks: what the Test tab needs. */
  hook?: { on?: string; tool?: string; timeoutSec?: number; sample?: string; error?: string; shadowed?: boolean };
  /** The quiet labels beside the name (transport, OKF type and state). */
  badges?: ReactNode;
  /** The Used by tab, drawn by the server page. */
  usedBy?: ReactNode;
  /** Shown at the top of Overview — e.g. the gallery copy's state. */
  notice?: ReactNode;
}

// ---- reading and writing frontmatter -------------------------------------

const FM = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export function splitDoc(raw: string): { front: string | null; head: string; body: string } {
  const m = raw.match(FM);
  if (!m) return { front: null, head: "", body: raw };
  const head = m[0].endsWith("\n") ? m[0] : `${m[0]}\n`;
  return { front: m[1] ?? "", head, body: raw.slice(m[0].length) };
}

export function readFront(raw: string): { data: Record<string, unknown>; error: string | null } {
  const { front } = splitDoc(raw);
  if (front === null || !front.trim()) return { data: {}, error: null };
  try {
    const v = load(front, { schema: CORE_SCHEMA });
    return { data: v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}, error: null };
  } catch (err) {
    return { data: {}, error: err instanceof Error ? err.message.split("\n")[0] : String(err) };
  }
}

/** One value as YAML, flow style, on as few lines as YAML allows. */
/** What the drawer's `?open=` names: the path, marked `shared:` when the file
 *  lives in the account library — a workspace file and a shared one can have
 *  the same relative path, and must never open (or be saved, or deleted) as
 *  each other. */
/** What a tool is and what a skill is, in one line, under the page's title:
 *  the two are easily taken for each other, a skill with scripts most of all
 *  (owner, 13 Dec 2026). Null for the other kinds, whose pages say it already. */
export function kindBlurb(kind: string): string | null {
  if (kind === "tools") return $t("components.asset-fields.toolsAre");
  if (kind === "skills") return $t("components.asset-fields.skillsAre");
  return null;
}

export function assetOpenId(item: { path: string; account?: boolean }): string {
  return `${item.account ? "shared:" : ""}${item.path}`;
}

export function toYaml(value: unknown): string {
  return dump(value, { flowLevel: 0, lineWidth: -1 }).replace(/\n$/, "");
}

const isEmpty = (v: unknown) =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

/**
 * Set one top-level key. The key's whole block (its line, and every indented
 * or `- ` line after it) is replaced; an empty value removes it (an allowlist
 * with `keepEmptyList` is written `[]` instead); a new key
 * goes just above the closing `---`. A file with no frontmatter gets one.
 */
export function setField(raw: string, key: string, value: unknown, opts: { keepEmptyList?: boolean } = {}): string {
  const { front, body } = splitDoc(raw);
  const lines = front ? front.split("\n") : [];
  // The mapping's own indentation (valid YAML may indent every top-level key):
  // the first line that is neither blank nor a comment sets it.
  const first = lines.find((l) => l.trim() && !/^\s*#/.test(l));
  const base = first ? (first.match(/^[ \t]*/)?.[0] ?? "") : "";
  // An allowlist emptied stays written as `[]`: removing the key would turn a
  // fail-closed list into the generic tool (FOL-679, Codex r1).
  const yaml = isEmpty(value) && !opts.keepEmptyList ? null : `${key}: ${isEmpty(value) ? "[]" : toYaml(value)}`;
  // A value dumped on several lines (a block string) is indented with it.
  const next = yaml ? yaml.split("\n").map((l) => base + l).join("\n") : null;
  if (front === null) return next ? `---\n${next}\n---\n${raw}` : raw;
  // The key as YAML may spell it: bare, or in single or double quotes, with
  // any spaces before the colon (`"description" : old` is the same key).
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const b = base.replace(/\t/g, "\\t");
  const keyLine = new RegExp(`^${b}(?:${esc}|"${esc}"|'${esc}')[ \\t]*:(?:[ \\t]|$)`);
  const at = lines.findIndex((l) => keyLine.test(l));
  if (at === -1) {
    if (next) lines.push(next);
  } else {
    let end = at + 1;
    // A line continues the key's block when it is indented past the mapping,
    // or is a `- ` item at the mapping's own indentation.
    const continues = (l: string) => (l.startsWith(base) && /^[ \t]/.test(l.slice(base.length))) || (l.startsWith(base) && /^-( |$)/.test(l.slice(base.length)));
    const filler = (l: string) => !l.trim() || /^\s*#/.test(l);
    while (end < lines.length) {
      const l = lines[end];
      if (!filler(l) && continues(l)) end++;
      else if (filler(l)) {
        // A blank line, or a comment, belongs to the block only when the block
        // goes on after it (`methods:\n- GET\n# c\n- POST`).
        let k = end;
        while (k < lines.length && filler(lines[k])) k++;
        if (k < lines.length && continues(lines[k])) end = k;
        else break;
      } else break;
    }
    lines.splice(at, end - at, ...(next ? next.split("\n") : []));
  }
  return `---\n${lines.join("\n")}${lines.length ? "\n" : ""}---\n${body}`;
}

/**
 * Whether the form may write this file's settings one key at a time. setField
 * edits YAML as lines, which is what keeps comments, order and spacing; it
 * understands the block style every foldrun file is written in. For anything
 * else (a flow mapping `{name: x}`, anchors, a layout we have not met) the
 * check is direct: write every key back with its own value and see that the
 * file still reads the same. If it does not, the form shows the settings and
 * sends edits to Source rather than risk a file that no longer parses.
 */
export function editableInPlace(raw: string): boolean {
  const { data, error } = readFront(raw);
  if (error) return false;
  const want = JSON.stringify(data);
  for (const [k, v] of Object.entries(data)) {
    // An empty list written `[]` stays `[]` (an emptied allowlist, FOL-679).
    const again = readFront(setField(raw, k, v, { keepEmptyList: Array.isArray(v) && v.length === 0 }));
    if (again.error || JSON.stringify(again.data) !== want) return false;
  }
  // And a key that is not there yet can be added.
  const added = readFront(setField(raw, "__foldrun_probe__", "x"));
  return !added.error && added.data.__foldrun_probe__ === "x";
}

/** Replace the prose under the frontmatter, leaving the frontmatter as it is. */
export function setBody(raw: string, body: string): string {
  const { front, head } = splitDoc(raw);
  return front === null ? body : head + body;
}

// ---- which fields a form shows ---------------------------------------------

export type Control = "text" | "textarea" | "select" | "boolean" | "number" | "list" | "map" | "complex";

export interface UiField {
  key: string;
  label: string;
  help: string;
  control: Control;
  options?: { value: string; label: string }[];
  /** Real names to offer beside free text. */
  suggest?: "scripts" | "secrets" | "interpreters" | "mcp";
  placeholder?: string;
  /** Shown even when empty; the rest wait under "More settings". */
  primary?: boolean;
  /** A text box whose field also takes a number: `30` is written as one. */
  numeric?: boolean;
}

const LABEL: Record<string, string> = localized(() => ({
  base: $t("components.asset-fields.baseUrl"),
  url: $t("components.asset-fields.serverUrl"),
  run: $t("components.asset-fields.program"),
  args: $t("components.asset-fields.arguments"),
  openapi: $t("components.asset-fields.openapiDocument"),
  test_mode: $t("components.asset-fields.testRuns"),
  "allowed-tools": $t("components.asset-fields.allowedTools"),
  on: $t("components.asset-fields.runsOn"),
  tool: $t("components.asset-fields.onlyForTool"),
  timeout: $t("components.asset-fields.timeoutSeconds"),
  stale_after: $t("components.asset-fields.staleAfter"),
  when: $t("components.asset-fields.loadsOnRunTags"),
}));

const OPTION_LABEL: Record<string, string> = localized(() => ({
  http: $t("components.asset-fields.httpSomeoneElseSApi"),
  script: $t("components.asset-fields.scriptCodeInYourContainer"),
  mcp: $t("components.asset-fields.mcpAnMcpServer"),
  graphql: $t("components.asset-fields.graphqlAGraphqlApi"),
  websocket: $t("components.asset-fields.websocketAWebsocket"),
  grpc: $t("components.asset-fields.grpcAGrpcService"),
  "tool.before": $t("components.asset-fields.toolBeforeBeforeAToolRuns"),
  "tool.after": $t("components.asset-fields.toolAfterAfterAToolReturns"),
  "agent.before": $t("components.asset-fields.agentBeforeWhenAnAgentStarts"),
  "agent.after": $t("components.asset-fields.agentAfterWhenAnAgentEnds"),
  "webhook.before": $t("components.asset-fields.webhookBeforeAtAFlowSWebhook"),
  "run.before": $t("components.asset-fields.runBeforeBeforeANewRun"),
  "model.before": $t("components.asset-fields.modelBeforeBeforeEachModelCall"),
  "model.after": $t("components.asset-fields.modelAfterAfterEachModelReply"),
  "subagent.before": $t("components.asset-fields.subagentBeforeWhenWorkIsHandedOn"),
  "subagent.after": $t("components.asset-fields.subagentAfterWhenTheWorkComesBack"),
  "memory.before": $t("components.asset-fields.memoryBeforeBeforeALessonIsSaved"),
  "compaction.before": $t("components.asset-fields.compactionBeforeBeforeAConversationIsShortened"),
  "run.after": $t("components.asset-fields.runAfterWhenARunEnds"),
  "failure.before": $t("components.asset-fields.failureBeforeBeforeARetryOrRescue"),
  "approval.before": $t("components.asset-fields.approvalBeforeBeforeADecisionStands"),
  "approval.after": $t("components.asset-fields.approvalAfterWhenAPersonHasDecided"),
  "secret.before": $t("components.asset-fields.secretBeforeBeforeASecretIsFilledIn"),
  "network.before": $t("components.asset-fields.networkBeforeWhenTheSandboxReachesASite"),
  "notify.before": $t("components.asset-fields.notifyBeforeBeforeAnAlertLeaves"),
  "deploy.before": $t("components.asset-fields.deployBeforeBeforeADeployGoesLive"),
  "deploy.after": $t("components.asset-fields.deployAfterWhenADeployIsLive"),
  allow: $t("components.asset-fields.allowMayRunInATest"),
  draft: "draft",
  stable: "stable",
  deprecated: "deprecated",
}));

const PLACEHOLDER: Record<string, string> = {
  base: "https://api.example.com/v1",
  url: "https://…/sse",
  command: "npx",
  run: "run.py",
  methods: "GET",
  target: "api.example.com:443",
  proto: "service.proto",
  args: "-y",
  stale_after: "YYYY-MM-DD",
};

const humanise = (k: string) => LABEL[k] ?? (k.charAt(0).toUpperCase() + k.slice(1)).replace(/[_-]/g, " ");

/** A code tool's form asks four things only (owner + Codex, 13 Dec 2026):
 *  run:, interpreter: and timeout: are read from tool.md — the program is
 *  the folder's run file, the interpreter follows its extension, the
 *  timeout has a default — and are edited there when ever needed. */
export const CODE_TOOL_FORM = ["name", "description", "args", "secrets"] as const;
const CODE_TOOL_LABEL: Record<string, string> = localized(() => ({
  name: $t("components.asset-fields.toolName"),
  description: $t("components.asset-fields.whatItDoesAndWhenToUseIt"),
  args: $t("components.asset-fields.inputsTheAgentFillsIn"),
  secrets: $t("components.asset-fields.secretsThisToolCanUse"),
}));
const CODE_TOOL_HELP: Record<string, string> = localized(() => ({
  name: $t("components.asset-fields.toolNameHelp"),
  description: $t("components.asset-fields.toolDescriptionHelp"),
  args: $t("components.asset-fields.toolInputsHelp"),
  secrets: $t("components.asset-fields.toolSecretsHelp"),
}));

/** Which transports a tool field belongs to, from its help line: "http: …",
 *  "http or mcp: …", "http, mcp or graphql: …", or "script: …; mcp: …" for a
 *  field several read. */
const T = "(?:http|script|mcp|graphql|websocket|grpc)";
const SEGMENT = new RegExp(`^(${T}(?:(?:, | or )${T})*):\\s*`);
const namesIn = (m: string) => m.split(/, | or /) as Transport[];
/** Fields whose help line describes them by what they mean, not by a
 *  "transport:" prefix (core 53, tools without transport:). */
const FIELD_TRANSPORTS: Readonly<Record<string, Transport[]>> = { url: ["mcp", "graphql", "websocket"] };
function transportsOf(help: string): Transport[] | null {
  const segs = help.split(";").map((x) => x.trim().match(SEGMENT)?.[1]).filter(Boolean) as string[];
  if (!segs.length) return null;
  return segs.flatMap(namesIn);
}
/** The help for this transport: the matching segment, prefix dropped. */
function helpFor(help: string, transport: string): string {
  const segs = help.split(";").map((x) => x.trim());
  const mine = segs.find((x) => {
    const m = x.match(SEGMENT)?.[1];
    return !!m && namesIn(m).includes(transport as Transport);
  });
  return (mine ?? segs[0]).replace(SEGMENT, "");
}

/** Where a schema help line is only the list of values the select shows. */
const HELP: Record<string, string> = localized(() => ({
  transport: $t("components.asset-fields.whereTheWorkHappens"),
  on: $t("components.asset-fields.theMomentItRunsAt"),
}));

/** The few fields each page's form asks (owner, 13 Dec 2026: "one pattern
 *  for all"); everything else stays in the file's YAML, edited on the left. */
const PRIMARY: Record<string, string[]> = {
  tools: ["name", "description", "secrets"],
  "tools:http": ["base"],
  "tools:script": [...CODE_TOOL_FORM],
  "tools:mcp": ["command", "url"],
  "tools:graphql": ["url"],
  "tools:websocket": ["url"],
  "tools:grpc": ["target", "proto"],
  hooks: ["on", "tool", "description"],
  skills: ["name", "description"],
  docs: ["title", "description"],
};

/** Flat maps of names to strings — editable as rows. Anything deeper is Source's. */
const FLAT_MAPS = new Set(["headers", "query", "env", "args"]);

/** memory/ and knowledge/ are OKF documents, not a schema kind of foldrun's own. */
const DOC_FIELDS: FieldSpec[] = localizedList(() => [
  { key: "title", type: "string", help: $t("components.asset-fields.theNameAReaderSees") },
  { key: "description", type: "string", help: $t("components.asset-fields.oneLineWhatThisIsAnd") },
  { key: "type", type: "string", help: $t("components.asset-fields.theConceptTypeEGPrice") },
  { key: "status", type: "string", values: ["draft", "stable", "deprecated"], help: $t("components.asset-fields.stableUnlessSaidOtherwise") },
  { key: "tags", type: "list", help: $t("components.asset-fields.wordsToFindItBy") },
  { key: "stale_after", type: "string", help: $t("components.asset-fields.theDayItShouldBeChecked") },
]);

function toUi(f: FieldSpec, kind: AssetKind, transport: string, value: unknown): UiField {
  const types = Array.isArray(f.type) ? f.type : [f.type];
  const codeTool = kind === "tools" && transport === "script" && (CODE_TOOL_FORM as readonly string[]).includes(f.key);
  const help = (codeTool ? CODE_TOOL_HELP[f.key] : undefined) ?? HELP[f.key] ?? helpFor(f.help, transport);
  // A closed set, or a help line that is nothing but one ("a | b | c").
  const fromHelp = !f.values && /^[\w.]+(?: \| [\w.]+)+$/.test(f.help) ? f.help.split(" | ") : null;
  const values = f.values ?? fromHelp;
  const isMap = !!value && typeof value === "object" && !Array.isArray(value);
  const scalar = (v: unknown) => v === null || typeof v !== "object";
  let control: Control;
  if (values) control = "select";
  else if (types.includes("boolean") && types.length === 1) control = "boolean";
  else if (types[0] === "number" && !types.includes("string")) control = "number";
  else if (
    types.includes("object") &&
    (isMap || !types.includes("list") || (f.key === "args" && transport === "script" && !Array.isArray(value)))
  ) {
    // `args` is a list for an MCP command and a name → meaning map for a
    // script. Only flat maps are rows; anything deeper is Source's to edit.
    const flat = FLAT_MAPS.has(f.key) && (value === undefined || value === null || (isMap && Object.values(value as object).every(scalar)));
    control = flat ? "map" : "complex";
  } else if (types.includes("list")) {
    if (Array.isArray(value) && !value.every(scalar)) control = "complex";
    // `secrets: proxied` is a mode, not a one-item list.
    else if (f.key === "secrets" && typeof value === "string" && /^(proxied|materialised)$/.test(value)) control = "text";
    else control = "list";
  } else control = f.key === "description" ? "textarea" : "text";
  const primaryKey = kind === "memory" || kind === "knowledge" ? "docs" : kind;
  const primary = [...(PRIMARY[primaryKey] ?? []), ...(kind === "tools" ? PRIMARY[`tools:${transport}`] ?? [] : [])];
  return {
    key: f.key,
    label: codeTool ? CODE_TOOL_LABEL[f.key] : humanise(f.key),
    help,
    control,
    options: values?.map((v) => ({ value: v, label: OPTION_LABEL[v] ?? v })),
    suggest: f.key === "run" ? "scripts" : f.key === "interpreter" ? "interpreters" : f.key === "command" ? "mcp" : f.key === "secrets" ? "secrets" : undefined,
    placeholder: PLACEHOLDER[f.key],
    primary: codeTool || primary.includes(f.key),
    numeric: types.includes("number"),
  };
}

/** The form's fields for one file, in schema order, given what it says now. */
export function fieldsFor(kind: AssetKind, data: Record<string, unknown>): UiField[] {
  const transport = kind === "tools" ? (toolTransport(data) ?? "") : String(data.transport ?? data.type ?? "").toLowerCase();
  const specs: readonly FieldSpec[] =
    kind === "tools" ? FRONTMATTER.tool : kind === "hooks" ? FRONTMATTER.hook : kind === "skills" ? FRONTMATTER.skill : kind === "memory" || kind === "knowledge" ? DOC_FIELDS : [];
  return specs
    .filter((f) => !f.legacy)
    // `transport:` goes (owner, 13 Dec 2026): what a tool is follows from
    // what it says (`run:`, `url:`, `command:`), so the form never asks it.
    .filter((f) => !(kind === "tools" && f.key === "transport"))
    // The folder is a hook's name; saying it twice invites the two to differ.
    .filter((f) => !(kind === "hooks" && f.key === "name"))
    // A hook's `tool:` narrows tool events only.
    .filter((f) => !(kind === "hooks" && f.key === "tool" && !String(data.on ?? "").startsWith("tool.")))
    .filter((f) => {
      if (kind !== "tools") return true;
      const only = FIELD_TRANSPORTS[f.key] ?? transportsOf(f.help);
      return !only || only.includes(transport as Transport);
    })
    // An older document names itself with `name:`; its Title box edits that.
    .map((f) => (f.key === "title" && data.title === undefined && typeof data.name === "string" ? { ...f, key: "name" } : f))
    .map((f) => ({ ...toUi(f, kind, transport, data[f.key]), ...(f.key === "name" && (kind === "memory" || kind === "knowledge") ? { label: humanise("title"), primary: true } : {}) }));
}

/** Keys in the file that no field of the form owns — edited in Source. */
export function otherKeys(kind: AssetKind, data: Record<string, unknown>, fields: UiField[]): string[] {
  const owned = new Set(fields.map((f) => f.key));
  // A tool's `transport:` (and its older spelling `type:`) is not asked any
  // more: what the tool is follows from its other fields (toolSort).
  return Object.keys(data).filter((k) => !owned.has(k) && !(kind === "tools" && (k === "transport" || k === "type")));
}

const TRANSPORTS: readonly Transport[] = ["http", "script", "mcp", "graphql", "websocket", "grpc"];

/** How a tool connects: what it declares, else what its fields say — the
 *  same order the list page reads (`command:`/`url:` MCP, `run:` code,
 *  `base:` an API). */
export function toolTransport(data: Record<string, unknown>): Transport | undefined {
  const declared = String(data.transport ?? data.type ?? "").toLowerCase();
  if ((TRANSPORTS as readonly string[]).includes(declared)) return declared as Transport;
  // The runner's order (core parseToolDef): a command or url is an MCP
  // server even beside a run:, then run: is code, then base: an API.
  if (typeof data.command === "string" || typeof data.url === "string" || data.server) return "mcp";
  if (typeof data.run === "string") return "script";
  if (typeof data.base === "string") return "http";
  return undefined;
}

const LANGUAGE_OF: Record<string, string> = { py: "Python", sh: "Shell", bash: "Shell", js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", ts: "TypeScript", mts: "TypeScript", rb: "Ruby", go: "Go", php: "PHP", pl: "Perl" };
const INTERPRETER_OF: Record<string, string> = { python: "Python", python3: "Python", node: "JavaScript", bash: "Shell", sh: "Shell", ruby: "Ruby", deno: "TypeScript", bun: "TypeScript" };
/** A language's name as the reader's language writes it ("Shell" is a word;
 *  the programming languages' names stay as they are). */
export const languageLabel = (language: string) => (language === "Shell" ? $t("components.asset-fields.shell") : language);

/** What sort of tool this is, worked out — never asked (owner, 13 Dec 2026:
 *  "the frontmatter needs to call the tool and what type the tool is who
 *  cares?"). Your code (and its language, from `run:`'s extension or
 *  `interpreter:`), an API (and its protocol) or an MCP server. One small
 *  function, so core's toolSort() can take its place. */
export type ToolSort = { sort: "code"; language?: string } | { sort: "api"; protocol: Transport } | { sort: "mcp" };
export function toolSort(data: Record<string, unknown>, fallback?: Transport, files: string[] = []): ToolSort | null {
  const transport = toolTransport(data) ?? fallback;
  if (transport === "mcp") return { sort: "mcp" };
  if (transport === "script") {
    const run = typeof data.run === "string" ? data.run : files.find((f) => /(^|\/)run\.[a-z]+$/.test(f));
    const ext = run ? /\.([a-z0-9]+)$/i.exec(run)?.[1].toLowerCase() : undefined;
    const interp = typeof data.interpreter === "string" ? data.interpreter.split("/").pop() : undefined;
    const language = (ext && LANGUAGE_OF[ext]) || (interp && INTERPRETER_OF[interp]) || undefined;
    return { sort: "code", ...(language ? { language } : {}) };
  }
  if (transport) return { sort: "api", protocol: transport };
  return null;
}

/** A value as the form's text box shows it. */
export function asText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return toYaml(v);
  return String(v);
}

/** The list a list control edits — a YAML list, or `a, b` on one line. */
export function asList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string" && v.trim()) return v.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

export function asMap(v: unknown): [string, string][] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, x === null || x === undefined ? "" : String(x)]);
}

/** What a kind is called in a drawer's header. */
export const KIND_LABEL: Record<AssetKind, string> = localized(() => ({
  tools: $t("components.asset-fields.tool"),
  hooks: $t("components.asset-fields.hook"),
  skills: $t("components.asset-fields.skill"),
  memory: $t("components.asset-fields.memory"),
  knowledge: $t("components.asset-fields.knowledge"),
  scripts: $t("components.asset-fields.code"),
  state: $t("components.asset-fields.stateFile"),
}));
export const TRANSPORT_LABEL: Record<Transport, string> = { http: "API", script: "script", mcp: "MCP", graphql: "GraphQL", websocket: "WebSocket", grpc: "gRPC" };
