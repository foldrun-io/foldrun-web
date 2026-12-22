import { webhookHeaderPath } from "@/lib/webhook";
// The In/Out doors' data (owner, 6 Dec 2026): what a project reaches out to,
// read from its deployed files (core connections.ts), and the team's ways in.
// Read-only; names, hosts and paths only, never a secret's value.

import { flowStartHooks, resolveStartHooks } from "@/lib/start-hooks";
import fs from "node:fs";
import path from "node:path";
import { accountDir, listAccountFiles, listFlows, listWorkspaceFiles, listWorkspaces } from "@/lib/store";
import { readWorkspaceFileVia } from "@/lib/workspace-revisions";
import { projectConnections, readsConnections, type Connections } from "@/lib/connections";
import type { ScanFile } from "@/lib/scan";
import { apiOrigin, cloudagentOrigin } from "@/server/auth-flows";
import { brandAddress, brandApiOrigin, type Brand } from "@/server/brand";
import { gatewayUrl } from "@/server/gateway-keys";
import { a2aUrls } from "@/server/a2a-protocol";

/** The team's shelf (library/tools) and its AGENTS.md, as projectConnections reads them. */
function teamFiles(tenant: string): ScanFile[] {
  const root = accountDir(tenant);
  const out: ScanFile[] = [];
  for (const rel of listAccountFiles(tenant)) {
    if (!/^library\/tools\/[^/]+(?:\/tool)?\.md$/.test(rel)) continue;
    try {
      out.push({ path: rel, content: fs.readFileSync(path.join(root, rel), "utf8") });
    } catch {
      /* gone between list and read */
    }
  }
  // The team's config: AGENTS.md, else the older project.md, as the runner reads it.
  for (const name of ["AGENTS.md", "project.md"]) {
    try {
      out.push({ path: "team/AGENTS.md", content: fs.readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ root, name), "utf8") });
      break;
    } catch {
      /* none */
    }
  }
  return out;
}

/** `shelf`: the team's shared files, or `[]` for a caller scoped to some
 *  projects — the team's tool hosts and AGENTS.md hosts belong to every
 *  project, so they are not shown to a caller who may see only some. */
export async function workspaceConnections(tenant: string, workspace: string, shelf = teamFiles(tenant)): Promise<Connections> {
  const files: ScanFile[] = [...shelf];
  for (const rel of listWorkspaceFiles(tenant, workspace).filter(readsConnections)) {
    try {
      files.push({ path: rel, content: await readWorkspaceFileVia(tenant, workspace, rel) });
    } catch {
      /* unreadable: skipped, as check would report it */
    }
  }
  return projectConnections(files);
}

type WithProject<T, Project = string> = T & { project: Project };
export interface TeamConnections {
  remotes: WithProject<Connections["remotes"][number]>[];
  mcpServers: WithProject<Connections["mcpServers"][number], string | null>[];
  apis: WithProject<Connections["apis"][number], string | null>[];
  sites: WithProject<Connections["sites"][number]>[];
}

/** Organization tools have one row per library file. Project rows retain their own scope. */
export async function teamConnections(tenant: string, workspaces: string[] | null, project?: string, { legacyProjects = false } = {}): Promise<TeamConnections> {
  const shelf = workspaces === null ? teamFiles(tenant) : [];
  const organization = projectConnections(project === undefined && !legacyProjects ? shelf : []);
  const out: TeamConnections = {
    remotes: [],
    mcpServers: organization.mcpServers.map((x) => ({ ...x, project: null })),
    apis: organization.apis.map((x) => ({ ...x, project: null })),
    sites: [],
  };
  function addTools<T extends { file: string; agents: string[] }>(rows: WithProject<T, string | null>[], tools: T[], workspace: string) {
    for (const tool of tools) {
      if (!legacyProjects && tool.file.startsWith("library/")) {
        const shared = rows.find((r) => r.project === null && r.file === tool.file);
        if (shared) shared.agents = [...new Set([...shared.agents, ...tool.agents])];
        else rows.push({ ...tool, project: null });
      } else {
        rows.push({ ...tool, project: workspace });
      }
    }
  }
  for (const w of listWorkspaces(tenant)) {
    if (project !== undefined && w.name !== project) continue;
    if (workspaces !== null && !workspaces.includes(w.name)) continue;
    const c = await workspaceConnections(tenant, w.name, shelf);
    out.remotes.push(...c.remotes.map((x) => ({ ...x, project: w.name })));
    addTools(out.mcpServers, c.mcpServers, w.name);
    addTools(out.apis, c.apis, w.name);
    out.sites.push(...c.sites.map((x) => ({ ...x, project: w.name })));
  }
  return out;
}

