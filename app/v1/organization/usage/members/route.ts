// What each member spent this period (FOL-596): the value of their metered work, plan-covered and wallet-paid, from
// the ledger's payer (FOL-595). An owner or admin sees the whole team and what is unattributed; anyone else only
// their own row. ?from=YYYY-MM-DD&to=YYYY-MM-DD, default the month so far.

import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { requireCaller, errorResponse, payerOf } from "@/server/api";
import { membersUsage } from "@/platform/usage-members";
import { listMembers } from "@/server/users";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const q = new URL(req.url).searchParams;
    const wide = (actor.role === "owner" || actor.role === "admin") && actor.workspaces === null;
    const only = wide ? undefined : await payerOf(tenant, actor);
    // A caller who is nobody's payer (a hand-made key) and not an admin has no row of their own.
    if (!wide && only === null) return versionedJson(req, { period: (await membersUsage(tenant, { from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, only: "\u0000" })).period, members: [], scope: "own" });
    const usage = await membersUsage(tenant, { from: q.get("from") ?? undefined, to: q.get("to") ?? undefined, only });
    const names = new Map((await listMembers(tenant)).map((m) => [m.id, m.email]));
    return versionedJson(req, { ...usage, scope: wide ? "team" : "own", members: usage.members.map((m) => ({ ...m, email: m.member ? (names.get(m.member) ?? null) : null })) });
  } catch (err) {
    return errorResponse(err);
  }
}
