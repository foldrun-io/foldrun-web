import { NextRequest } from "next/server";
import { errorResponse, refuse, requireCaller } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { requireWorkspace } from "@/lib/storage";
import { projectSourceLinks } from "@/server/source-links";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const file = req.nextUrl.searchParams.get("path");
    if (!file) return refuse("expected a source path", 400);
    if (file.startsWith("library/")) return refuse("unknown project document", 404);
    const result = projectSourceLinks(tenant, workspace, file, actor.workspaces === null);
    return result ? versionedJson(req, result) : refuse("unknown project document", 404);
  } catch (err) {
    return errorResponse(err);
  }
}
