import { withSourceLock } from "@/lib/source-lock";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import type { Permit } from "@/platform/admission";
import { flushRevisions } from "@/lib/workspace-revisions";
import { requirePermission, errorResponse, reportError, actorOf, refuse, ApiError } from "@/server/api";
import { audit } from "@/server/audit";
import { readPackage, planImport, applyImport, PackageError } from "@/lib/package";
import { doorPermit, idempotent } from "@/server/idempotency";
import { withProjectRoom, workspaceCapRefusal } from "@/server/workspace-cap";
import { deployAfter, deployBefore } from "@/server/deploy-hooks";
import { assertMayChangeWorkspacePolicy, assertPlanLimitsOnWrite, auditPolicyEvents } from "@/server/workspace-policy";
import { importRevision, importSkill } from "@/server/skill-import";

// Import a package (what …/export downloads) into this workspace — or, for
// a workspace package, make this workspace from it. The body is the .zip.
//
//   POST …/import?dryRun=1     what it would add, overwrite and still need; writes nothing
//   POST …/import              apply; refused (409) when it would overwrite a file
//   POST …/import?overwrite=1  apply, replacing those files
//   POST …/import?kind=skill   one skill (a .skill or .zip), reviewed for
//                              security and converted — server/skill-import.ts
//
// Never deletes a file. One revision, so History can undo it. See core package.ts.

const MAX_BODY = 20 * 1024 * 1024;

async function postOnce(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let permit: Permit | undefined;
  try {
    const { workspace } = await ctx.params;
    // Refuse before reading the body. Writing into a workspace needs write;
    // making a new one needs manage, checked below once we know it is new.
    const { tenant, actor } = await requirePermission(req, "project:write");
    permit = await doorPermit(req, "upload", tenant);
    // The actor the write was authorized as is the one recorded (not a session
    // cookie sent beside a key).
    if (req.nextUrl.searchParams.get("kind") === "skill") return await importSkill(req, tenant, actor.name, { workspace });
    const bytes = Buffer.from(await req.arrayBuffer());
    if (bytes.length > MAX_BODY) return refuse(`the package is larger than ${MAX_BODY / 1024 / 1024} MB`, 413);
    if (bytes.length === 0) return refuse("send the .zip as the request body", 400);

    const pkg = readPackage(bytes);
    const plan = planImport(tenant, workspace, pkg);
    const q = req.nextUrl.searchParams;
    const flag = (k: string) => q.get(k) === "1" || q.get(k) === "true";
    if (flag("dryRun")) return versionedJson(req, { dryRun: true, ...plan });

    if (plan.creates) {
      await requirePermission(req, "project:manage");
      // The plan's workspace count, as POST /v1/projects checks it.
      const overCap = await workspaceCapRefusal(tenant, workspace);
      if (overCap) return refuse(overCap, 402);
    }
    const by = await actorOf(req);
    // What the import would write over its AGENTS.md (or add beside a
    // project.md) may not change the policy keys past an editor
    // (server/workspace-policy.ts, 30 Oct 2026); a new workspace's published
    // flows meet the published-flow checks too (FOL-112).
    const written = new Set([...plan.added, ...(flag("overwrite") ? plan.overwritten : [])]);
    await assertPlanLimitsOnWrite(tenant, workspace, pkg.files.filter((f) => written.has(f.path)), "merge");
    // deploy.before: an import writes the project as a whole (server/deploy-hooks.ts).
    const hooked = await deployBefore({ tenant, workspace, actor, door: "import", added: plan.added, updated: flag("overwrite") ? plan.overwritten : [], removed: [] });
    // `expect`: the permission and plan checks above were for this answer to
    // "is it new?" — if that changed since, applyImport refuses.
    const started = new Date().toISOString();
    // Under the plan's project count when it makes the project (FOL-713 step
    // 6), with the policy check and the write one synchronous step inside it.
    const { policyEvents, result } = await withSourceLock(tenant, workspace, () => withProjectRoom(tenant, workspace, () => {
      // The checks above were for the files the first plan would write. If
      // the project changed since (an admin's edit makes a file that was
      // unchanged an overwrite), they would not cover what applyImport
      // writes now: refuse, and the caller imports again (Codex, 7 Dec 2026).
      const now = planImport(tenant, workspace, pkg);
      const writes = new Set([...now.added, ...(flag("overwrite") ? now.overwritten : [])]);
      if (writes.size !== written.size || [...writes].some((f) => !written.has(f))) {
        throw new ApiError(`${workspace} changed while this import was being checked — import it again`, 409);
      }
      const policyEvents = assertMayChangeWorkspacePolicy(actor, tenant, workspace, pkg.files.filter((f) => written.has(f.path)), "merge");
      return { policyEvents, result: applyImport(tenant, workspace, pkg, { overwrite: flag("overwrite"), expect: plan.creates ? "create" : "merge", ...(by ? { by } : {}) }) };
    }), { ownershipChange: true });
    await auditPolicyEvents(policyEvents, actor.name, tenant);
    await audit("project.imported", {
      actor: actor.name,
      tenant,
      subject: workspace,
      detail: {
        workspace,
        kind: result.kind,
        name: result.name,
        from: result.from,
        created: result.creates,
        written: result.written.length,
        overwritten: flag("overwrite") ? result.overwritten.length : 0,
      },
    });
    // Committed as a revision before the answer (when revisions are on): the
    // folder is already changed, so a store that is down only leaves it queued.
    const flushed = await flushRevisions({ tenant, workspace });
    const revision = result.revision ? await importRevision(tenant, workspace, result.revision, result.written, by, started, flushed.pending) : null;
    const hooks = await deployAfter(tenant, workspace, hooked, actor.name);
    return versionedJson(req, { ok: true, ...result, revision, ...(hooks.length ? { hooks } : {}) });
  } catch (err) {
    // A write that failed is the server's fault, and its message is a Node
    // error naming the data path (30 Oct 2026): logged by reportError, and
    // the caller hears only what reportError lets through.
    if (err instanceof PackageError && err.status >= 500 && err.cause !== undefined) {
      return refuse(`the import could not be written, and nothing was kept: ${reportError(err.cause).message}`, err.status);
    }
    if (err instanceof PackageError) return refuse(err.message, err.status);
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. The size is
 *  checked first, from the header: idempotent() reads the whole body to key
 *  it, so a body with no length, or too long a one, is refused before
 *  anything is read. fetch() and the CLI always send a Content-Length. */
export async function POST(...args: Parameters<typeof postOnce>) {
  const declared = args[0].headers.get("content-length");
  if (declared === null) return refuse("send the .zip with a Content-Length", 411);
  if (Number(declared) > MAX_BODY) return refuse(`the package is larger than ${MAX_BODY / 1024 / 1024} MB`, 413);
  return idempotent(args[0], () => postOnce(...args), { door: { at: "upload", needs: "project:write" } });
}
