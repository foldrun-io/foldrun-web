import { publicBody } from "@/server/public-names";
import { routedPath } from "@/server/legacy-routes";
import { versionedJson } from "@/server/api-version";
// The account's compute at every level: the pool its running steps may hold
// together and the most one step may hold (cores, GiB and disk), each
// workspace's and live run's own pool and what it holds, and the steps
// waiting for room. The same figures Settings shows and the room gate
// enforces (platform limits.ts, pod-room.ts). A step past the pool waits —
// with no time limit, in the queue once nothing else of its run is running —
// and starts in turn; a step bigger than the pool or the step maximum fails
// at once. `runsWaiting`: how many runs wait for their turn and the most
// that may before a new one is refused (FOL-100).

import { NextRequest } from "next/server";
import { requireCaller, errorResponse } from "@/server/api";
import { accountCompute, computeHeld, roomWaiting, waitingRunCount, waitingRunsCap, workspaceCompute } from "@/platform/limits";
import { listWorkspaces } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    // The pool is the account's; what is held is summed over the caller's
    // workspaces only, as /v1/organization/usage is.
    // Every level (27 Oct 2026): the account's pool, each workspace's own
    // pool and what its steps hold, and each live run with a pool of its
    // own or anything held.
    const held = computeHeld(tenant, actor.workspaces);
    const names = listWorkspaces(tenant).map((w) => w.name).filter((n) => !actor.workspaces || actor.workspaces.includes(n));
    // The account's limit on runs waiting for their turn (FOL-100): new runs
    // are refused while this many wait. The count is the account's, so a
    // caller scoped to some workspaces gets the limit and not the count.
    const cap = await waitingRunsCap(tenant);
    return versionedJson(req, publicBody(req, {
      compute: await accountCompute(tenant),
      inUse: held.total,
      workspaces: names.map((workspace) => ({ workspace, pool: workspaceCompute(tenant, workspace), inUse: held.workspaces[workspace] ?? { vcpu: 0, memGiB: 0, diskGiB: 0, steps: 0 } })),
      runs: held.runs,
      waiting: roomWaiting(tenant, actor.workspaces),
      runsWaiting: {
        waiting: actor.workspaces ? null : waitingRunCount(tenant),
        limit: cap.limit,
        source: cap.source,
        ...(cap.slots !== undefined ? { slots: cap.slots } : {}),
      },
    }, routedPath(req)));
  } catch (err) {
    return errorResponse(err);
  }
}
