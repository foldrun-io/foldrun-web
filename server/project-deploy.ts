import { schemaKindOf } from "@/lib/frontmatter-fields";
import { readRepoLink } from "@/platform/repo-links";
import { NextResponse } from "next/server";
import { withSourceLock } from "@/lib/source-lock";
import { flushRevisions } from "@/lib/workspace-revisions";
import { evaluateDeployed } from "@/lib/evals";
import { refuseWith } from "./api";
import { randomUUID } from "node:crypto";
import { deliverDeployEvents } from "./deploy-event-worker";
import { deployWorkspace, planDeploy } from "@/lib/deploy";
import type { DeployFile } from "@/lib/store";
import { withProjectRoom } from "./workspace-cap";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite } from "./workspace-policy";
import { deployBefore } from "./deploy-hooks";
import type { Actor } from "./auth";

// Answer validation failures before calling any project hooks. Check again
// on apply in case the live files changed while the hooks ran.
function refusedPlan(plan: ReturnType<typeof planDeploy>) {
  const { issues, warnings, blockedBy } = plan;
  return refuseWith(
    issues.length
      ? `${issues.length} problem${issues.length === 1 ? "" : "s"} did not check out — nothing was deployed`
      : `runs are in flight (${blockedBy.join(", ")}) — nothing was deployed; try again when they finish`,
    422,
    { ok: false, reason: issues.length ? "did not check out" : "runs in flight", issues, warnings, blockedBy },
  );
}

export async function applyProjectDeploy({ tenant, workspace, actor, files, commit, force = false, keepSkillAssets = false, expectRemoved, git }: {
  tenant: string; workspace: string; actor: Pick<Actor, "kind" | "name" | "role">;
  files: DeployFile[]; commit: string | null; force?: boolean; keepSkillAssets?: boolean; expectRemoved?: string[];
  git?: { operationId?: string; source: Record<string, string>; confirmedRemoved: string[] | null; applyCurrent<T>(write: () => T): Promise<T> };
}) {
  // The deployed AGENTS.md may not change the workspace's policy keys
  // past an editor (server/workspace-policy.ts, 30 Oct 2026); a deploy
  // that makes the workspace already needed project:manage above, and
  // still meets the published-flow checks (FOL-112): a new workspace's
  // published flow with a secret-and-code agent needs accept_risk too.
  // The plan's schedules and A2A (FOL-713 step 6) are asked first: an
  // await, so it cannot sit between the policy check and the write.
  await assertPlanLimitsOnWrite(tenant, workspace, files, "replace");
  // deploy.before: the project's own code (the copy live now) may refuse
  // this deploy, with its words (server/deploy-hooks.ts).
  const willChange = planDeploy(tenant, workspace, files, { keepSkillAssets, preserveRuntimeData: !!git });
  if (git) {
    const removed = willChange.removed;
    const definition = (path: string) => ["agent", "flow"].includes(schemaKindOf(path) ?? "");
    const previousCount = removed.length + files.length - willChange.added.length;
    const confirmed = new Set(git.confirmedRemoved);
    const unsafe = removed.length * 2 > previousCount || (removed.some(definition) && !files.some(f => definition(f.path)));
    if ((unsafe || git.confirmedRemoved) && removed.some(path => !confirmed.has(path))) {
      return refuseWith("Confirm the files this commit would delete", 409, { removed });
    }
    expectRemoved = removed;
  }
  if (willChange.issues.length) return refusedPlan(willChange);
  if (git && !force && willChange.blockedBy.length) {
    assertMayChangeWorkspacePolicy(actor, tenant, workspace, files, "replace");
    return refusedPlan(willChange);
  }
  const hooked = await deployBefore({ tenant, workspace, actor, door: "deploy", commit, added: willChange.added, updated: willChange.updated, removed: willChange.removed });

  // A deploy that makes the project does it under the plan's project count
  // (FOL-713 step 6); to one that exists, withProjectRoom never refuses.
  // The policy check and the write are one synchronous step inside it, so
  // nothing lands between them (FOL-112).
  const operationId = git?.operationId ?? randomUUID();
  const { result } = await withSourceLock(tenant, workspace, async () => {
    return withProjectRoom(tenant, workspace, () => {
      const write = () => {
        const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, files, "replace");
        return {
          policyEvents,
          result: deployWorkspace(tenant, workspace, files, {
            commit, by: actor.name, operationId,
            notice: { actor: actor.name, input: hooked.input, policy: policyEvents, detail: {
              ...git?.source, workspace, commit, added: willChange.added.length, updated: willChange.updated.length, removed: willChange.removed.length,
            } },
            ...(git && { by: actor.name, message: JSON.stringify(git.source), fromOrganizationGit: git.source.provider === "foldrun", forceRevision: !!git.operationId && !willChange.added.length && !willChange.updated.length && !willChange.removed.length }),
            force,
            keepSkillAssets,
            preserveRuntimeData: !!git,
            expectRemoved,
            expectChanges: hooked.expect,
          }),
        };
      };
      return git ? git.applyCurrent(write) : write();
    });
  }, { ownershipChange: !git });
  // Every deploy is evaluated, and the score is stamped with the commit
  // when there is one and the saved revision otherwise — so Observe can say
  // which change moved it. A plain `foldrun deploy` sends no commit, and
  // gating on it here meant CLI deploys were never evaluated at all. Fired,
  // not awaited: a deploy answers in milliseconds and an eval takes minutes
  // and money.
  if (result.applied) {
    void evaluateDeployed(tenant, workspace, result.commit).catch(() => {});
  }
  // deploy.after: the new copy is live; its hooks watch (never a refusal).
  const hooks = result.applied ? [...hooked.lines, ...await deliverDeployEvents(tenant, workspace, operationId)] : hooked.lines;

  if (!result.applied && result.changedSinceAsked) {
    return refuseWith(`${workspace} changed while its deploy.before hooks were asked — nothing was deployed; deploy again`, 409, { ok: false, reason: "changed while asked" });
  }
  if (!result.applied && result.unexpectedRemovals?.length) {
    return refuseWith(`this deploy would now also remove ${result.unexpectedRemovals.length} file(s) that were not confirmed`, 409, {
      ok: false,
      reason: "removals changed",
      removed: result.removed,
      unexpectedRemovals: result.unexpectedRemovals,
    });
  }

  if (!result.applied) return refusedPlan(result);

  // Committed as a revision before the answer (when revisions are on): the
  // folder is already changed, so a store that is down only leaves it queued.
  await flushRevisions({ tenant, workspace });
  const link = !git && readRepoLink(tenant, workspace);
  return NextResponse.json({
    ...(link && link.deployOnPush !== false && { nextPushReplaces: true }),
    ok: true,
    applied: true,
    commit: result.commit,
    added: result.added,
    updated: result.updated,
    removed: result.removed,
    preserved: result.preserved,
    warnings: result.warnings,
    ...(hooks.length ? { hooks } : {}),
  });
}
