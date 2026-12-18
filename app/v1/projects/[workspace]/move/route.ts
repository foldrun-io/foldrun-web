import type { NextRequest } from "next/server";
import { pinnedBefore, PROJECT_MOVE_VERSION, versionedJson } from "@/server/api-version";
import { ApiError, versionedRefusal } from "@/server/api";
import { jsonObject } from "@/server/body";
import { movePerson, previewProjectMove } from "@/server/project-move";
import { moveError, moveResponseInit, parseMoveDestination, requireMoveVersion, sendMove } from "@/server/project-move-offers";

export async function POST(req: NextRequest, { params }: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await params;
    const previewOnly = pinnedBefore(req, PROJECT_MOVE_VERSION);
    const legacyPerson = previewOnly ? await movePerson(req, workspace) : undefined;
    const body = await jsonObject(req);
    if (body.preview === true) {
      const who = legacyPerson ?? await movePerson(req, workspace);
      const to = body.to as { organizationId?: unknown } | null;
      if (!to || typeof to.organizationId !== "string" || !to.organizationId) throw new ApiError("to.organizationId is required.", 400);
      return versionedJson(req, await previewProjectMove(who, workspace, to.organizationId), moveResponseInit(req));
    }
    if (previewOnly) {
      return versionedRefusal(req, "Sending project move offers is coming later. Set preview to true.", 400, { code: "move_preview_required" });
    }
    requireMoveVersion(req, true);
    if (body.preview !== undefined && body.preview !== false) throw new ApiError("preview must be a boolean.", 400);
    const who = await movePerson(req, workspace);
    const { body: receipt, init } = await sendMove(req, who, workspace, parseMoveDestination(body.to));
    return versionedJson(req, receipt, init);
  } catch (err) {
    return moveError(req, err);
  }
}
