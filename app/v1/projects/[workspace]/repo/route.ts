import { seedLinkedRepo } from "@/server/seed-linked-repo";
import { databaseEnabled } from "@/platform/db";
import { requirePushDatabase } from "@/platform/repo-push";
import { ensureGitlabHook, removeGitlabHooks, withRepoChanges } from "@/server/gitlab-repo-hooks";
import { withSourceLock } from "@/lib/source-lock";
// A project's linked repository (FOL-767).
//
//   GET                                          → { link: { connectionId, provider, repo, repoId, branch, linkedBy, linkedAt } | null }
//   PUT { connectionId, repo, branch? }          → { link }   (branch: the repository's default when left out)
//   DELETE                                       → { ok, unlinked }
//
// Reading is anyone's who opens the project; linking and unlinking an
// editor's. The repository and branch are checked with the provider through
// the organization's connection before the link is kept.

import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import { ApiError, errorResponse, refuse, requirePermission, requireTenant } from "@/server/api";
import { jsonObject } from "@/server/body";
import { audit } from "@/server/audit";
import { workspaceDir } from "@/lib/store";
import { getRepoConnection } from "@/platform/repo-connections";
import { branchProblem, validRepoFolder, clearRepoLink, readRepoLink, REPO_NAME, writeRepoLink } from "@/platform/repo-links";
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
    if (Object.keys(body).length === 1 && typeof body.deployOnPush === "boolean") {
      const enabled = body.deployOnPush;
      if (enabled) requirePushDatabase();
      const link = await withRepoChanges(tenant, () => withSourceLock(tenant, workspace, async () => {
        const old = readRepoLink(tenant, workspace);
        if (!old) throw new ApiError("No repository linked", 404);
        if (enabled && old.provider === "gitlab") {
          const conn = await getRepoConnection(tenant, old.connectionId);
          if (!conn) throw new ApiError("Connection removed", 404);
          await ensureGitlabHook(conn, old.repoId, req);
        }
        const link = { ...old, deployOnPush: enabled };
        writeRepoLink(tenant, workspace, link);
        return link;
      }));
      await audit("repo.linked", { actor: actor.name, tenant, subject: workspace, detail: { deployOnPush: enabled, connection: link.connectionId } });
      return NextResponse.json({ link });
    }
    if (typeof body.connectionId !== "string" || !body.connectionId) return refuse("connectionId: one of the organization's connections (GET /v1/repos/connections)", 400);
    if (typeof body.repo !== "string" || !REPO_NAME.test(body.repo)) return refuse("repo: owner/name (GitHub) or group/name (GitLab)", 400);
    if (body.branch !== undefined && typeof body.branch !== "string") return refuse("branch is a string", 400);
    if (body.path !== undefined && !validRepoFolder(body.path)) return refuse("path must be a relative repository folder", 400);
    if (body.deployOnPush !== undefined && typeof body.deployOnPush !== "boolean") return refuse("deployOnPush must be true or false", 400);
    const asked = typeof body.branch === "string" && body.branch ? body.branch : null;
    if (asked) {
      const bad = branchProblem(asked);
      if (bad) return refuse(bad, 400);
    }
    const conn = await getRepoConnection(tenant, body.connectionId);
    if (!conn) return refuse("no such connection", 404);
    const { repo, branch, unborn } = await repoBranchOf(conn, body.repo, asked, req);
    const bad = branchProblem(branch);
    if (bad) return refuse(`the repository's branch ${branch} is not one foldrun can follow: ${bad}`, 409);
    if (body.deployOnPush === true) requirePushDatabase();
    const path = body.path as string | undefined;
    const link = { connectionId: conn.id, provider: conn.provider, repo: repo.name, repoId: repo.id, branch, path: path ?? "", deployOnPush: databaseEnabled() && body.deployOnPush !== false, linkedBy: actor.name, linkedAt: new Date().toISOString() };
    await withRepoChanges(tenant, () => withSourceLock(tenant, workspace, async () => {
      if (!await getRepoConnection(tenant, conn.id)) throw new ApiError("Connection removed", 404);
      const old = readRepoLink(tenant, workspace);
      if (unborn) await seedLinkedRepo(conn, workspace, repo.name, branch, path ?? "", req);
      if (conn.provider === "gitlab" && databaseEnabled()) await ensureGitlabHook(conn, repo.id, req);
      if (old?.connectionId === conn.id && old.repoId === repo.id && old.branch === branch && (old.path ?? "") === link.path) {
        link.linkedAt = old.linkedAt;
        link.linkedBy = old.linkedBy;
      }
      if (old?.provider === "gitlab" && (old.connectionId !== conn.id || old.repoId !== repo.id)) {
        await removeGitlabHooks(tenant, old.connectionId, req, false, workspace);
      }
      writeRepoLink(tenant, workspace, link);
    }));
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
    const { had, unlinked } = await withRepoChanges(tenant, () => withSourceLock(tenant, workspace, async () => {
      const had = readRepoLink(tenant, workspace);
      if (had?.provider === "gitlab") await removeGitlabHooks(tenant, had.connectionId, req, false, workspace);
      return { had, unlinked: clearRepoLink(tenant, workspace, actor.name) };
    }));
    if (unlinked) await audit("repo.unlinked", { actor: actor.name, tenant, subject: workspace, detail: { repo: had?.repo ?? null } });
    return NextResponse.json({ ok: true, unlinked });
  } catch (err) {
    return errorResponse(err);
  }
}
