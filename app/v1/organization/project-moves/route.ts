import type { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { ApiError } from "@/server/api";
import { movePerson } from "@/server/project-move";
import { moveError, moveResponseInit, moveList, requireMoveVersion } from "@/server/project-move-offers";

export async function GET(req: NextRequest) {
  try {
    requireMoveVersion(req);
    const who = await movePerson(req);
    const { searchParams } = req.nextUrl;
    const direction = searchParams.get("direction");
    if (direction !== "incoming" && direction !== "outgoing") throw new ApiError("direction must be incoming or outgoing.", 400);
    return versionedJson(req, await moveList(who.tenant, direction, searchParams.get("cursor") ?? undefined), moveResponseInit(req));
  } catch (err) {
    return moveError(req, err);
  }
}
