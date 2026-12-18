import type { NextRequest } from "next/server";
import { ApiError, errorResponse, versionedRefusal } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { jsonObject } from "@/server/body";
import { movePerson, previewProjectMove } from "@/server/project-move";

export async function POST(req: NextRequest, { params }: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await params;
    const who = await movePerson(req, workspace);
    const body = await jsonObject(req);
    if (body.preview !== true) {
      return versionedRefusal(req, "Sending project move offers is coming later. Set preview to true.", 400, { code: "move_preview_required" });
    }
    const to = body.to as { organizationId?: unknown } | null;
    if (!to || typeof to.organizationId !== "string" || !to.organizationId) {
      throw new ApiError("to.organizationId is required.", 400);
    }
    return versionedJson(req, await previewProjectMove(who, workspace, to.organizationId), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return errorResponse(err, req);
  }
}
