import { $rich, $t, currentLocale, localized, localizedList } from "@/i18n";
import fs from "node:fs";
import path from "node:path";
import { notFound } from "next/navigation";
import { workspaceDir, listAgents, isEditablePath, type AgentInfo } from "@/lib/store";
import Link from "@foldrun/ui/react/link";
import { Page, PageHeader, EmptyState, Tag, Chip } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { BookOpen, Bookmark, Brain, FileCode, Sparkles, Webhook, Wrench } from "lucide-react";
import { ResourceList, type Row } from "@foldrun/ui/react/list";
import { kindOne } from "@/components/kind-words";
import { CreateButton, CreateFirstLink, CreateStateButton } from "@/components/create";
import { LocalTime } from "@/components/local-time";
import { kindsAt } from "@/lib/kinds";
import { startFrom } from "@/server/starters";
import { AssetMenu } from "./asset-row";
import { AssetBrowser } from "@/components/asset-drawer";
import { assetOpenId, type AssetItem } from "@/components/asset-fields";
import { readDoc, UNKNOWN_ACTOR } from "@/lib/okf";
import { LIBRARY_KINDS, listLibrary, libraryDir } from "@/lib/library";
import { HooksPanel } from "@/components/hooks-panel";
import { BuiltInTools } from "@/components/builtin-tools";
import { listWorkspaceHooks, HOOK_SAMPLE } from "@/server/hooks";
import { graphqlTestOperationsOf, type TestOperation } from "@/server/graphql-ops";
import { grpcTestOperationsOf } from "@/server/grpc-ops";

import { requestLocale } from "@/server/locale";
import { listNoMatch, listText } from "@/components/list-text";

export const dynamic = "force-dynamic";

// The nouns this page lists. Derived, not retyped — a hand-kept copy is how
// a new kind gets a menu entry and no page, or a page and no menu entry.
// And `state`: the files runs carry between them. Not a core kind (no frontmatter, no
// scopes), but a thing of the project all the same, with a list, a page and a create
// button like the rest (owner, 5 Dec 2026).
const KINDS = [...kindsAt("workspace").filter((k) => k !== "agents" && k !== "flows" && k !== "evals"), "state" as const];
type Kind = (typeof KINDS)[number];
/** What one of a kind is called, as the create dialog names it. */
const KIND_NOUN = (k: Exclude<Kind, "state">): string => kindOne(k);

// See the note on the account library's BLURB: a tool is the capability, a
// script is material one kind of tool points at.
const BLURB: Record<Kind, string> = localized(() => ({
  skills: $t("workspace.assets-page.capabilitiesEveryAgentInThisWorkspace"),
  memory: $t("workspace.assets-page.whatAgentsInThisWorkspaceHave"),
  knowledge: $t("workspace.assets-page.referenceMaterialYouGiveAgentsSpecs"),
  tools: $t("workspace.assets-page.whatAnAgentHereCanDo"),
  hooks: $t("workspace.assets-page.yourOwnCodeAtEveryTool"),
  scripts: $t("workspace.assets-page.codeThatScriptToolsRunReferenced"),
  state: $t("workspace.assets-page.stateBlurb"),
}));

const PAGE_TITLE: Partial<Record<Kind, string>> = localized(() => ({
  scripts: $t("workspace.assets-page.code"),
  tools: $t("components.nav-model.tools"),
  hooks: $t("components.nav-model.hooks"),
  skills: $t("components.nav-model.skills"),
  knowledge: $t("components.nav-model.knowledge"),
  memory: $t("components.nav-model.memory"),
  state: $t("components.nav-model.state"),
}));

// The header's one line: short, the rest is in the empty state and the docs.
const LINE: Partial<Record<Kind, string>> = localized(() => ({
  tools: $t("workspace.assets-page.whatAnAgentHereCanDo2"),
  hooks: $t("workspace.assets-page.yourOwnCodeAtEveryTool2"),
  knowledge: $t("workspace.assets-page.referenceMaterialYouGiveAgentsThey"),
  memory: $t("workspace.assets-page.whatAgentsInThisWorkspaceHave2"),
  skills: $t("workspace.assets-page.proceduresEveryAgentHereCanLoad"),
  state: $t("workspace.assets-page.stateLine"),
}));

