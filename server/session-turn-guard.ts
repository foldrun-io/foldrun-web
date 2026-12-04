// A koder session's own cloud turn (FOL-466) holds its owner's session and grants: only that owner speaks to it as the
// person — a message into the running step, an answer to its question. Anyone else messages the session
// (POST …/sessions/<context>/messages), which the turn reads as that session's data. One check for every such door.

import { NextResponse } from "next/server";
import { cliLoginPerson, refuse } from "@/server/api";
import type { Actor } from "@/server/auth";
import { sessionTurnOf } from "@/platform/session-turns";
import type { RunRecord } from "@/lib/store";

export async function sessionTurnRefusal(tenant: string, actor: Actor, run: Pick<RunRecord, "id" | "context">): Promise<NextResponse | null> {
  if (run.context?.session !== true) return null;
  const turn = await sessionTurnOf(tenant, run.id);
  if (!turn) return null;
  const person = actor.kind === "user" ? actor.id : (await cliLoginPerson(tenant, actor))?.id;
  if (turn.owner === person) return null;
  return refuse("this run is a koder session's own turn: only its owner speaks to it as the person — message the session instead (POST …/sessions/<context>/messages)", 403);
}
