// GET /v1/organization/connections — every project's outward connections in one
// list, with each organization tool listed once (server/connections.ts): the team's Out
// doors. A member or key scoped to some projects sees only those.

import type { NextRequest } from "next/server";
import { errorResponse, requirePermission } from "@/server/api";
import { teamConnections } from "@/server/connections";
import { ORGANIZATION_CONNECTIONS_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:read");
    const legacyProjects = pinnedBefore(req, ORGANIZATION_CONNECTIONS_VERSION);
    return versionedJson(req, await teamConnections(tenant, actor.workspaces, undefined, { legacyProjects }));
  } catch (err) {
    return errorResponse(err);
  }
}
