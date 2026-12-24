// A project's conversations (FOL-236): every conversation its runs belong
// to, the most recently used first — its id (what `context` names on a run,
// and what `foldrun code --context` takes), how many turns became runs, and
// its last turn. Test runs and outside agents' (A2A) conversations are not
// listed. A turn on a person's own computer makes no run, so a conversation
// held only there is not in `sessions`; `registered` has every koder session
// opened in the project, on a computer or in the cloud, with whose it is
// (FOL-437): where a message can go. Reading needs a member of the project.

import { NextRequest, NextResponse } from "next/server";
import { cliLoginPerson, errorResponse, requireCaller } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { contextKey, listSessions, sessionNames, SESSIONS_LIMIT } from "@/lib/conversation";
import { listRegistered } from "@/platform/code-sessions";
import { SessionMessagesUnavailable } from "@/platform/session-messages";
import { memberNames } from "@/server/member-names";

type Ctx = { params: Promise<{ workspace: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    requireWorkspace(tenant, workspace);
    const raw = req.nextUrl.searchParams.get("limit");
    const limit = raw && /^\d+$/.test(raw) ? Math.min(SESSIONS_LIMIT, Math.max(1, Number(raw))) : 50;
    const rows = await listRegistered(tenant, workspace, limit).catch((err) => {
      // No database, no registry: the conversations are still listed.
      if (err instanceof SessionMessagesUnavailable) return [];
      throw err;
    });
    const person = rows.length ? (actor.kind === "user" ? actor.id : (await cliLoginPerson(tenant, actor))?.id) : undefined;
    const who = memberNames(tenant);
    const names = rows.length ? sessionNames(tenant, workspace) : new Map<string, { name: string }>();
    const registered = [];
    for (const r of rows) registered.push({ context: r.context, name: names.get(contextKey(r.context))?.name ?? null, by: await who(r.owner), mine: r.owner === person, lastSeenAt: r.lastSeenAt });
    return NextResponse.json({ sessions: listSessions(tenant, workspace, limit), registered });
  } catch (err) {
    return errorResponse(err);
  }
}