// The formats a new state file starts in; the create route holds the same list.
const STATE_FORMATS = localizedList(() => [
  { value: "json", label: "JSON", hint: $t("workspace.assets-page.stateJsonHint") },
  { value: "csv", label: "CSV", hint: $t("workspace.assets-page.stateCsvHint") },
  { value: "txt", label: $t("workspace.assets-page.stateText"), hint: $t("workspace.assets-page.stateTextHint") },
]);

interface Entry {
  path: string; // relative to the workspace root, or to the library kind dir
  name: string;
  description: string;
  owner: string | null; // agent name, or null for workspace scope
  /** Set for account-library entries — they're edited through a different API. */
  account?: boolean;
  /** Tools only: how it connects, so the row can offer the right test. */
  transport?: "http" | "script" | "mcp" | "graphql" | "websocket" | "grpc";
  /** For a folder tool: every file in it, so the row can edit them all. */
  files?: string[];
  /** Script tools: the names under `args:`, so the test can supply them. */
  scriptArgs?: string[];
  /** State files: bytes and last change, for the list's own columns. */
  size?: number;
  changed?: string;
  /** GraphQL tools: the operations the test may run; gRPC tools: their
   *  methods, in the same shape (grpc-ops.ts). */
  graphqlOps?: TestOperation[];
}

function read(file: string) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const get = (k: string) =>
      m?.[1].match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1].replace(/^["']|["']$/g, "").trim() ?? "";
    // `transport:` is current; `type: http` is the pre-v0.1 spelling, and a
    // file using it still loads, so the badge has to understand both.
    const declared = (get("transport") || get("type")).toLowerCase();
    const transport = ["http", "script", "mcp", "graphql", "websocket", "grpc"].includes(declared)
      ? (declared as "http" | "script" | "mcp" | "graphql" | "websocket" | "grpc")
      : get("command") || get("url") ? "mcp"
      : get("run") ? "script"
      : get("base") ? "http"
      : undefined;
    // The keys under `args:` — an indented block, so not a scalar `get`.
    const argBlock = m?.[1].match(/^args:\s*\n((?:[ \t]+\S.*\n?)+)/m)?.[1] ?? "";
    const scriptArgs = [...argBlock.matchAll(/^\s+([a-z][a-z0-9_]*):/gim)].map((x) => x[1]);

    return {
      name: get("name"),
      // OKF's human label. Ours is `name`, and only for the platform's kinds:
      // in a bundle the standard's field is the one a reader expects.
      title: get("title"),
      description: get("description"),
      transport,
      scriptArgs,
    };
  } catch {
    return { name: "", title: "", description: "", transport: undefined, scriptArgs: [] };
  }
}

/** A tool folder's editable files, manifest first, deepest last. */
function folderFiles(dir: string, prefix: string, depth = 0): string[] {
  if (depth > 3) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isDirectory()) out.push(...folderFiles(path.join(dir, e.name), `${prefix}/${e.name}`, depth + 1));
    else if (/\.(md|mjs|js|ts|py|sh|rb|json|ya?ml|txt|graphql|gql|proto)$/i.test(e.name)) out.push(`${prefix}/${e.name}`);
  }
  // The definition first: it is what the tool *is*, and what a reader opens
  // the row to check.
  const manifest = (f: string) => Number(f.endsWith("/tool.md") || f.endsWith("/hook.md"));
  return out.sort((a, b) => manifest(b) - manifest(a));
}

// One formatter per language and precision: a big state tree formats every file.
const FORMATS = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string, digits: number): Intl.NumberFormat {
  const key = `${locale}:${digits}`;
  let f = FORMATS.get(key);
  if (!f) FORMATS.set(key, (f = new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits })));
  return f;
}
const PERSIAN_UTC = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" });

function humanSize(n: number) {
  // Digits in the page's language (Persian on a Persian page); units as written.
  const num = (v: number, digits = 0) => numberFormat(currentLocale() === "fa" ? "fa-IR" : "en", digits).format(v);
  return n < 1024 ? `${num(n)} B` : n < 1024 ** 2 ? `${num(n / 1024, 1)} KB` : `${num(n / 1024 ** 2, 1)} MB`;
}