export interface WaysIn {
  /** Where programs call: the REST API, its OpenAPI document, the MCP endpoint. */
  api: string;
  openapi: string;
  mcp: string;
  /** The run socket, with `<project>` where the project's name goes. */
  socket: string;
  /** The model API (`/v1/messages`, Anthropic format), at the gateway's address as API keys
   *  shows it for ANTHROPIC_BASE_URL; null where this install has no gateway. A model door, never an agent run. */
  messages: string | null;
  projects: {
    project: string;
    /** The run socket (GET, upgraded to a WebSocket). */
    socket: string;
    /** Flows started by a webhook or an email (names). */
    webhooks: string[];
    email: string[];
    /** Flows serving A2A: the card's URL and whether it is published. */
    a2a: { flow: string; card: string; published: boolean }[];
    /** Every flow's own way in, one row per flow and door (In/Out S1, FOL-786):
     *  the address without its token (the token is the flow's alone, shown
     *  on Flow endpoints to those who may see it), and the checks at the door. */
    endpoints: FlowEndpoint[];
  }[];
}

export interface FlowEndpoint {
  flow: string;
  door: "webhook" | "email" | "a2a";
  /** The address, no token: a webhook's or inbox's path, an A2A card's URL. */
  url: string;
  /** `filter:` written: only some deliveries start a run. */
  filter: boolean;
  /** `signature:` on a webhook flow: the scheme it verifies, else null. */
  signature: string | null;
  /** webhook.before hooks at the door (`hooks:` on a webhook flow), names as written. */
  hooks: string[];
  /** run.before hooks (on: run.before, In/Out S3) asked before each new run of the
   *  flow: the account's, the project's and the flow's own, in order. */
  startHooks: string[];
  /** Set when the run.before hooks cannot be worked out (a name with no hook, an unreadable AGENTS.md or flow): every start is refused until it is fixed. */
  startHooksProblem?: string;
  /** A2A only: published to outside agents (`a2a: publish: true`). */
  published?: boolean;
}

/** `origin`: the dashboard's address (publicOrigin for a request); the API's is FOLDRUN_PUBLIC_API_URL, else that.
 *  `brand`: the page's or request's own. On CloudAgent every address is
 *  CloudAgent's (owner, 6 Dec 2026: nothing on CloudAgent names a foldrun
 *  host), as the Settings page names them: the API at its API address, MCP
 *  and A2A on its dashboard address (MCP's OAuth issuer). */
