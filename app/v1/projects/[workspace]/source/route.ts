import { withSourceLock } from "@/lib/source-lock";
import { versionedJson } from "@/server/api-version";
import { NextRequest, NextResponse } from "next/server";
import { flushRevisions, readWorkspaceFileSentVia } from "@/lib/workspace-revisions";
import { requireTenant, errorResponse, actorOf, requirePermission, refuse, refuseWith, ApiError } from "@/server/api";
import { requireWorkspace } from "@/lib/storage";
import { jsonObject, optionalJsonObject } from "@/server/body";
import { fileSha256, requireAttachmentVersion, writeContent } from "@/server/source-file";
import { readWorkspaceFile, readWorkspaceFileSent, writeWorkspaceFile, deleteWorkspacePath, listWorkspaceFiles, renameWorkspaceFile, assertEditablePath } from "@/lib/store";
import { saveCheck } from "@/server/checks";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";

async function tenantOf(req: NextRequest) {
  return await requireTenant(req);
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const tenant = await tenantOf(req);
    // A name with no workspace is a 404 as on its siblings (vocabulary, runtimes,
    // proposals, storage), not an empty list that reads as "nothing here".
    requireWorkspace(tenant, workspace);
    const rel = req.nextUrl.searchParams.get("path");
    if (!rel) return versionedJson(req, { files: listWorkspaceFiles(tenant, workspace, { skillAssets: true, retiredScripts: "readable" }) });
    const file = await readWorkspaceFileSentVia(tenant, workspace, rel);
    return versionedJson(req, { path: rel, ...file, sha256: fileSha256(file) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    // Refuse before reading the body: a caller who may not do this learns
    // that, not what the body should have looked like.
    await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    // A JSON object, its path a string (FOL-199: a number reached the store
    // and core threw ERR_INVALID_ARG_TYPE, a 500).
    const body = await jsonObject(req);
    if (typeof body.path !== "string" || !body.path || typeof body.content !== "string") {
      return refuse("expected { path, content, encoding?, message?, ifMatch?, check? }", 400);
    }
    if (body.encoding !== undefined) requireAttachmentVersion(req);
    const { path, content: submitted } = body;
    const content = writeContent(path, submitted, body.encoding);
    const { tenant, actor } = await requirePermission(req, "project:write");
    // Every await before the check, so nothing lands between the check and
    // the synchronous write below (Codex review, FOL-112).
    const by = await actorOf(req);
    // AGENTS.md's policy keys (budget, notify, network_enforce…) are an
    // admin's on this path too — server/workspace-policy.ts (30 Oct 2026).
    await assertPlanLimitsOnWrite(tenant, workspace, [{ path, content: submitted }], "merge");
    return await withSourceLock(tenant, workspace, async () => {
      // ifMatch: the sha256 GET answered when the caller read the file. Checked
      // and written with nothing in between (both synchronous), so a change
      // that landed after the read is refused, not silently overwritten.
      // `ifMatch: null` says the caller saw no file there: one created since
      // is refused the same way.
      if (body.ifMatch !== undefined) {
        let now: string | null = null;
        try {
          now = fileSha256(readWorkspaceFileSent(tenant, workspace, path));
        } catch {
          now = null;
        }
        if (body.ifMatch === null ? now !== null : typeof body.ifMatch !== "string" || now !== body.ifMatch) {
          return refuseWith(`${path} changed since it was loaded — reload to see the change, then try again`, 409, { sha256: now });
        }
      }
      // After ifMatch (7 Dec 2026): a stale copy is a 409 to reload, not a
      // refusal of a change the caller did not make (Codex review).
      const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [{ path, content: submitted }], "merge");
      // FOL-57: the deploy's checks on the workspace as it would be with this
      // file, answered as `issues` with every save. With `check: true` (the
      // dashboard editor sends it) an error a deploy would refuse is refused
      // here too — saved, it is live at once — and nothing is written. Opt-in,
      // so a caller written before this saves as it always did; leaving it out
      // is the editor's "Save anyway". Warnings never refuse.
      const issues = saveCheck(tenant, workspace, path, submitted);
      const errors = issues.filter((i) => i.level === "error");
      if (errors.length && body.check === true) {
        return refuseWith(`${path} did not check out — ${errors[0].message}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ""}. Nothing was saved; fix it, or save it anyway`, 422, { issues });
      }
      // `message` rides the revision — what the CLI's --message and a
      // commit message are for: the why, beside the who.
      const message = typeof body.message === "string" ? body.message.trim().slice(0, 200) : "";
      writeWorkspaceFile(tenant, workspace, path, content, {
        by,
        ...(message ? { message } : {}),
      });
      const sha256 = fileSha256(readWorkspaceFileSent(tenant, workspace, path));
      await auditPolicyEvents(policyEvents, actor.name, tenant);
      await flushRevisions({ tenant, workspace });
      return NextResponse.json({ ok: true, path, sha256, issues });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Rename: { from, to }. Both paths pass the same gate as a write. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    // Refuse before reading the body: a caller who may not do this learns
    // that, not what the body should have looked like.
    await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    const raw = await jsonObject(req);
    if (typeof raw.from !== "string" || typeof raw.to !== "string" || !raw.from || !raw.to) {
      return refuse("expected { from, to }", 400);
    }
    const body = raw as { from: string; to: string };
    const { tenant, actor } = await requirePermission(req, "project:write");
    // A file moved arrives with whatever it holds: moved into flows/ with
    // `a2a:`, it is as much a publication as writing it there
    // (server/workspace-policy.ts). The destination is read the way the
    // rename itself reads it — assertEditablePath, which normalises
    // `./flows/x.md` and `flows//x.md` to flows/x.md — so no spelling of
    // the path slips past the check and still lands in flows/.
    let dest: string | null = null;
    try {
      dest = assertEditablePath(body.to).replaceAll("\\", "/");
    } catch {
      dest = null; // not a path the rename takes: it refuses with the reason
    }
    const by = await actorOf(req);
    return await withSourceLock(tenant, workspace, async () => {
      let policyEvents: ReturnType<typeof assertMayChangeWorkspacePolicy> = [];
      if (dest !== null) {
        const readFrom = (): string | null => {
          try {
            return readWorkspaceFile(tenant, workspace, body.from);
          } catch {
            return null; // nothing there: the rename says so itself
          }
        };
        // The plan's schedules and A2A (FOL-713 step 6) on what is there now;
        // an await, so the bytes are read again below and must be the same.
        const planned = readFrom();
        if (planned !== null) await assertPlanLimitsOnWrite(tenant, workspace, [{ path: dest, content: planned }], "merge", { removed: [body.from] });
        const content = readFrom();
        if (content !== planned) throw new ApiError(`${body.from} changed while the move was being checked — nothing was moved; try again`, 409);
        // The source goes as the destination arrives: moving AGENTS.md (its
        // hooks:, its network:) or an agent file away changes what the agents
        // behind a published flow may reach as surely as a write (FOL-112).
        if (content !== null) policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [{ path: dest, content }], "merge", { removed: [body.from] });
      }
      renameWorkspaceFile(tenant, workspace, body.from, body.to, { by });
      await auditPolicyEvents(policyEvents, actor.name, tenant);
      // Committed as a revision before the answer (when revisions are on): the
      // folder is already changed, so a store that is down only leaves it queued.
      await flushRevisions({ tenant, workspace });
      return NextResponse.json({ ok: true, path: body.to });
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    // Refuse before reading the body: a caller who may not do this learns
    // that, not what the body should have looked like.
    await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    // Preserve the legacy body as the authority when the caller sends one.
    const body = await optionalJsonObject(req);
    const rel = body === undefined ? req.nextUrl.searchParams.get("path") : body.path;
    if (typeof rel !== "string" || !rel) return refuse("expected ?path= or { path }", 400);
    const { tenant, actor } = await requirePermission(req, "project:write");
    const by = await actorOf(req);
    return await withSourceLock(tenant, workspace, async () => {
      // Removing a file can widen too: AGENTS.md's hooks: or network:, or an
      // agent file that leaves its Claude Code twin in use (FOL-112).
      await assertPlanLimitsOnWrite(tenant, workspace, [], "merge", { removed: [rel] });
      const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, [], "merge", { removed: [rel] });
      deleteWorkspacePath(tenant, workspace, rel, { by });
      await auditPolicyEvents(policyEvents, actor.name, tenant);
      // Committed as a revision before the answer (when revisions are on).
      await flushRevisions({ tenant, workspace });
      return NextResponse.json({ ok: true });
    });
  } catch (err) {
    return errorResponse(err);
  }
}
