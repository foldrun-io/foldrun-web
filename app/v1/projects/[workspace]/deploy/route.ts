import { withSourceLock } from "@/lib/source-lock";
// Deploy a workspace over HTTP, with an API key.
//
// The third way files get in, beside the dashboard editor and a git push, and
// the one a laptop or a CI job uses: `foldrun deploy --url`. It exists because
// writing files one at a time through /files is not a deploy — nothing checks
// the result as a whole, and a loop that stops halfway leaves a broken
// workspace live.
//
// Same gate as every other path: the workspace is validated before any of it
// is live, and the swap is refused while a run is still reading the files.

import { requireAttachmentVersion } from "@/server/source-file";
import { pinnedBefore, SKILL_ATTACHMENTS_VERSION } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import type { Permit } from "@/platform/admission";
import { flushRevisions } from "@/lib/workspace-revisions";
import { evaluateDeployed } from "@/lib/evals";
import { errorResponse, requirePermission, refuse, refuseWith } from "@/server/api";
import { audit } from "@/server/audit";
import { deployPathProblems, deployWorkspace, planDeploy } from "@/lib/deploy";
import { workspaceDir, type DeployFile } from "@/lib/store";
import { withProjectRoom, workspaceCapRefusal } from "@/server/workspace-cap";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";
import fs from "node:fs";
import { doorPermit, idempotent } from "@/server/idempotency";
import { deployAfter, deployBefore } from "@/server/deploy-hooks";

/** A deploy is markdown, so this is generous — and still finite. */
const MAX_BYTES = 10 * 1024 * 1024;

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