export function waysIn(origin: string, tenant: string, workspaces: string[] | null, brand: Brand = "foldrun", req?: { headers: Headers }): WaysIn {
  // A CloudAgent install with no CloudAgent address set keeps foldrun's, as
  // every link does (publicOrigin, owner LOCK 4 Dec 2026: a partial setup moves nothing).
  const api = brandApiOrigin(brand) ?? apiOrigin() ?? origin;
  const app = (brand === "cloudagent" ? cloudagentOrigin() : null) ?? origin;
  const mcp = brand === "cloudagent" ? app : api;
  return {
    api: `${api}/v1`,
    openapi: `${api}/v1/openapi.json`,
    mcp: `${mcp}/v1/mcp`,
    socket: `${api.replace(/^http/, "ws")}/v1/projects/<project>/socket`,
    messages: ((gw) => (gw ? `${gw}/v1/messages` : null))(brandAddress(gatewayUrl(req), brand, "gateway")),
    projects: listWorkspaces(tenant)
      .filter((w) => workspaces === null || workspaces.includes(w.name))
      .map((w) => {
        // A flow's name as a string only: parseFlow keeps whatever YAML `name:` holds.
        // A project whose flows cannot be read lists none, rather than failing every page that asks.
        let flows: ReturnType<typeof listFlows> = [];
        try {
          flows = listFlows(tenant, w.name).filter((f) => typeof f.name === "string" && f.name);
        } catch {
          /* unreadable flows: no endpoints shown for this project */
        }
        return {
          project: w.name,
          socket: `${api.replace(/^http/, "ws")}/v1/projects/${encodeURIComponent(w.name)}/socket`,
          webhooks: flows.filter((f) => f.trigger === "webhook").map((f) => f.name),
          email: flows.filter((f) => f.trigger === "email").map((f) => f.name),
          a2a: flows.filter((f) => f.a2a).map((f) => ({ flow: f.name, card: a2aUrls(app, tenant, w.name, f.name).card, published: f.a2a!.publish === true })),
          endpoints: flows.flatMap((f) => endpointsOf(api, app, tenant, w.name, f)),
        };
      }),
  };
}

/** One flow's addresses (webhook, inbox, A2A card) and what each door checks. */
function endpointsOf(api: string, app: string, tenant: string, workspace: string, f: ReturnType<typeof listFlows>[number]): FlowEndpoint[] {
  const at = (kind: "webhook" | "email") => api + webhookHeaderPath(tenant, workspace, f.name, kind);
  const rows: FlowEndpoint[] = [];
  // The same resolver the doors use: a run.before hook named in the flow is not a webhook.before hook.
  const sh = startHooksOf(tenant, workspace, f);
  const startHooks = sh.names;
  const problem = sh.problem ? { startHooksProblem: sh.problem } : {};
  const named = Array.isArray(f.hooks) ? f.hooks.filter((h): h is string => typeof h === "string") : [];
  const checks = { filter: f.filter != null, signature: f.signature ?? null, hooks: named.filter((h) => !startHooks.includes(h)), startHooks, ...problem };
  if (f.trigger === "webhook") rows.push({ flow: f.name, door: "webhook", url: at("webhook"), ...checks });
  if (f.trigger === "email") rows.push({ flow: f.name, door: "email", url: at("email"), filter: checks.filter, signature: null, hooks: [], startHooks, ...problem });
  if (f.a2a) rows.push({ flow: f.name, door: "a2a", url: a2aUrls(app, tenant, workspace, f.name).card, filter: false, signature: null, hooks: [], startHooks, ...problem, published: f.a2a.publish === true });
  return rows;
}

/** One flow's own addresses, as waysIn gives them, from the flow a page has
 *  already read: no other project is listed for it (Codex). */
export function flowWayIn(origin: string, tenant: string, workspace: string, flow: ReturnType<typeof listFlows>[number], brand: Brand = "foldrun"): FlowEndpoint[] {
  const api = brandApiOrigin(brand) ?? apiOrigin() ?? origin;
  const app = (brand === "cloudagent" ? cloudagentOrigin() : null) ?? origin;
  return endpointsOf(api, app, tenant, workspace, flow);
}

/** The run.before hooks a flow's new runs ask, by name — and, when they cannot be
 *  worked out, why (every start is refused then; the page says so rather
 *  than "token only", Codex S3 r3). The page itself never fails on it. */
function startHooksOf(tenant: string, workspace: string, flow: { hooks?: unknown; frontUnreadable?: true; frontProblems?: string[] }): { names: string[]; problem?: string } {
  try {
    const r = resolveStartHooks({ tenant, workspace, targetHooks: flowStartHooks(flow) });
    return { names: r.hooks.map((h) => h.name), ...(r.problems.length ? { problem: r.problems.join("; ") } : {}) };
  } catch (err) {
    return { names: [], problem: err instanceof Error ? err.message : String(err) };
  }
}
