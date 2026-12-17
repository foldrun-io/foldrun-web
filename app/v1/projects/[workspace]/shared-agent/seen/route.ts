// A person looked at the project's shared session, or entered it (FOL-688).
// POST { join?: true }: their last look moves to now, so "since you last
// looked" is the same in koder, the CLI and the dashboard; with `join`, the
// first entry is their join, and every member watching is told "<name>
// joined". Answers { joined, joinedAt, seenBefore } — seenBefore is when they
// last looked before this one (null: never).
//
// A person only, as the stream: signed in to the dashboard or their own
// `foldrun login` key, never a support view or another audience's session.
// Any member who may read the project; it starts nothing and costs nothing.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { rateLimit } from "@/platform/cache";
import fs from "node:fs";
import { workspaceDir } from "@/lib/store";
import { markSharedSeen, SharedProjectGone } from "@/platform/shared-agent";
import { projectOf, sharedRefusal } from "@/server/shared-agent";
import { requireStreamReader } from "@/server/shared-access";

/** Looks per person per hour: a koder window marks a look when it opens or leaves the session, not per line. */
const LOOKS = { limit: 600, windowSec: 3600 };

export async function POST(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  try {
    const { workspace } = await ctx.params;
    const who = await requireStreamReader(req);
    tenant = who.tenant;
    projectOf(workspace, tenant);
    const body = await req.json().catch(() => ({}));
    if (body !== null && typeof body !== "object") return refuse("expected { join?: true }", 400);
    const join = (body as { join?: unknown } | null)?.join;
    if (join !== undefined && typeof join !== "boolean") return refuse("join: true or false", 400);
    const tries = await rateLimit(`shared-seen:${who.actor.id}`, LOOKS.limit, LOOKS.windowSec);
    if (!tries.allowed) return refuse("too many looks at the shared session — try again later", 429);
    // Asked again under the project's lock: a look that waited behind a delete or rename writes nothing (review).
    const stillThere = () => fs.existsSync(workspaceDir(tenant, workspace));
    const out = await markSharedSeen(tenant, workspace, who.actor.id, { join: join === true, stillThere });
    return NextResponse.json({ ok: true, ...out }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof SharedProjectGone) return refuse(err.message, 404);
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
}
