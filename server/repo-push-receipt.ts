import { withSourceLock } from "@/lib/source-lock";
import { flushRevisions, sourceOperationCommitted } from "@/lib/workspace-revisions";
import type { PushJob } from "@/platform/repo-push";

export const pushOperationId = (job: PushJob) => "push-" + job.id;

export function interruptedPushResult(job: PushJob) {
  return withSourceLock(job.tenant, job.project, async () => {
    const scope = { tenant: job.tenant, workspace: job.project };
    const { pending } = await flushRevisions(scope);
    if (await sourceOperationCommitted(scope.tenant, scope.workspace, pushOperationId(job))) return { status: "success" };
    if (pending) throw new Error("Revision publication pending");
    return { status: "failed", reason: "Worker interrupted before recording a deploy revision." };
  }, { ownershipChange: true });
}
