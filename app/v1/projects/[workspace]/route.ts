import { removeProject, renameProject } from "@/server/project-operations";
import { withSourceLock } from "@/lib/source-lock";
import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import { publicBody } from "@/server/public-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { requireTenant, errorResponse, requirePermission, actorOf, ApiError, refuse, assertWorkspaceScope } from "@/server/api";
import fs from "node:fs";
import path from "node:path";
import {
  workspaceDir,
  setWorkspaceDescription,
  listAgents,
  listFlows,
  listWorkspaceFiles,
} from "@/lib/store";
import { accountDir, readWorkspaceFile, writeWorkspaceFile } from "@/lib/store";
import { SIZES, sizeCap } from "@/lib/config-caps";
import { agentsMdName, patchFrontmatter, readAgentsMdKeys } from "@/lib/agents-md";
import { defaultsOf } from "@/components/defaults-model";
import { defaultsPatch, WORKSPACE_PATCHABLE } from "@/server/defaults-patch";
import { configMatter } from "@/lib/matter";
import { jsonObject, optionalString } from "@/server/body";

async function tenantOf(req: NextRequest) {
  return await requireTenant(req);
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await tenantOf(req);
    if (!fs.existsSync(workspaceDir(tenant, workspace))) {
      return refuse("project not found", 404);
    }
    const ceiling = Math.min(
      sizeCap(readAgentsMdKeys(accountDir(tenant)).size) ?? Infinity,
      sizeCap(readAgentsMdKeys(workspaceDir(tenant, workspace)).size) ?? Infinity,
    );
    return versionedJson(req, publicBody(req, {
      name: workspace,
      resourceSizeCeiling: SIZES[ceiling - 1] ?? null,
      agents: listAgents(tenant, workspace),
      flows: listFlows(tenant, workspace),
      files: listWorkspaceFiles(tenant, workspace),
    }));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:manage", { resumeProject: workspace });
    await removeProject(tenant, workspace, actor.name);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Rename a workspace, change its description, or both.
 *
 * A rename changes every webhook URL for this workspace *and* the token inside
 * them, so the response reports which flows were affected. The caller is
 * expected to show that; silently breaking a live integration is exactly the
 * kind of quiet failure this project keeps producing.
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "project:manage", { resumeProject: workspace });
    // A JSON object, or 400 (30 Oct 2026): no body, `null`, or a `name`
    // that is not a string used to throw past every check into a 500.
    const raw = await jsonObject(req);
    const body = { ...raw, name: optionalString(raw, "name"), description: optionalString(raw, "description") };
    // The new name is a workspace this caller must be given too (FOL-237): the
    // rename moves the files, shares and secret grants onto it, and whoever's
    // scope already names it would see them. Deploy and import make the same demand.
    if (body.name && body.name !== workspace) {
      assertWorkspaceScope(actor, body.name);
    }

    const updateSettings = async () => {
      const dir = workspaceDir(tenant, workspace);
      if (!fs.existsSync(dir)) {
        throw new ApiError("project not found", 404);
      }

      // Description first: after a rename the old name no longer resolves.
      if (typeof body.description === "string") {
        // Written as YAML and recorded as a revision (core store.ts): a
        // newline in it can no longer add a key past WORKSPACE_PATCHABLE.
        setWorkspaceDescription(tenant, workspace, body.description, { by: await actorOf(req) });
      }
      // Patch the active frontmatter and carry forward any legacy file content
      // when writing AGENTS.md through the revision writer.
      if (WORKSPACE_PATCHABLE.some((k) => k in body)) {
        const active = agentsMdName(dir);
        const before = fs.existsSync(path.join(dir, active)) ? readWorkspaceFile(tenant, workspace, active) : "";
        // Only the keys a workspace's settings may write: a body that also
        // carried an account-only key (concurrency, telemetry, deploy_block)
        // used to pass it through to the workspace's file (Codex review).
        const scoped = Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => (WORKSPACE_PATCHABLE as readonly string[]).includes(k)));
        let current: Record<string, unknown> = {};
        try {
          current = (configMatter(before).data ?? {}) as Record<string, unknown>;
        } catch {
          // unreadable frontmatter: nothing to merge over; the write says so
        }
        const patch = defaultsPatch(scoped, current);
        if ("error" in patch) throw new ApiError(patch.error, 400);
        writeWorkspaceFile(tenant, workspace, "AGENTS.md", patchFrontmatter(before, patch.keys), { by: await actorOf(req), message: `settings: ${Object.keys(patch.keys).join(", ")}` });
      }
    };
    const renamedTo = body.name && body.name !== workspace ? body.name : null;
    let brokeWebhooks: string[] = [];
    if (renamedTo) {
      brokeWebhooks = await renameProject(tenant, workspace, renamedTo, actor.name, undefined, updateSettings);
    } else {
      await withSourceLock(tenant, workspace, async () => {
        await assertProjectMoveAccess(tenant, workspace, true);
        await updateSettings();
      });
    }

    return NextResponse.json({
      ok: true,
      name: renamedTo ?? workspace,
      renamed: renamedTo !== null,
      defaults: defaultsOf(readAgentsMdKeys(workspaceDir(tenant, renamedTo ?? workspace))),
      /** Webhook URLs that stopped working. Re-copy them from each flow. */
      brokeWebhooks,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