async function postOnce(
  req: NextRequest,
  ctx: { params: Promise<{ workspace: string }> },
) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:write");
    permit = await doorPermit(req, "deploy", tenant);

    const body = (await req.json().catch(() => null)) as {
      files?: unknown;
      commit?: unknown;
      force?: unknown;
      dryRun?: unknown;
      expectRemoved?: unknown;
    } | null;

    if (!body || !Array.isArray(body.files)) {
      return refuse("expected { files: [{ path, content }] }", 400);
    }

    const keepSkillAssets = pinnedBefore(req, SKILL_ATTACHMENTS_VERSION);
    const files: DeployFile[] = [];
    let bytes = 0;
    for (const entry of body.files) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as DeployFile).path !== "string" ||
        typeof (entry as DeployFile).content !== "string"
      ) {
        return refuse("every file needs a string path and string content", 400);
      }
      const f = entry as DeployFile;
      // A skill's attachment (an image, a PDF) rides as base64; core checks it is one and that it decodes.
      if (f.encoding !== undefined) requireAttachmentVersion(req);
      if (f.encoding !== undefined && f.encoding !== "base64") return refuse(`${f.path}: encoding is "base64" or absent`, 400);
      bytes += Buffer.byteLength(f.content, f.encoding ?? "utf8");
      if (bytes > MAX_BYTES) {
        return refuse("deploy is too large", 413);
      }
      files.push({ path: f.path, content: f.content, ...(f.encoding ? { encoding: f.encoding } : {}) });
    }

    // A path that names no file ("", ".", "knowledge/") or that is also a
    // folder of another path here is a malformed request, refused before
    // anything reads the files: it reached open() and was an EISDIR, a 500
    // (FOL-199, hosted fuzz). Core's one check, which deployIssues runs too.
    const unwritable = deployPathProblems(files).issues;
    if (unwritable.length) {
      return refuseWith(`${unwritable.length} path(s) name no file: ${unwritable.map((i) => JSON.stringify(i.where)).join(", ")}`, 400, { ok: false, issues: unwritable });
    }

    const commit = typeof body.commit === "string" ? body.commit : null;

    // The removals the caller confirmed from a dry run. A run can write new
    // storage/ outputs between that dry run and this deploy; a yes to one
    // list is not a yes to a longer one, so a deploy that would now remove
    // anything outside it is refused (409) with the list it would remove.
    let expectRemoved: string[] | undefined;
    if (body.expectRemoved !== undefined) {
      if (!Array.isArray(body.expectRemoved) || !body.expectRemoved.every((p) => typeof p === "string")) {
        return refuse("expectRemoved must be an array of paths", 400);
      }
      expectRemoved = body.expectRemoved as string[];
    }

    // A dry run answers the same question without touching anything — the
    // shape a CI check wants before it decides whether to merge.
    if (body.dryRun === true) {
      const plan = planDeploy(tenant, workspace, files, { keepSkillAssets });
      // What the real deploy would be refused for by the workspace's policy
      // (an editor's policy key or a2a: change, a widened agent behind a
      // published flow, a secret-and-code agent with no accept_risk), so a
      // dry run that passes predicts a deploy that does (FOL-112).
      // A new workspace too: the real deploy checks its files the same way.
      let policy: { status: number; code?: string; error: string } | undefined;
      try {
        await assertPlanLimitsOnWrite(tenant, workspace, files, "replace");
        assertMayChangeWorkspacePolicy(actor, tenant, workspace, files, "replace");
      } catch (err) {
        const e = err as { status?: unknown; code?: unknown; message?: unknown };
        if (typeof e.status !== "number" || typeof e.message !== "string") throw err;
        policy = { status: e.status, ...(typeof e.code === "string" ? { code: e.code } : {}), error: e.message };
      }
      return NextResponse.json({ ok: plan.issues.length === 0 && !policy, applied: false, ...plan, ...(policy ? { policy } : {}), files: undefined });
    }

    // A deploy to a name that does not exist yet MAKES a workspace, so it
    // needs what making one needs everywhere else (30 Oct 2026): the
    // project:manage role and room under the plan's workspace count, as
    // POST /v1/projects and import ask. With project:write alone an
    // editor could make any number. `foldrun deploy` of a new workspace by
    // an admin is unchanged; a dry run writes nothing and is not asked.
    if (!fs.existsSync(workspaceDir(tenant, workspace))) {
      await requirePermission(req, "project:manage");
      const overCap = await workspaceCapRefusal(tenant, workspace);
      if (overCap) return refuse(overCap, 402);
    }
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
    const willChange = planDeploy(tenant, workspace, files, { keepSkillAssets });
    if (willChange.issues.length) return refusedPlan(willChange);
    const hooked = await deployBefore({ tenant, workspace, actor, door: "deploy", commit, added: willChange.added, updated: willChange.updated, removed: willChange.removed });

    // A deploy that makes the project does it under the plan's project count
    // (FOL-713 step 6); to one that exists, withProjectRoom never refuses.
    // The policy check and the write are one synchronous step inside it, so
    // nothing lands between them (FOL-112).
    const { policyEvents, result } = await withSourceLock(tenant, workspace, () => withProjectRoom(tenant, workspace, () => {
      const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, files, "replace");
      return {
        policyEvents,
        result: deployWorkspace(tenant, workspace, files, {
          commit,
          force: body.force === true,
          keepSkillAssets,
          expectRemoved,
          expectChanges: hooked.expect,
        }),
      };
    }), { ownershipChange: true });
    // Every deploy is evaluated, and the score is stamped with the commit
    // when there is one and the saved revision otherwise — so Observe can say
    // which change moved it. A plain `foldrun deploy` sends no commit, and
    // gating on it here meant CLI deploys were never evaluated at all. Fired,
    // not awaited: a deploy answers in milliseconds and an eval takes minutes
    // and money.
    if (result.applied) {
      await audit("project.deployed", {
        actor: actor.name,
        tenant,
        subject: workspace,
        detail: { workspace, commit: result.commit ?? null, added: result.added.length, updated: result.updated.length, removed: result.removed.length },
      });
      await auditPolicyEvents(policyEvents, actor.name, tenant);
      void evaluateDeployed(tenant, workspace, result.commit).catch(() => {});
    }
    // deploy.after: the new copy is live; its hooks watch (never a refusal).
    const hooks = result.applied ? await deployAfter(tenant, workspace, hooked, actor.name) : hooked.lines;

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
    return NextResponse.json({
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
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. Keyed, the
 *  door's permit is taken there, before the body is read (FOL-477). */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args), { door: { at: "deploy", needs: "project:write" } });
}
