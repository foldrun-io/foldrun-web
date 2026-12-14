import { $t } from "@/i18n";
// What the editor's header and side panel say about a file, read from its
// path and its frontmatter. Pure; tests/editor-context.test.ts pins it.

export type FileKind = "agent" | "flow" | "tool" | "skill" | "knowledge" | "memory" | "eval" | "state" | "script" | "config" | "other";

/** Which kind of thing a workspace path is, by where it sits. */
export function kindOf(path: string): FileKind {
  if (/^agents\/[^/]+\/agent\.md$/.test(path)) return "agent";
  if (/^flows\//.test(path)) return "flow";
  if (/(^|\/)tools\//.test(path)) return "tool";
  if (/(^|\/)skills\//.test(path)) return "skill";
  if (/(^|\/)knowledge\//.test(path)) return "knowledge";
  if (/(^|\/)memory\//.test(path)) return "memory";
  if (/^evals\//.test(path)) return "eval";
  if (/^state\//.test(path)) return "state";
  if (/(^|\/)scripts\//.test(path) || /\.(py|sh|[mc]?js|ts|rb)$/.test(path)) return "script";
  if (path === "AGENTS.md" || path === "project.md") return "config";
  return "other";
}

/** The reference page for a kind, under /dashboard/docs. */
export const DOC_FOR: Partial<Record<FileKind, string>> = {
  agent: "agents",
  flow: "flows",
  tool: "tools",
  eval: "evals",
  skill: "agents",
  knowledge: "how-it-works",
  memory: "how-it-works",
  config: "agents",
};

export interface Chip {
  label: string;
  title?: string;
}

const host = (url: unknown) => {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 40);
  }
};
const count = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0);

/** `limits:` as one line — `per step: web.search 40, calls 300` — or null. */
function limitsTitle(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const parts = Object.entries(v as Record<string, unknown>).map(([k, n]) => `${k} ${typeof n === "object" && n ? JSON.stringify(n) : String(n)}`);
  return parts.length ? $t("components.editor-context-model.perStep", { v0: String(parts.join(", ")) }) : null;
}

/**
 * The frontmatter, as chips a reader can take in without parsing YAML:
 * `http · POST · api.resend.com` for a tool, `sonnet · 3 tools` for an agent.
 */
/** `resources:` as a chip: "1 cpu · 3Gi · 12Gi disk", or null when it sets none. */
export function resourcesLabel(r: unknown): string | null {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const o = r as Record<string, unknown>;
  const parts = [
    o.cpu !== undefined ? `${String(o.cpu)} cpu` : null,
    o.memory !== undefined ? String(o.memory) : null,
    o.disk !== undefined ? `${String(o.disk)} disk` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function chipsFor(kind: FileKind, fm: Record<string, unknown>): Chip[] {
  const chips: Chip[] = [];
  const s = (k: string) => (typeof fm[k] === "string" ? (fm[k] as string) : null);
  switch (kind) {
    case "tool": {
      const transport = s("transport") ?? s("type");
      if (transport) chips.push({ label: transport, title: "transport" });
      if (Array.isArray(fm.methods)) chips.push({ label: fm.methods.join(" "), title: "methods" });
      const h = host(fm.base);
      if (h) chips.push({ label: h, title: String(fm.base) });
      if (s("run")) chips.push({ label: `run ${s("run")}`, title: $t("components.editor-context-model.theProgramThisToolRuns") });
      if (fm.args) chips.push({ label: $t("components.editor-context-model.nArgs", { n: count(fm.args) }), title: $t("components.editor-context-model.arguments") });
      if (fm.timeout) chips.push({ label: `${fm.timeout}s`, title: "timeout" });
      break;
    }
    case "agent": {
      if (s("model")) chips.push({ label: s("model")!, title: "model" });
      if (s("effort")) chips.push({ label: `effort ${s("effort")}`, title: "effort" });
      if (fm.tools) chips.push({ label: $t("components.editor-context-model.nTools", { n: count(fm.tools) }), title: Array.isArray(fm.tools) ? fm.tools.join(", ") : undefined });
      if (fm.agents) chips.push({ label: `asks ${count(fm.agents)}`, title: $t("components.editor-context-model.agentsItMayConsult") });
      if (s("size")) chips.push({ label: s("size")!, title: $t("components.editor-context-model.sandboxSize") });
      if (resourcesLabel(fm.resources)) chips.push({ label: resourcesLabel(fm.resources)!, title: $t("components.editor-context-model.resourcesOverTheSizeClassS") });
      if (fm.budget) chips.push({ label: $t("components.editor-context-model.budget", { budget: String(fm.budget) }), title: $t("components.editor-context-model.theMostThisAgentMaySpend") });
      if (limitsTitle(fm.limits)) chips.push({ label: $t("components.editor-context-model.nLimits", { n: count(fm.limits) }), title: limitsTitle(fm.limits)! });
      break;
    }
    case "flow": {
      if (s("trigger")) chips.push({ label: s("trigger")!, title: "trigger" });
      if (s("schedule")) chips.push({ label: s("schedule")!, title: $t("components.editor-context-model.cron") });
      if (s("timezone")) chips.push({ label: s("timezone")!, title: "timezone" });
      if (s("model")) chips.push({ label: s("model")!, title: $t("components.editor-context-model.modelForEveryStep") });
      if (fm.budget) chips.push({ label: $t("components.editor-context-model.budget", { budget: String(fm.budget) }), title: $t("components.editor-context-model.perRunCap") });
      break;
    }
    case "eval": {
      if (s("agent")) chips.push({ label: `agent ${s("agent")}`, title: $t("components.editor-context-model.whatItTests") });
      if (s("flow")) chips.push({ label: `flow ${s("flow")}`, title: $t("components.editor-context-model.whatItTests") });
      if (s("trigger")) chips.push({ label: s("trigger")!, title: $t("components.editor-context-model.whenItRuns") });
      if (s("model")) chips.push({ label: s("model")!, title: "model" });
      break;
    }
    case "knowledge":
    case "memory": {
      if (s("type")) chips.push({ label: s("type")!, title: $t("components.editor-context-model.okfType") });
      if (s("status")) chips.push({ label: s("status")!, title: "status" });
      if (s("expires")) chips.push({ label: `expires ${s("expires")}`, title: $t("components.editor-context-model.expiry") });
      break;
    }
    case "skill": {
      if (Array.isArray(fm.when) && fm.when.length) chips.push({ label: `when ${fm.when.join(", ")}`, title: $t("components.editor-context-model.tagsThatLoadIt") });
      break;
    }
    case "config": {
      if (s("provider") || fm.provider) chips.push({ label: $t("components.editor-context-model.ownProvider"), title: $t("components.editor-context-model.providerBlock") });
      if (fm.budget) chips.push({ label: $t("components.editor-context-model.budget", { budget: String(fm.budget) }), title: /\/|per|daily|weekly/i.test(String(fm.budget)) ? $t("components.editor-context-model.capOverTime") : $t("components.editor-context-model.monthlyCap") });
      if (fm.notify) chips.push({ label: "notify", title: $t("components.editor-context-model.notificationSet") });
      if (limitsTitle(fm.limits)) chips.push({ label: $t("components.editor-context-model.nLimits", { n: count(fm.limits) }), title: $t("components.editor-context-model.defaultsAnAgentSOwnLimits", { v0: String(limitsTitle(fm.limits)) }) });
      break;
    }
    default:
      break;
  }
  return chips;
}

/** Every `${NAME}` a tool or agent file reads from the vault. */
export function secretRefs(content: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)) out.add(m[1]);
  return [...out].sort();
}

/** The breadcrumb for a path: each folder a link to the tree at that folder. */
export function crumbs(path: string): { label: string; prefix: string }[] {
  const parts = path.split("/");
  return parts.map((label, i) => ({ label, prefix: parts.slice(0, i + 1).join("/") }));
}

/** The path that says what kind of file this is. A library file's path is
 *  relative to its shelf (the library API's own form), so the shelf is put
 *  in front: `aweger/tool.md` on the tools shelf is `tools/aweger/tool.md`,
 *  which core reads as a tool. Any other file's path already says it. */
export function kindQualifiedPath(path: string, libraryKind?: string): string {
  return libraryKind ? `${libraryKind}/${path}` : path;
}

/** The reverse, for a tree that names library files with their shelf in
 *  front: the path on that shelf, which the library API reads and writes. */
export function shelfPath(path: string, libraryKind?: string): string {
  return libraryKind && path.startsWith(`${libraryKind}/`) ? path.slice(libraryKind.length + 1) : path;
}

/** A tool's or a hook's definition (kind-qualified path): its fields are
 *  the whole of it and its page shows them as a form, so there is nothing
 *  for a reading view to add. */
export function isDefinitionFile(kindPath: string): boolean {
  return /^(tools\/([^/]+\/tool\.md|[^/]+\.md)|hooks\/[^/]+\/hook\.md)$/.test(kindPath.replace(/^(workspace|library)\//, ""));
}
