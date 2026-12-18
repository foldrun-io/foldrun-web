import type { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { jsonObject } from "@/server/body";
import { movePerson } from "@/server/project-move";
import { decideMove, moveError, requireMoveVersion } from "@/server/project-move-offers";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireMoveVersion(req, true);
    const who = await movePerson(req, undefined, { cliLogin: false });
    const { body, init } = await decideMove(req, who, (await params).id, await jsonObject(req));
    return versionedJson(req, body, init);
  } catch (err) {
    return moveError(req, err);
  }
}
