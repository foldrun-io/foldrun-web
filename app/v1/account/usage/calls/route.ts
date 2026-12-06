// What single model calls cost, as the platform metered them (6 Dec 2026, owner: "platform shows the cost it needs
// to be pulled from platform"): koder reads its own turns' calls here, by the ids the gateway handed back on each
// reply (the foldrun-call-id header), and shows what each request was charged beside the provider's list price.

import { NextRequest } from "next/server";
import { requireCaller, errorResponse, ApiError } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { billing } from "@/platform/billing";
import { callCosts } from "@/platform/model-usage";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    // A call's row names no project, so a caller held to some projects cannot be shown only theirs: refused (Codex).
    if (actor.workspaces !== null) throw new ApiError("what single calls cost is account-wide — a key or member held to some projects cannot read it", 403);
    const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!ids.length) throw new ApiError("ids: one or more call ids, comma separated (the foldrun-call-id header of each reply)", 400);
    if (ids.length > 100) throw new ApiError("ids: at most 100 at a time", 400);
    const margin = billing().meterRates?.()?.margin;
    const calls = await callCosts(tenant, ids, typeof margin === "number" && margin >= 1 ? margin : 1);
    return versionedJson(req, { calls });
  } catch (err) {
    return errorResponse(err);
  }
}
