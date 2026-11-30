// A project's conversations (FOL-236): every conversation its runs belong
// to, the most recently used first — its id (what `context` names on a run,
// and what `foldrun code --context` takes), how many turns became runs, and
// its last turn. Test runs and outside agents' (A2A) conversations are not
// listed. Reading needs a member of the project.
//
// One list, local and cloud (FOL-461, foldrun-infra
// docs/session-messaging-plan.md design 8): the sessions clients registered
// (a turn on a person's own computer makes no run, so this is how a laptop's
// session is seen) merged with the run-backed ones. Each says whose it is
// (`owner`, `mine`), where it runs (`place`, as its client last said —
// shown, never trusted), whether it is `live` (a heartbeat in the last 30
// seconds) and when it was last `seenAt`; `legacy: true` for one used before
// sessions had owners. A registered session with no run yet has turns 0 and
// lastRun/lastStatus null.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireCaller } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { SESSIONS_LIMIT } from "@/lib/conversation";
import { principalOf } from "@/server/session-owner";
import { projectSessions } from "@/server/sessions-list";

type Ctx = { params: Promise<{ workspace: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const raw = req.nextUrl.searchParams.get("limit");
    const limit = raw && /^\d+$/.test(raw) ? Math.min(SESSIONS_LIMIT, Math.max(1, Number(raw))) : 50;
    return NextResponse.json({ sessions: await projectSessions(tenant, workspace, limit, (await principalOf(tenant, actor, workspace)).owner) });
  } catch (err) {
    return errorResponse(err);
  }
}
