import { deployPending } from "@/lib/deploy-journal";
import { projectMoveNames } from "@/platform/project-move-fence";
import { withSourceLock } from "@/lib/source-lock";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { assertPlanLimitsOnWrite } from "@/server/workspace-policy";
import { requireCaller, errorResponse, requirePermission, refuse, refuseWith, ApiError } from "@/server/api";
import { scopeAllows } from "@/platform/scope";
import fs from "node:fs";
import path from "node:path";
import { listWorkspaces, saveWorkspace, listAgents, listFlows, templateFiles, blankTemplateFiles, workspaceDir, type DeployFile } from "@/lib/store";
import { avatarUrl } from "@/platform/avatars";
import { demoWorkspaceFiles, DEMO_WORKSPACE } from "@/platform/demo-workspace";
import { idempotent } from "@/server/idempotency";
import { admit, type Permit } from "@/platform/admission";
import { freshenProjectCreation, withProjectLock, workspaceCapRefusal } from "@/server/workspace-cap";
import { deployWorkspace, planDeploy } from "@/lib/deploy";
import { deployAfter, deployBefore } from "@/server/deploy-hooks";
import { audit } from "@/server/audit";
import { jsonObject } from "@/server/body";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const { retired } = await projectMoveNames(tenant);
    return versionedJson(req, { workspaces: listWorkspaces(tenant).filter((w) => !retired.has(w.name) && scopeAllows(actor.workspaces, w.name)).map((w) => ({ ...w, avatar: avatarUrl(tenant, "workspace", w.name) })) });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest) {
  let permit: Permit | undefined;
  try {
    // Refuse before reading the body: a caller who may not do this learns
    // that, not what the body should have looked like.
    await requirePermission(req, "project:manage");
    const body = (await jsonObject(req)) as {
      name?: string;
      files?: DeployFile[];
      template?: boolean;
      starter?: boolean;
      demo?: boolean;
      /** Create only: refuse with 409 when the name exists, rather than
       *  deploying over it, which is what this POST otherwise does. */
      ifAbsent?: boolean;
    };
    if (body.demo) {
      // The demo pipeline: a working 4-step flow with a parallel pair, an
      // approval gate and a pretend CRM tool. Fixed name so recreating it
      // is idempotent-ish rather than demo-1, demo-2, demo-3.
      body.name = DEMO_WORKSPACE;
      body.files = demoWorkspaceFiles();
    } else if (body.name && body.starter) {
      // The example researcher + writer + publish flow, on request only.
      body.files = templateFiles(body.name);
    } else if (body.name && body.template) {
      // Dashboard "Create workspace": blank — an AGENTS.md and nothing to
      // delete. Agents come from "Import agent" or "New agent" (owner,
      // 2026-10-05: "why does a new workspace have agents?").
      body.files = blankTemplateFiles(body.name);
    }
    if (!body.name || !Array.isArray(body.files) || body.files.length === 0) {
      return refuse("expected { name, files: [{path, content}] }", 400);
    }
    const { tenant, actor } = await requirePermission(req, "project:manage");
    // This POST writes a whole tree, new or over one that exists: the
    // deploy's door (FOL-477), taken before which of the two is decided, so
    // nothing it checks can change while it waits (Codex r2 #4).
    permit = await admit("deploy", tenant);
    await freshenProjectCreation(tenant, body.name);
    // A member scoped to some workspaces may create a new one, never replace
    // the source of one they were not given (the URL names no workspace
    // here, so the usual scope check never sees it).
    if (actor.workspaces !== null && !scopeAllows(actor.workspaces, body.name) && fs.existsSync(workspaceDir(tenant, body.name))) {
      return refuse("this project is not one you were given access to", 403);
    }
    // The plan's workspace count, for NEW workspaces only — the same check
    // import and a deploy to a new name make (server/workspace-cap.ts).
    const overCap = await workspaceCapRefusal(tenant, body.name);
    if (overCap) return refuse(overCap, 402);
    // The plan's schedules and A2A (FOL-713 step 6), as every other door
    // that writes flow files asks: these files are the project's whole tree
    // on either branch below (Codex r1 #5).
    await assertPlanLimitsOnWrite(tenant, body.name, body.files, "replace");
    if (body.ifAbsent === true) {
      // Claimed atomically: a folder made without `recursive` fails when it
      // is there, so two creates of one name cannot both win — listing first
      // and posting after could (the assistant's Create workspace sends this).
      const dir = workspaceDir(tenant, body.name);
      const files = body.files;
      const name = body.name;
      // Under the plan's project count (FOL-713 step 6). A project of this
      // name committed on another pod, not yet mirrored here, is taken too
      // (Codex code r3 #1).
      const taken = await withProjectLock(tenant, async (room) => {
        await freshenProjectCreation(tenant, name);
        if (room.names.has(name)) return true;
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        try {
          fs.mkdirSync(dir);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "EEXIST") return true;
          throw err;
        }
        try {
          room.assertRoom();
          saveWorkspace(tenant, body.name!, files, { by: actor.name, forceRevision: true });
        } catch (err) {
          // The name was claimed for this create alone: a save that failed
          // gives it back, or the empty folder would block it for good.
          if (!deployPending(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
          throw err;
        }
        return false;
      });
      if (taken) return refuse(`a project called ${body.name} exists — nothing was changed`, 409);
    } else if (fs.existsSync(workspaceDir(tenant, body.name))) {
      // Over a workspace that exists, this POST is a deploy, so it takes the
      // deploy's gate (30 Oct 2026): the checks a deploy refuses on, the
      // refusal while a run is reading the files, and the audit entry.
      // saveWorkspace straight from here skipped all three.
      // deploy.before / deploy.after, as at POST …/deploy (server/deploy-hooks.ts).
      const willChange = planDeploy(tenant, body.name, body.files);
      const hooked = await deployBefore({ tenant, workspace: body.name, actor, door: "deploy", added: willChange.added, updated: willChange.updated, removed: willChange.removed });
      const { name, files } = body;
      const result = await withSourceLock(tenant, name, async () => deployWorkspace(tenant, name, files, { by: actor.name, expectChanges: hooked.expect }));
      if (result.changedSinceAsked) return refuse(`${body.name} changed while its deploy.before hooks were asked — nothing was changed; try again`, 409);
      if (result.applied) await deployAfter(tenant, body.name, hooked, actor.name);
      if (!result.applied) {
        return refuseWith(
          result.issues.length
            ? `${body.name} exists, and these files did not check out — nothing was changed`
            : `${body.name} exists and a run is reading its files — nothing was changed; try again when it ends`,
          422,
          { ok: false, reason: result.issues.length ? "did not check out" : "runs in flight", issues: result.issues, warnings: result.warnings, blockedBy: result.blockedBy },
        );
      }
      await audit("project.deployed", {
        actor: actor.name,
        tenant,
        subject: body.name,
        detail: { workspace: body.name, commit: null, added: result.added.length, updated: result.updated.length, removed: result.removed.length },
      });
    } else {
      const files = body.files;
      const name = body.name;
      // Decided again under the project lock: a create of the same name that
      // landed while this one waited is not overwritten without the deploy's
      // checks (Codex code r1 #1).
      await withProjectLock(tenant, async (room) => {
        await freshenProjectCreation(tenant, name);
        // Made a moment ago, here or on another pod (its head committed).
        if (fs.existsSync(workspaceDir(tenant, name)) || room.names.has(name)) throw new ApiError(`a project called ${name} was made a moment ago — deploy to it instead; nothing was changed`, 409);
        room.assertRoom();
        saveWorkspace(tenant, name, files, { by: actor.name, forceRevision: true });
      });
    }
    const agents = listAgents(tenant, body.name);
    const flows = listFlows(tenant, body.name);
    return versionedJson(req, {
      ok: true,
      name: body.name,
      tenant,
      agents: agents.length,
      flows: flows.length,
      dashboard: `/dashboard/${body.name}${tenant !== "default" ? `?tenant=${tenant}` : ""}`,
    });
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  return idempotent(args[0], () => postOnce(...args));
}
