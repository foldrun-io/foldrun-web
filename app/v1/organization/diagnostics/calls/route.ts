import { versionedJson } from "@/server/api-version";
// The newest model calls of this account through the gateway, one row each:
// when, client, model, status, time, tokens, tools offered and called, how
// many in one reply, repeated, tool errors, stop reason. Counts and words only
// — never what was said or done (FOL-581). ?days=1&client=&model=&parallel=2&errors=1&limit=100
// The whole account's calls: a member or key limited to some workspaces is
// refused (FOL-650).

import { NextRequest } from "next/server";
import { requireAccountWide, errorResponse } from "@/server/api";
import { intParam } from "@/server/query";
import { recentGatewayCalls } from "@/platform/gateway-calls";

export const dynamic = "force-dynamic";
const WORD = /^[A-Za-z0-9._-]{1,64}$/;

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "project:read");
    const q = req.nextUrl.searchParams;
    const pick = (k: string) => { const v = q.get(k); return v && WORD.test(v) ? v : undefined; };
    const calls = await recentGatewayCalls(tenant, {
      days: intParam(q.get("days"), 1, 1, 14), client: pick("client"), model: pick("model"),
      minParallel: intParam(q.get("parallel"), 0, 0, 50) || undefined, errorsOnly: q.get("errors") === "1",
      limit: intParam(q.get("limit"), 100, 1, 500),
    });
    return versionedJson(req, { calls });
  } catch (err) {
    return errorResponse(err);
  }
}
