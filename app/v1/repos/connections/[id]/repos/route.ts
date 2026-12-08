// The repositories one of the team's connections reaches (FOL-767), to pick
// one for a project. An editor's (whoever may link a project).
//
//   GET ?q= → { repos: [{ id, name, private, defaultBranch }] }
//
// Read live from the provider with a short-lived token: GitHub's is minted
// for this call with metadata read only; GitLab's is the connection's own.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePermission } from "@/server/api";
import { getRepoConnection } from "@/platform/repo-connections";
import { reposOf } from "@/server/repo-connect";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant } = await requirePermission(req, "workspace:write");
    const conn = await getRepoConnection(tenant, id);
    if (!conn) return refuse("no such connection", 404);
    const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 100);
    return NextResponse.json({ repos: await reposOf(conn, q, req) });
  } catch (err) {
    return errorResponse(err);
  }
}
