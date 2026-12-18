// GET /v1/projects/<ws>/connections — what this project reaches out to,
// read from its deployed files: outside A2A agents (remotes:), MCP servers,
// APIs and services (HTTP, GraphQL, gRPC, WebSocket), and the sites network:
// adds (server/connections.ts). Every role may read it; names, hosts and
// paths only, never a header or a secret's value.

import type { NextRequest } from "next/server";
import { errorResponse, refuse, requirePermission } from "@/server/api";
import { listWorkspaces } from "@/lib/store";
import { versionedJson } from "@/server/api-version";
import { workspaceConnections } from "@/server/connections";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:read");
    if (!listWorkspaces(tenant).some((w) => w.name === workspace)) return refuse(`no such project: ${workspace}`, 404);
    return versionedJson(req, await workspaceConnections(tenant, workspace, actor.workspaces === null ? undefined : []));
  } catch (err) {
    return errorResponse(err);
  }
}
