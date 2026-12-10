// The In/Out doors' data (owner, 6 Dec 2026): what a project reaches out to,
// read from its deployed files (core connections.ts), and the team's ways in.
// Read-only; names, hosts and paths only, never a secret's value.

import fs from "node:fs";
import path from "node:path";
import { accountDir, listAccountFiles, listFlows, listWorkspaceFiles, listWorkspaces } from "@/lib/store";
import { readWorkspaceFileVia } from "@/lib/workspace-revisions";
import { projectConnections, readsConnections, type Connections } from "@/lib/connections";
import type { ScanFile } from "@/lib/scan";
import { apiOrigin, cloudagentOrigin } from "@/server/auth-flows";
import { brandApiOrigin, type Brand } from "@/server/brand";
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
      out.push({ path: "team/AGENTS.md", content: fs.readFileSync(path.join(root, name), "utf8") });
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

type WithProject<T> = T & { project: string };
export interface TeamConnections {
  remotes: WithProject<Connections["remotes"][number]>[];
  mcpServers: WithProject<Connections["mcpServers"][number]>[];
  apis: WithProject<Connections["apis"][number]>[];
  sites: WithProject<Connections["sites"][number]>[];
}

/** Every project the caller may see (`workspaces` null: all), one row per project and connection. */
export async function teamConnections(tenant: string, workspaces: string[] | null): Promise<TeamConnections> {
  const shelf = workspaces === null ? teamFiles(tenant) : [];
  const out: TeamConnections = { remotes: [], mcpServers: [], apis: [], sites: [] };
  for (const w of listWorkspaces(tenant)) {
    if (workspaces !== null && !workspaces.includes(w.name)) continue;
    const c = await workspaceConnections(tenant, w.name, shelf);
    out.remotes.push(...c.remotes.map((x) => ({ ...x, project: w.name })));
    out.mcpServers.push(...c.mcpServers.map((x) => ({ ...x, project: w.name })));
    out.apis.push(...c.apis.map((x) => ({ ...x, project: w.name })));
    out.sites.push(...c.sites.map((x) => ({ ...x, project: w.name })));
  }
  return out;
}

export interface WaysIn {
  /** Where programs call: the REST API, its OpenAPI document, the MCP endpoint. */
  api: string;
  openapi: string;
  mcp: string;
  projects: {
    project: string;
    /** The run socket (GET, upgraded to a WebSocket). */
    socket: string;
    /** Flows started by a webhook or an email: their addresses (with tokens) are on Triggers. */
    webhooks: string[];
    email: string[];
    /** Flows serving A2A: the card's URL and whether it is published. */
    a2a: { flow: string; card: string; published: boolean }[];
  }[];
}

/** `origin`: the dashboard's address (publicOrigin for a request); the API's is FOLDRUN_PUBLIC_API_URL, else that.
 *  `brand`: the page's or request's own. On CloudAgent every address is
 *  CloudAgent's (owner, 6 Dec 2026: nothing on CloudAgent names a foldrun
 *  host), as the Settings page names them: the API at its API address, MCP
 *  and A2A on its dashboard address (MCP's OAuth issuer). */
export function waysIn(origin: string, tenant: string, workspaces: string[] | null, brand: Brand = "foldrun"): WaysIn {
  const api = brandApiOrigin(brand) ?? apiOrigin() ?? origin;
  const app = (brand === "cloudagent" ? cloudagentOrigin() : null) ?? origin;
  const mcp = brand === "cloudagent" ? app : api;
  return {
    api: `${api}/v1`,
    openapi: `${api}/v1/openapi.json`,
    mcp: `${mcp}/v1/mcp`,
    projects: listWorkspaces(tenant)
      .filter((w) => workspaces === null || workspaces.includes(w.name))
      .map((w) => {
        // A flow's name as a string only: parseFlow keeps whatever YAML `name:` holds.
        const flows = listFlows(tenant, w.name).filter((f) => typeof f.name === "string" && f.name);
        return {
          project: w.name,
          socket: `${api.replace(/^http/, "ws")}/v1/workspaces/${encodeURIComponent(w.name)}/socket`,
          webhooks: flows.filter((f) => f.trigger === "webhook").map((f) => f.name),
          email: flows.filter((f) => f.trigger === "email").map((f) => f.name),
          a2a: flows.filter((f) => f.a2a).map((f) => ({ flow: f.name, card: a2aUrls(app, tenant, w.name, f.name).card, published: f.a2a!.publish === true })),
        };
      }),
  };
}