// Collect a kind at workspace scope and from every agent, so one page answers
// "what skills/memory/tools exist anywhere in this workspace?".
function collect(dir: string, kind: Kind, agents: string[]): Entry[] {
  const out: Entry[] = [];

  const isBundle = kind === "memory" || kind === "knowledge";

  // State: every file under state/, by its path there; its format and size say what it is.
  if (kind === "state") {
    const walk = (within: string, depth: number) => {
      const root = path.join(dir, "state", within);
      // No symlink is followed, state/ itself included: the source API would refuse what it points at.
      let entries: fs.Dirent[];
      try {
        if (fs.lstatSync(root).isSymbolicLink() || depth > 32) return;
        entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return; // gone, or a run is rewriting it: what is left still lists
      }
      for (const entry of entries) {
        const rel = within ? `${within}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(rel, depth + 1);
        // Only what the source API opens: a row that always fails to open is no row.
        else if (entry.isFile() && isEditablePath(`state/${rel}`)) {
          let st: fs.Stats;
          try {
            st = fs.statSync(path.join(root, entry.name));
          } catch {
            continue;
          }
          out.push({ path: `state/${rel}`, name: rel, description: $t("workspace.assets-page.stateFileLine", { size: humanSize(st.size), at: currentLocale() === "fa" ? PERSIAN_UTC.format(st.mtime) : st.mtime.toISOString().slice(0, 16).replace("T", " ") }), owner: null, size: st.size, changed: st.mtime.toISOString() });
        }
      }
    };
    walk("", 0);
    return out;
  }

  // `within` is the path inside the bundle. OKF makes that path the concept's
  // identity — the spec's own example is `sales/tables/orders.md` — so a
  // bundle is a tree, and stopping at the top level hid every concept in a
  // section. gauges/ and policies/ existed, were indexed, and were reachable
  // by an agent, while this page showed nothing at all.
  const scan = (base: string, prefix: string, owner: string | null, within = "", depth = 0) => {
    const root = path.join(base, kind, within);
    if (!fs.existsSync(root) || depth > 6) return;
    for (const entry of fs.readdirSync(root).sort()) {
      const full = path.join(root, entry);
      const rel = within ? `${within}/${entry}` : entry;
      const isDir = fs.statSync(full).isDirectory();

      if (kind === "skills" && isDir) {
        const skillMd = path.join(full, "SKILL.md");
        if (!fs.existsSync(skillMd)) continue;
        const meta = read(skillMd);
        out.push({
          path: $t("workspace.assets-page.skillMd", { prefix: String(prefix), kind: String(kind), rel: String(rel) }),
          name: meta.name || entry,
          description: meta.description,
          owner,
        });
      } else if (kind === "tools" && isDir) {
        // A folder tool is one entry, named by its manifest — the same shape
        // as a skill folder. Without this the directory fell through to the
        // bundle branch, which ignores it, so a tool an agent was actually
        // using did not appear on the page listing tools.
        const manifest = path.join(full, "tool.md");
        if (!fs.existsSync(manifest)) continue;
        const meta = read(manifest);
        out.push({
          path: `${prefix}${kind}/${rel}/tool.md`,
          name: meta.name || entry,
          description: meta.description,
          owner,
          transport: meta.transport,
          scriptArgs: meta.scriptArgs,
          ...(meta.transport === "graphql" ? { graphqlOps: graphqlTestOperationsOf(manifest) } : {}),
          ...(meta.transport === "grpc" ? { graphqlOps: grpcTestOperationsOf(manifest) } : {}),
          // Everything else in the folder, so the row can edit the code as
          // well as the definition. A tool is one thing; needing the file
          // tree to reach half of it is what made tools feel file-shaped.
          files: folderFiles(full, `${prefix}${kind}/${rel}`),
        });
      } else if (kind === "hooks" && isDir) {
        // A hook is a folder like a tool: hook.md says when it runs, run.mjs
        // what it does. Both are one row, so the code is a tab away.
        const manifest = path.join(full, "hook.md");
        if (!fs.existsSync(manifest)) continue;
        const meta = read(manifest);
        out.push({
          path: `${prefix}${kind}/${rel}/hook.md`,
          name: entry,
          description: meta.description,
          owner,
          files: folderFiles(full, `${prefix}${kind}/${rel}`),
        });
      } else if (isDir) {
        if (isBundle) scan(base, prefix, owner, rel, depth + 1);
      } else {
        // Reserved OKF filenames are bundle structure, not concepts. index.md
        // and log.md recur at every level of the tree, not just its root.
        if (isBundle && ["index.md", "log.md"].includes(entry)) continue;
        const meta = read(full);
        out.push({
          path: `${prefix}${kind}/${rel}`,
          // OKF's label first. `name` is ours and a slug — showing it meant the
          // list read "products" where the file said "Northwind price list".
          name: (isBundle && meta.title) || meta.name || entry,
          description: meta.description,
          owner,
          transport: meta.transport,
          scriptArgs: meta.scriptArgs,
          ...(kind === "tools" && meta.transport === "graphql" ? { graphqlOps: graphqlTestOperationsOf(full) } : {}),
          ...(kind === "tools" && meta.transport === "grpc" ? { graphqlOps: grpcTestOperationsOf(full) } : {}),
        });
      }
    }
  };

  scan(dir, "", null);
  // Hooks resolve from the workspace's hooks/ and the library only — an
  // agent's own folder is not looked in, so listing one there would lie.
  if (kind !== "hooks") for (const agent of agents) scan(path.join(dir, "agents", agent), $t("workspace.assets-page.agents", { agent: String(agent) }), agent);
  return out;
}

// The account library, listed alongside the workspace's own. An agent sees all
// three scopes merged at run time; splitting them across three pages made the
// reader do a join the platform could do for them.
function collectAccount(tenant: string, kind: Kind): Entry[] {
  if (!LIBRARY_KINDS.includes(kind as never)) return [];
  return listLibrary(tenant, kind as never).map((e) => {
    // A GraphQL tool reads as http to the library's list (it is one, to the
    // runtime); its own file says graphql, and its test needs the operations.
    const graphqlOps = kind === "tools" && e.transport === "http" ? graphqlTestOperationsOf(path.join(libraryDir(tenant, "tools"), e.path)) : undefined;
    // A WebSocket tool is one too (FOL-681): its file says so.
    const websocket = kind === "tools" && e.transport === "http" && !graphqlOps && read(path.join(libraryDir(tenant, "tools"), e.path))?.transport === "websocket";
    // A gRPC tool likewise (FOL-680).
    const grpcOps = kind === "tools" && e.transport === "http" && !graphqlOps ? grpcTestOperationsOf(path.join(libraryDir(tenant, "tools"), e.path)) : undefined;
    return {
      path: e.path,
      name: e.name || e.path,
      description: e.description,
      owner: null,
      account: true,
      // An account tool is the same kind of thing as a workspace one, so it
      // gets the same badge — without this an inherited tool rendered as a
      // bare name while the local one beside it said what it was.
      transport: graphqlOps ? "graphql" as const : websocket ? "websocket" as const : grpcOps ? "grpc" as const : e.transport,
      ...(graphqlOps ? { graphqlOps } : grpcOps ? { graphqlOps: grpcOps } : {}),
    };
  });
}

// memory/ and knowledge/ are OKF bundles, so a row can say what the spec says
// about it: its concept type, whether anyone confirmed it, whether it expired.
function okfBadges(dir: string, rel: string, kind: Kind, account = false) {
  if (kind !== "memory" && kind !== "knowledge") return null;
  const base = account ? libraryDir("default", kind as never) : dir;
  const doc = readDoc(path.join(base, path.dirname(rel)), path.basename(rel));
  if (!doc) return null;
  // One quiet type and the one state that matters most; every state is in
  // the hover title, so nothing the row used to say is lost.
  const states: { label: string; tone: "bad" | "warn" | "good" | "default" }[] = [
    ...(!doc.type ? [{ label: $t("workspace.assets-page.noTypeNotOkfConformant"), tone: "bad" as const }] : []),
    ...(doc.stale ? [{ label: $t("workspace.assets-page.staleSince", { staleAfter: String(doc.staleAfter) }), tone: "bad" as const }] : []),
    ...(doc.status !== "stable" ? [{ label: doc.status, tone: "warn" as const }] : []),
    ...(doc.trust === "unverified" ? [{ label: "unverified", tone: "warn" as const }] : []),
    // A machine wrote it. Distinct from unverified: a person's unchecked
    // note and a model's invention are not the same claim.
    ...(doc.generatedBy && !doc.generatedBy.startsWith("human:") && doc.generatedBy !== UNKNOWN_ACTOR ? [{ label: "machine-written", tone: "warn" as const }] : []),
    // All three tiers, not two: machine-confirmed is not the same visual
    // state as a plain stable concept nobody has questioned.
    ...(doc.trust === "human-reviewed" ? [{ label: `human-reviewed${doc.verifiedAt ? ` ${doc.verifiedAt.slice(0, 10)}` : ""}`, tone: "good" as const }] : []),
    ...(doc.trust === "machine-confirmed" ? [{ label: "machine-confirmed", tone: "default" as const }] : []),
  ];
  const top = states[0];
  return (
    <Tooltip label={[doc.type, ...states.map((x) => x.label)].filter(Boolean).join(" · ")}>
      <span className="inline-flex items-center gap-1.5">
        {doc.type && <Tag>{doc.type}</Tag>}
        {top && <Chip tone={top.tone}>{top.label.replace(/^human-reviewed .*/, "reviewed")}</Chip>}
        {states.length > 1 && <span className="text-xs text-fg-muted">+{states.length - 1}</span>}
      </span>
    </Tooltip>
  );
}

const KIND_ICON = { tools: Wrench, hooks: Webhook, skills: Sparkles, memory: Brain, knowledge: BookOpen, scripts: FileCode, state: Bookmark } as const;

/** Who in this workspace uses one entry: agent names, or a phrase for "all". */
interface Reach {
  /** Agents by name, or null when the answer is "every agent". */
  agents: string[] | null;
  /** Who turns a hook on at a level above one agent. */
  levels: string[];
  /** Same-named entries nearer an agent, which run instead of this one. */
  overriddenBy: Entry[];
  /** The shared entry this one runs instead of. */
  overrides: Entry | null;
}

function reachOf(e: Entry, kind: Kind, agents: AgentInfo[], all: Entry[], hookOn: Map<string, string[]>): Reach {
  // Nearest wins: an agent's own beats the workspace's beats the account's.
  const rank = (x: Entry) => (x.account ? 0 : x.owner ? 2 : 1);
  const twins = all.filter((x) => x !== e && x.name === e.name && (!x.owner || !e.owner || x.owner === e.owner));
  const overriddenBy = twins.filter((x) => rank(x) > rank(e));
  const overrides = twins.find((x) => rank(x) < rank(e)) ?? null;
  const base = { levels: [] as string[], overriddenBy, overrides };
  if (e.owner) return { ...base, agents: [e.owner] };
  switch (kind) {
    case "tools":
      return { ...base, agents: agents.filter((a) => a.ownTools.includes(e.name)).map((a) => a.name) };
    case "skills": {
      // No `skills:` list means every skill is offered.
      const on = agents.filter((a) => a.skills === null || a.skills.includes(e.name)).map((a) => a.name);
      return { ...base, agents: on.length === agents.length && agents.length > 0 ? null : on };
    }
    case "hooks": {
      const who = hookOn.get(`${e.account ? "account" : "workspace"}:${e.name}`) ?? [];
      return { ...base, agents: who.filter((w) => w !== "account" && w !== "workspace"), levels: who.filter((w) => w === "account" || w === "workspace") };
    }
    case "memory":
    case "knowledge":
    case "state":
      return { ...base, agents: null };
    default:
      return { ...base, agents: [] };
  }
}

function ReachLine({ r, kind }: { r: Reach; kind: Kind }) {
  const head =
    r.levels.length > 0 ? $t("workspace.assets-page.everyAgent") : r.agents === null ? $t("workspace.assets-page.everyAgent") : r.agents.length ? r.agents.join(", ") : <span className="text-fg-subtle">{kind === "scripts" ? "—" : $t("workspace.assets-page.noAgentYet")}</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="truncate">{head}</span>
      {r.overriddenBy.length > 0 && <Chip tone="warn">{$t("workspace.assets-page.overridden")}</Chip>}
    </span>
  );
}

function ReachPanel({ r, e, kind, workspace, qs }: { r: Reach; e: Entry; kind: Kind; workspace: string; qs: string }) {
  const agentHref = (a: string) => `/dashboard/${workspace}/agents/${a}${qs}`;
  const scopeOf = (x: Entry) => (x.account ? "shared" : x.owner ? $t("workspace.assets-page.sOwn", { owner: String(x.owner) }) : $t("workspace.assets-page.thisWorkspaceS"));
  const verb = kind === "tools" ? $t("workspace.assets-page.grantedTo") : kind === "hooks" ? $t("workspace.assets-page.turnedOnFor") : kind === "scripts" ? $t("workspace.assets-page.runBy") : $t("workspace.assets-page.readBy");
  return (
    <div className="space-y-6 text-sm">
      <section className="space-y-2">
        <h3 className="font-medium text-fg">{verb}</h3>
        {r.levels.length > 0 && (
          <p className="text-fg-muted">
            {$rich("workspace.assets-page.everyAgentFromHooks", { level: r.levels.includes("account") ? "account" : "workspace", span: (chunks) => <span className="font-mono">{chunks}</span> })}
          </p>
        )}
        {r.agents === null ? (
          <p className="text-fg-muted">
            {e.account ? $t("workspace.assets-page.everyAgentInEveryWorkspaceOf") : $t("workspace.assets-page.everyAgentInThisWorkspace")}
            {kind === "skills" && $t("workspace.assets-page.noneOfThemNarrowsItsSkills")}
          </p>
        ) : r.agents.length === 0 && r.levels.length === 0 ? (
          <p className="text-fg-muted">
            {kind === "tools" ? (
              <>{$rich("workspace.assets-page.noAgentHereHasGrantedIt", { name: e.name, span: (chunks) => <span className="font-mono">{chunks}</span> })}</>
            ) : kind === "hooks" ? (
              <>{$rich("workspace.assets-page.nobodyTurnsItOnYetAdd", { name: e.name, span: (chunks) => <span className="font-mono">{chunks}</span> })}</>
            ) : kind === "scripts" ? (
              $t("workspace.assets-page.aScriptRunsWhenAScript")
            ) : (
              $t("workspace.assets-page.noAgentHereLoadsIt")
            )}
          </p>
        ) : r.agents.length > 0 ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {r.agents.map((a) => (
              <li key={a}>
                <Link href={agentHref(a)} className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-sunken">
                  <span className="truncate font-medium text-fg">{a}</span>
                  <span className="text-xs text-fg-muted">{$t("workspace.assets-page.agent")}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {e.owner && <p className="text-xs text-fg-muted">{$t("workspace.assets-page.itSitsInSOwnFolder", { owner: e.owner })}</p>}
      </section>
      {(r.overriddenBy.length > 0 || r.overrides) && (
        <section className="space-y-2">
          <h3 className="font-medium text-fg">{$t("workspace.assets-page.overrides")}</h3>
          <ul className="space-y-2 text-fg-muted">
            {r.overriddenBy.map((x) => (
              <li key={x.path} className="flex flex-wrap items-center gap-2">
                <Chip tone="warn">{$t("workspace.assets-page.overridden")}</Chip> {$rich("workspace.assets-page.runsInsteadOfThisOne", { x: scopeOf(x), path: x.path, hasOwner: x.owner ? "yes" : "no", owner: x.owner ?? "", span: (chunks) => <span className="font-mono text-xs">{chunks}</span> })}.
              </li>
            ))}
            {r.overrides && (
              <li className="flex flex-wrap items-center gap-2">
                <Tag>{$t("workspace.assets-page.overrides2")}</Tag>{" "}{$t("workspace.assets-page.thisRunsInsteadOfThe", { scopeOf: scopeOf(r.overrides), name: e.name })}
              </li>
            )}
          </ul>
        </section>
      )}
      {e.account && (
        <p className="text-xs text-fg-muted">
          {$rich("workspace.assets-page.sharedFromTheAccountLibraryEditing2", { link: (chunks) => <Link href={`/dashboard/library?kind=${kind}${qs.replace("?", "&")}`} className="text-link hover:underline">{chunks}</Link> })}
        </p>
      )}
    </div>
  );
}

export default async function ProjectAssetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string }>;
  searchParams: Promise<{ tenant?: string; kind?: string }>;
}) {
  await requestLocale();
  const { workspace } = await params;
  const { tenant = "default", kind: rawKind } = await searchParams;
  const dir = workspaceDir(tenant, workspace);
  if (!fs.existsSync(dir)) notFound();

  const kind = (KINDS.includes(rawKind as Kind) ? rawKind : "skills") as Kind;
  const agentInfo = listAgents(tenant, workspace);
  const agents = agentInfo.map((a) => a.name);
  // Outer scope first — account, then workspace, then each agent's own. The
  // same order as the Files toggle and the sidebar. Search and paging are
  // the list's own (?q=, ?page=), over every entry.
  const all = [...collectAccount(tenant, kind), ...collect(dir, kind, agents)];
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";

  // Hooks: what the Test tab and Used by need — the event, who turns it on.
  const hooks = kind === "hooks" ? listWorkspaceHooks(tenant, workspace) : [];
  const hookBy = new Map(hooks.map((h) => [`${h.scope}:${h.name}`, h]));
  const hookOn = new Map(hooks.map((h) => [`${h.scope}:${h.name}`, h.onFor]));

  const Icon = KIND_ICON[kind];
  // Each kind has its own door in the sidebar (owner, 4 Dec 2026): no tabs here.
  const title = PAGE_TITLE[kind] ?? kind[0].toUpperCase() + kind.slice(1);

  const reach = new Map(all.map((e) => [e.path, reachOf(e, kind, agentInfo, all, hookOn)]));
  const scopeLabel = (e: Entry) => (e.account ? $t("workspace.assets-page.shared") : e.owner ? e.owner : $t("workspace.assets-page.workspace"));
  const badgesOf = (e: Entry) =>
    kind === "state" ? <Tag>{/\.([^./]+)$/.exec(e.path)?.[1].toUpperCase() ?? $t("workspace.assets-page.file")}</Tag>
    : okfBadges(dir, e.path, kind, e.account) ?? (e.transport ? <Tag>{e.transport === "http" ? "API" : e.transport}</Tag> : null);

  const items: AssetItem[] = all.map((e) => {
    const h = kind === "hooks" ? hookBy.get(`${e.account ? "account" : "workspace"}:${e.name}`) : undefined;
    return {
      path: e.path,
      name: e.name,
      description: e.description,
      kind,
      account: e.account,
      owner: e.owner,
      transport: e.transport,
      files: e.files,
      scriptArgs: e.scriptArgs,
      graphqlOps: e.graphqlOps,
      // The test resolves a tool by name, workspace first.
      overridden: kind === "tools" && e.account ? all.some((x) => !x.account && !x.owner && x.name === e.name) : undefined,
      hook: h ? { on: h.on, tool: h.tool, timeoutSec: h.timeoutSec, error: h.error, shadowed: h.shadowed, sample: h.on ? JSON.stringify(HOOK_SAMPLE[h.on], null, 2) : undefined } : undefined,
      badges: badgesOf(e),
      usedBy: <ReachPanel r={reach.get(e.path)!} e={e} kind={kind} workspace={workspace} qs={qs} />,
    };
  });

  const rows: Row[] = all.map((e) => ({
    key: assetOpenId(e),
    search: [e.name, e.description, e.path, e.transport ?? "", e.owner ?? "", e.account ? "shared" : ""].join(" "),
    href: `/dashboard/${workspace}/assets?kind=${kind}${qs.replace("?", "&")}&open=${encodeURIComponent(assetOpenId(e))}`,
    icon: <Icon />,
    name: e.name,
    // A state file's line is where agents find it; its size and change have columns.
    sub: kind === "state" ? (
      <>
        <span className="font-mono">{`workspace/${e.path}`}</span>
        {/* Size and date stay readable on a phone, where their columns are hidden. */}
        {e.size !== undefined && <span className="md:hidden"> · {humanSize(e.size)}</span>}
        {e.changed && <span className="sm:hidden"> · <LocalTime iso={e.changed} /></span>}
      </>
    ) : e.description || $t("workspace.assets-page.noDescription"),
    cells: kind === "state" ? {
      type: badgesOf(e),
      size: <span className="tabular-nums text-fg-secondary">{humanSize(e.size ?? 0)}</span>,
      changed: e.changed ? <LocalTime iso={e.changed} className="text-fg-secondary" /> : null,
    } : {
      type: badgesOf(e),
      scope: e.account ? <Tag>{scopeLabel(e)}</Tag> : <span className="text-fg-secondary">{scopeLabel(e)}</span>,
      used: <ReachLine r={reach.get(e.path)!} kind={kind} />,
    },
    action: <AssetMenu item={{ path: e.path, name: e.name, kind, account: e.account }} workspace={workspace} tenant={tenant} />,
  }));

  return (
    <Page>
      <AssetBrowser items={items} workspace={workspace} tenant={tenant} backLabel={title}>
      <PageHeader
        title={title}
        description={LINE[kind] ?? BLURB[kind]}
        actions={
          <>
            {kind === "state" ? (
              <CreateStateButton
                tenant={tenant}
                workspace={workspace}
                noun={$t("workspace.assets-page.stateNoun")}
                hint={$t("workspace.assets-page.stateHint")}
                formats={STATE_FORMATS.map((f) => ({ value: f.value, label: f.label, hint: f.hint }))}
              />
            ) : (
              <CreateButton
                kind={kind}
                tenant={tenant}
                workspace={workspace}
                agents={agents}
                variants={startFrom(kind)}
              />
            )}
          </>
        }
      />

        <ResourceList
          text={listText()}
          noMatch={listNoMatch()}
          id={`assets-${kind}`}
          search={$t("workspace.assets-page.search", { kind: title.toLowerCase() })}
          nameHeader={kind === "memory" || kind === "knowledge" ? $t("workspace.assets-page.document") : kind === "scripts" || kind === "state" ? $t("workspace.assets-page.file") : kind[0].toUpperCase() + kind.slice(1, -1)}
          columns={kind === "state" ? [
            { key: "type", header: $t("workspace.assets-page.type"), hide: "sm" },
            { key: "size", header: $t("workspace.assets-page.size"), hide: "md" },
            { key: "changed", header: $t("workspace.assets-page.changed"), hide: "sm" },
          ] : [
            { key: "type", header: $t("workspace.assets-page.type"), hide: "lg" },
            { key: "scope", header: $t("workspace.assets-page.scope"), hide: "sm" },
            { key: "used", header: kind === "tools" ? $t("workspace.assets-page.usedBy") : kind === "hooks" ? $t("workspace.assets-page.turnedOnFor") : $t("workspace.assets-page.reaches"), hide: "md" },
          ]}
          rows={rows}
          empty={
            <EmptyState
              icon={<Icon />}
              title={$t("workspace.assets-page.noInThisWorkspaceYet", { kind: title.toLowerCase() })}
              description={BLURB[kind]}
              // The way to the first one, where the page says there is none: the header's
              // create dialog, opened by ?create=; hidden for a viewer.
              action={kind !== "scripts" && (
                <CreateFirstLink
                  href={`/dashboard/${workspace}/assets?kind=${kind}&create=${kind}${qs.replace("?", "&")}`}
                  label={$t("components.create.new", { noun: kind === "state" ? $t("workspace.assets-page.stateNoun") : KIND_NOUN(kind) })}
                />
              )}
            />
          }
        />
      {kind === "tools" && <BuiltInTools agents={agentInfo} />}
      {kind === "hooks" && <HooksPanel tenant={tenant} workspace={workspace} />}
      </AssetBrowser>
    </Page>
  );
}
