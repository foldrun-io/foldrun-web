import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import type { NextRequest } from "next/server";
import { ApiError, carriesAppToken, requirePerson } from "@/server/api";
import { accountMoved, ACCOUNT_MOVED } from "@/server/auth";
import { cookies } from "next/headers";
import { accountsOf, SESSION_COOKIE, standingOf, verifySession, type UserRecord } from "@/server/users";
import { moveTargetNameAvailable } from "@/lib/project-move-inventory";
import { isSafeName } from "@/lib/store";
import { platform } from "@/lib/platform";
import { allowedOf, countHasRoom, enforcedLimits, limitsSwitchedOn } from "@/platform/plan-limits";
import { billing } from "@/platform/billing";
import { settingText } from "@/platform/settings";
import { teamBrand } from "@/platform/team-brand";
import { measureStorage } from "@/platform/storage-measure";
import { inventoryProjectMove, moveSourceExists, moveTargetStorage } from "@/platform/project-move";
import { projectNames, workspaceCap } from "@/server/workspace-cap";

interface Organization { id: string; name: string }
export const managesOrganization = (standing: Pick<NonNullable<Awaited<ReturnType<typeof standingOf>>>, "role" | "workspaces"> | null) =>
  !!standing && (standing.role === "owner" || (standing.role === "admin" && standing.workspaces === null));

export async function canShowProjectMove(tenant: string, session: UserRecord | null) {
  return !!session && !session.viewAs && !session.session?.audience && session.tenant === tenant
    && managesOrganization(await standingOf(tenant, session.id));
}

export async function projectMoveViewerId(tenant: string) {
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value, { readOnly: true });
  return session && await canShowProjectMove(tenant, session) ? session.id : null;
}

export async function movePerson(req: NextRequest, project?: string, { cliLogin = true } = {}) {
  if (carriesAppToken(req)) throw new ApiError("A project move requires a person's sign-in.", 401);
  const who = await requirePerson(req, "project:manage", { cliLogin, readOnly: true });
  if (who.actor.readOnly || (!who.actor.credential && !who.actor.via)) {
    throw new ApiError("A project move requires a person's sign-in.", 401);
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const moved = accountMoved(req, who.tenant, who.actor.id, true);
    if (moved) throw Object.assign(new ApiError(moved, ACCOUNT_MOVED), { code: "account_moved" });
  }
  const current = await standingOf(who.tenant, who.actor.id);
  if (!managesOrganization(current) || who.actor.workspaces !== null) {
    throw new ApiError("A project move requires an Organization admin or owner with access to every Project.", 403);
  }
  if (project !== undefined && !isSafeName(project)) throw new ApiError("Invalid Project name.", 400);
  return who;
}

async function canPreviewInto(user: string, source: string, target: string) {
  if (source === target || !isSafeName(target)) return false;
  const standing = await standingOf(target, user);
  return managesOrganization(standing)
    && await teamBrand(source) === await teamBrand(target);
}

export async function moveTargets(who: Awaited<ReturnType<typeof movePerson>>, project: string, q: string): Promise<Organization[]> {
  await assertProjectMoveAccess(who.tenant, project, false);
  if (!await moveSourceExists(who.tenant, project)) throw new ApiError("Project not found.", 404);
  // An organization's slug is its display name. Read candidates only from
  // this person's current memberships, with the same check used by POST.
  const query = q.toLowerCase();
  const candidates = (await accountsOf(who.actor.id)).filter((m) => m.tenant !== who.tenant && isSafeName(m.tenant)
    && managesOrganization(m) && m.tenant.toLowerCase().includes(query));
  if (!candidates.length) return [];
  const brand = await teamBrand(who.tenant);
  const permitted = await Promise.all(candidates.map(async ({ tenant }) =>
    await teamBrand(tenant) === brand ? { id: tenant, name: tenant } : null));
  return permitted.flatMap((organization) => organization ? [organization] : []);
}

export async function previewProjectMove(who: Awaited<ReturnType<typeof movePerson>>, project: string, target: string) {
  if (!await canPreviewInto(who.actor.id, who.tenant, target)) throw targetUnavailable();
  await assertProjectMoveAccess(who.tenant, project, false);
  const inventory = await inventoryProjectMove(who.tenant, project);
  if (!inventory) throw new ApiError("Project not found.", 404);
  const capacity = await projectMoveCapacity(target, project, inventory.meteredBytes);
  if (!await canPreviewInto(who.actor.id, who.tenant, target)) throw targetUnavailable();
  const source = await standingOf(who.tenant, who.actor.id);
  if (!managesOrganization(source)) {
    throw new ApiError("Project move preview access changed.", 403);
  }
  return { impact: inventory.impact, blockers: inventory.blockers, capacity };
}

export async function projectMoveCapacity(target: string, project: string, incomingBytes: number | null, ignoringMove?: string) {
  const names = await projectNames(target, true, ignoringMove);
  const hosted = platform.edition() === "hosted";
  const limits = hosted ? await enforcedLimits(target, { fresh: true }) : null;
  const legacy = hosted && !limits && !await limitsSwitchedOn(target);
  const plan = legacy ? await billing().plan(target) : null;
  const allowed = limits ? allowedOf(limits, "projects") : legacy
    ? workspaceCap(plan, Number(settingText("FOLDRUN_PLAN_WORKSPACES"))) : null;
  const storageLimit = limits ? allowedOf(limits, "storage_gb") : null;
  const includedGb = typeof storageLimit === "number" ? storageLimit : hosted && storageLimit !== "unlimited"
    ? plan?.storageGb ?? (await billing().accountCredits?.(target))?.plan?.storageGb ?? null
    : null;
  const filesystemBytes = await moveTargetStorage(target, names);
  const usedBytes = filesystemBytes === null ? null : (await measureStorage(target, filesystemBytes)).bytes;
  const includedBytes = includedGb === null ? null : Math.round(includedGb * 2 ** 30);
  const projectedBytes = usedBytes === null || incomingBytes === null ? null : usedBytes + incomingBytes;
  // Storage beyond the plan's included bytes is metered. Projects have a
  // hard count cap, while the storage check reports the estimated overage.
  return {
    projects: {
      used: names.size, limit: typeof allowed === "number" ? allowed : null, fits: countHasRoom(allowed, names.size),
      nameAvailable: !names.has(project) && await moveTargetNameAvailable(target, project),
    },
    storage: {
      usedBytes, incomingBytes, projectedBytes, includedBytes,
      withinAllowance: projectedBytes === null || includedBytes === null ? null : projectedBytes <= includedBytes,
    },
  };
}

function targetUnavailable() {
  return Object.assign(new ApiError("This destination is unavailable for a project move preview.", 403), { code: "move_target_unavailable" });
}

export type ProjectMovePreview = Awaited<ReturnType<typeof previewProjectMove>>;
