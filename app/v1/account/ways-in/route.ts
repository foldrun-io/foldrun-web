// GET /v1/account/ways-in — the team's ways in (docs: doors.md), with its real
// addresses: the REST API and its OpenAPI document, the MCP endpoint, and per
// project the run socket, the flows a webhook or an email starts, and the
// flows served over A2A with their card URLs. No token: webhook and email
// addresses carry one and are shown, with it, on each project's Flow
// endpoints page. A member or key scoped to some projects sees only those.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requirePermission } from "@/server/api";
import { waysIn } from "@/server/connections";
import { cloudagentOrigin, publicOrigin } from "@/server/auth-flows";
import { hostBrand } from "@/server/brand";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "workspace:read");
    const brand = hostBrand(req);
    // On CloudAgent (its Host is on the install's own list, so believed) with no
    // CloudAgent address configured: that host, never the install's foldrun one.
    const origin = brand === "cloudagent" && !cloudagentOrigin() ? `https://${req.headers.get("host")}` : publicOrigin(req);
    return NextResponse.json(waysIn(origin, tenant, actor.workspaces, brand, req));
  } catch (err) {
    return errorResponse(err);
  }
}
