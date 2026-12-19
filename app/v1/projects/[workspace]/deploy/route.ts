import { applyProjectDeploy } from "@/server/project-deploy";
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
import { errorResponse, requirePermission, refuse, refuseWith } from "@/server/api";
import { deployPathProblems, planDeploy } from "@/lib/deploy";
import { workspaceDir, type DeployFile } from "@/lib/store";
import { workspaceCapRefusal } from "@/server/workspace-cap";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite } from "@/server/workspace-policy";
import fs from "node:fs";
import { doorPermit, idempotent } from "@/server/idempotency";

/** A deploy is markdown, so this is generous — and still finite. */
const MAX_BYTES = 10 * 1024 * 1024;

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
    return await applyProjectDeploy({ tenant, workspace, actor, files, keepSkillAssets, expectRemoved, commit, force: body.force === true });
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
