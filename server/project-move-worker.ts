import { forgetWorkspaceInGrants } from "@/server/mcp-oauth";
import { opsError } from "@/lib/ops-log";
import { advanceProjectMove, MoveExecutionError, projectMoveJobs, switchMove } from "@/platform/project-move-worker";
import type { MoveOffer } from "@/platform/project-move-offers";
import { managesOrganization } from "@/server/project-move";
import { assertMoveRoster, checkMoveExecution } from "@/server/project-move-offers";
import { standingIn, withPeople, type UserRecord } from "@/server/users";
import { withMoveProjectLocks } from "@/server/workspace-cap";

function assertApprovals(move: MoveOffer, users: readonly UserRecord[]) {
  const approvals = [
    [move.source, move.sourceActor, move.sourceStay],
    [move.target!, move.acceptedBy!, move.acceptedStay],
    ...(move.confirmedBy ? [[move.source, move.confirmedBy, move.confirmedStay]] : []),
    ...(move.proposedBy ? [[move.target!, move.proposedBy, move.proposedStay]] : []),
  ] as const;
  for (const [tenant, actor, stay] of approvals) {
    const standing = standingIn(users, tenant!, actor!);
    if (!standing || !managesOrganization(standing) || standing.stay !== stay) {
      throw new MoveExecutionError("target_changed", "An approver is no longer authorized for this move.", 403);
    }
  }
}

let working = false;
export async function runProjectMoveJobs() {
  if (working) return;
  working = true;
  try {
    for (const id of await projectMoveJobs()) {
      await advanceProjectMove(id, {
        retireGrants: async (move) => { await forgetWorkspaceInGrants(move.source, move.project); },
        verify: async (move) => {
          await withPeople(async (users) => assertApprovals(move, users));
          await checkMoveExecution(move);
        },
        cutover: async (move: MoveOffer) => {
          await withMoveProjectLocks(move.source, move.project, move.target!, move.targetProject ?? move.project, async () => {
            await checkMoveExecution(move);
            await withPeople(async (users, tx) => {
              assertApprovals(move, users);
              assertMoveRoster(move, users);
              await switchMove(tx!, move);
            });
          });
        },
      }).catch((err) => opsError("project_moves.worker_failed", err, { moveId: id }));
    }
  } finally {
    working = false;
  }
}
