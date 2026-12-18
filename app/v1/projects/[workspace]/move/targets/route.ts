import type { NextRequest } from "next/server";
import { errorResponse } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { movePerson, moveTargets } from "@/server/project-move";

export async function GET(req: NextRequest, { params }: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await params;
    const who = await movePerson(req, workspace);
    const organizations = await moveTargets(who, workspace, req.nextUrl.searchParams.get("q")?.trim() ?? "");
    return versionedJson(req, { organizations }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err, req);
  }
}
