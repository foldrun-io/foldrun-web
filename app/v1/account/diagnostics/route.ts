// How this account's model calls through the gateway went (FOL-581): totals by
// client and model over a window, with latency, failures, rate limits, tool
// calls, parallel tool replies, repeated calls and tool errors. Counts only.
// ?days=7 (1–14). Read by the dashboard's Diagnostics page and `foldrun usage --calls`.
// The whole account's calls: a member or key limited to some workspaces is
// refused (FOL-650).

import { NextRequest, NextResponse } from "next/server";
import { requireAccountWide, errorResponse } from "@/server/api";
import { intParam } from "@/server/query";
import { gatewaySummary } from "@/platform/gateway-calls";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "workspace:read");
    const days = intParam(req.nextUrl.searchParams.get("days"), 7, 1, 14);
    return NextResponse.json(await gatewaySummary(tenant, days));
  } catch (err) {
    return errorResponse(err);
  }
}
