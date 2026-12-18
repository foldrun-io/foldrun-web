import type { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { movePerson } from "@/server/project-move";
import { moveDetail, moveError, moveResponseInit, requireMoveVersion } from "@/server/project-move-offers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireMoveVersion(req);
    const { tenant } = await movePerson(req);
    return versionedJson(req, await moveDetail(tenant, (await params).id), moveResponseInit(req));
  } catch (err) {
    return moveError(req, err);
  }
}
