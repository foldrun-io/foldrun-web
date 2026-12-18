// The shared sessions you can reach (FOL-688): in every team you are in, each
// project with a shared session you may read, with who is running a turn and
// what others did since you last looked (turns sent and ended, revisions
// published, joins). What koder says when it starts, `foldrun sessions shared
// list` and the dashboard's "Shared sessions" show. `current` marks the team
// the asking credential is for; another team's is opened from the dashboard
// by switching to it, or from koder with that team's own sign-in.
//
// A person: signed in to the dashboard, or their own `foldrun login` key.
// A key made by hand, a support view and the operator console are refused.

import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { rateLimit } from "@/platform/cache";
import { requireSelf } from "@/server/invite-reach";
import { SharedAgentUnavailable } from "@/platform/shared-agent";
import { sharedOverviewFor } from "@/server/shared-agent";

/** Reads per person per hour: koder asks once when it starts, the dashboard once per overview load. */
const READS = { limit: 600, windowSec: 3600 };

export async function GET(req: NextRequest) {
  try {
    const { actor, from } = await requireSelf(req);
    const tries = await rateLimit(`shared-overview:${actor.id}`, READS.limit, READS.windowSec);
    if (!tries.allowed) return refuse("too many reads of your shared sessions — try again later", 429);
    try {
      return versionedJson(req, { sessions: await sharedOverviewFor(actor.id, from.tenant) }, { headers: { "cache-control": "no-store" } });
    } catch (err) {
      // No platform database (a laptop install): no shared sessions, said as an empty list.
      if (err instanceof SharedAgentUnavailable) return versionedJson(req, { sessions: [] }, { headers: { "cache-control": "no-store" } });
      throw err;
    }
  } catch (err) {
    return errorResponse(err);
  }
}
