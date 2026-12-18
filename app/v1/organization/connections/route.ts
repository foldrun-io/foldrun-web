// GET /v1/organization/connections — every project's outward connections in one
// list, each row naming its project (server/connections.ts): the team's Out
// doors. A member or key scoped to some projects sees only those.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission } from "@/server/api";
import { teamConnections } from "@/server/connections";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:read");
    return NextResponse.json(await teamConnections(tenant, actor.workspaces));
  } catch (err) {
    return errorResponse(err);
  }
}
