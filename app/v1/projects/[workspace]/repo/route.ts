import { withSourceLock } from "@/lib/source-lock";
// A project's linked repository (FOL-767).
//
//   GET                                          → { link: { connectionId, provider, repo, repoId, branch, linkedBy, linkedAt } | null }
//   PUT { connectionId, repo, branch? }          → { link }   (branch: the repository's default when left out)
//   DELETE                                       → { ok, unlinked }
//
// Reading is anyone's who opens the project; linking and unlinking an
// editor's. The repository and branch are checked with the provider through
// the team's connection before the link is kept. Nothing deploys on a push
// yet: that is FOL-56, which reads this link.

import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { ApiError, errorResponse, refuse, requirePermission, requireTenant } from "@/server/api";
import { jsonObject } from "@/server/body";
import { audit } from "@/server/audit";
import { workspaceDir } from "@/lib/store";
import { getRepoConnection } from "@/platform/repo-connections";
import { branchProblem, clearRepoLink, readRepoLink, REPO_NAME, writeRepoLink } from "@/platform/repo-links";
import { repoBranchOf } from "@/server/repo-connect";

type Ctx = { params: Promise<{ workspace: string }> };

function known(tenant: string, workspace: string) {
  if (!fs.existsSync(workspaceDir(tenant, workspace))) throw new ApiError("project not found", 404);
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await requireTenant(req);
    known(tenant, workspace);
    return NextResponse.json({ link: readRepoLink(tenant, workspace) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:write");
    known(tenant, workspace);
    const body = await jsonObject(req);
    if (typeof body.connectionId !== "string" || !body.connectionId) return refuse("connectionId: one of the organization's connections (GET /v1/repos/connections)", 400);
    if (typeof body.repo !== "string" || !REPO_NAME.test(body.repo)) return refuse("repo: owner/name (GitHub) or group/name (GitLab)", 400);
    if (body.branch !== undefined && typeof body.branch !== "string") return refuse("branch is a string", 400);
    const asked = typeof body.branch === "string" && body.branch ? body.branch : null;
    if (asked) {
      const bad = branchProblem(asked);
      if (bad) return refuse(bad, 400);
    }
    const conn = await getRepoConnection(tenant, body.connectionId);
    if (!conn) return refuse("no such connection", 404);
    const { repo, branch } = await repoBranchOf(conn, body.repo, asked, req);
    const bad = branchProblem(branch);
    if (bad) return refuse(`the repository's branch ${branch} is not one foldrun can follow: ${bad}`, 409);
    const link = { connectionId: conn.id, provider: conn.provider, repo: repo.name, repoId: repo.id, branch, linkedBy: actor.name, linkedAt: new Date().toISOString() };
    await withSourceLock(tenant, workspace, async () => writeRepoLink(tenant, workspace, link));
    await audit("repo.linked", { actor: actor.name, tenant, subject: workspace, detail: { provider: conn.provider, repo: repo.name, branch, connection: conn.id } });
    return NextResponse.json({ link });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:write");
    known(tenant, workspace);
    const { had, unlinked } = await withSourceLock(tenant, workspace, async () => ({
      had: readRepoLink(tenant, workspace), unlinked: clearRepoLink(tenant, workspace),
    }));
    if (unlinked) await audit("repo.unlinked", { actor: actor.name, tenant, subject: workspace, detail: { repo: had?.repo ?? null } });
    return NextResponse.json({ ok: true, unlinked });
  } catch (err) {
    return errorResponse(err);
  }
}
