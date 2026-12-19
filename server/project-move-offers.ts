import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { ApiError, errorResponse } from "@/server/api";
import { pinnedBefore, PROJECT_MOVE_VERSION, requestVersion } from "@/server/api-version";
import { credentialStands } from "@/server/auth";
import { listMembers, membersFrom, ownerOf, SESSION_COOKIE, standingIn, verifiedOwnerOrganizations, verifySession, withPeople, type UserRecord } from "@/server/users";
import { SESSION_DAYS } from "@/server/sessions";
import { managesOrganization, movePerson, projectMoveCapacity } from "@/server/project-move";
import { sessionMac } from "@/server/session-mac";
import { isSafeName } from "@/lib/store";
import { adminState } from "@/platform/admin";
import { rateLimit } from "@/platform/cache";
import type { Db } from "@/platform/db";
import { inventoryProjectMove, projectMoveIdentity, lockedMoveInventory } from "@/platform/project-move";
import { createMove, listMoves, moveStatus, readMove, saveMove, type MoveAction, type MoveDestination, type MoveDirection, type MoveOffer, type MoveStatus } from "@/platform/project-move-offers";
import { setting } from "@/platform/settings";
import { assertProjectMoveAccess, lockMoveEndpoints, ProjectMoving, lockMoveSnapshots, projectMoveNames } from "@/platform/project-move-fence";
import { assertMoveLayout, endpoints, MoveExecutionError, moveObjectStoreAvailable } from "@/platform/project-move-worker";
import { platform } from "@/lib/platform";
import { flushRevisions, snapshotFiles } from "@/lib/workspace-revisions";
import { assertMoveScheduleLimits } from "@/server/workspace-policy";
import { withMoveProjectLocks } from "@/server/workspace-cap";
import { teamBrand } from "@/platform/team-brand";

type Person = Awaited<ReturnType<typeof movePerson>>;
const DAY = 86_400_000;
const FRESH_SIGN_IN = 15 * 60_000;
const actions = ["accept", "decline", "cancel", "propose_name", "confirm_name"] as const;
const moveId = /^pm_[a-f0-9]{32,64}$/;
const safeName = (value: unknown): value is string => typeof value === "string" && value.length <= 64 && isSafeName(value);
export const projectMoveOffersEnabled = () => setting("projects.move_offers") === true;
export const projectMoveExecutionEnabled = () => setting("projects.move_execution") === true;

function fail(message: string, status: number, code: string, retryAfter?: number): never {
  throw Object.assign(new ApiError(message, status), { code, retryAfter });
}

export function requireMoveVersion(req: NextRequest, write = false) {
  if (write && !projectMoveOffersEnabled()) fail("Project move offers are unavailable.", 404, "feature_off");
  if (pinnedBefore(req, PROJECT_MOVE_VERSION)) fail(`Project move offers require Foldrun-Version ${PROJECT_MOVE_VERSION}.`, 400, "version_required");
}

export function moveError(req: NextRequest, err: unknown) {
  const res = errorResponse(err, req);
  res.headers.set("foldrun-version", requestVersion(req));
  res.headers.set("cache-control", "no-store");
  return res;
}

export function moveResponseInit(req: NextRequest, status = 200, headers?: Record<string, string>): ResponseInit {
  return { status, headers: { "cache-control": "no-store", "foldrun-version": requestVersion(req), ...headers } };
}

function writeKey(req: NextRequest, who: Person, operation: string, body: unknown) {
  const key = req.headers.get("idempotency-key")?.trim();
  if (key && key.length > 255) fail("Idempotency-Key is at most 255 characters.", 400, "invalid_idempotency_key");
  return {
    id: key ? sessionMac(JSON.stringify([who.tenant, who.actor.id, operation, key])) : randomUUID().replaceAll("-", ""),
    fingerprint: sessionMac(JSON.stringify(body)),
  };
}

function checkReplay(saved: string, presented: string) {
  if (saved !== presented) fail("This Idempotency-Key was used with a different request.", 422, "idempotency_mismatch");
}

export function parseMoveDestination(value: unknown): MoveDestination {
  const to = value as { organizationId?: unknown; ownerEmail?: unknown } | null;
  if (to && typeof to === "object" && Object.keys(to).length === 1) {
    if (safeName(to.organizationId)) return { organizationId: to.organizationId };
    if (typeof to.ownerEmail === "string" && to.ownerEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.ownerEmail)) {
      return { ownerEmail: to.ownerEmail.toLowerCase() };
    }
  }
  return fail("Provide one exact organization ID or owner email.", 400, "invalid_move_destination");
}

export async function sendMove(req: NextRequest, who: Person, project: string, to: MoveDestination) {
  const key = writeKey(req, who, `send:${project}`, to);
  const id = `pm_${key.id}`;
  const location = { location: `/v1/organization/project-moves/${id}` };
  const receipt = (offer: MoveOffer, replay = false) => {
    checkReplay(offer.sendFingerprint, key.fingerprint);
    return {
      body: { id, status: "requested", expiresAt: offer.expiresAt },
      init: moveResponseInit(req, 202, { ...location, ...(replay ? { "idempotent-replayed": "true" } : {}) }),
    };
  };
  const prior = await readMove(id);
  if (prior) return receipt(prior, true);
  await freshSignIn(req, who, "send");
  await assertProjectMoveAccess(who.tenant, project, true);

  const limits = await Promise.all([
    rateLimit(`project-move:actor:${who.actor.id}`, 8, 3600),
    rateLimit(`project-move:source:${who.tenant}`, 20, 3600),
  ]);
  const retryAfter = Math.max(0, ...limits.map((limit) => limit.allowed ? 0 : limit.retryAfter));
  if (retryAfter) fail("Too many project move offers. Try again later.", 429, "rate_limited", retryAfter);
  const identity = await projectMoveIdentity(who.tenant, project);
  if (!identity) fail("Project not found.", 404, "project_not_found");
  if (identity.instance === "unsupported") fail("This project layout is unsupported.", 422, "unsupported_project_data");

  const offer = await withPeople(async (users, tx) => {
    const person = await currentPerson(who, users, tx);
    const limit = await rateLimit(`project-move:destination:${sessionMac(JSON.stringify(to))}`, 12, 3600);
    if (!limit.allowed) fail("Too many project move offers. Try again later.", 429, "rate_limited", limit.retryAfter);
    return createMove({
      id, source: who.tenant, project, sourceActor: who.actor.id, sourceStay: person.stay, sourceInstance: identity.instance,
      to, status: "requested", expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
      revision: 0,
      notices: [{ action: "requested", actor: who.actor.id, event: 0, at: Date.now() }], sendFingerprint: key.fingerprint, decisions: {},
    }, tx);
  });
  if (!offer) fail("This project already has an active move offer.", 409, "move_active");
  return receipt(offer);
}

async function visibleMove(tenant: string, id: string) {
  const offer = moveId.test(id) ? await readMove(id) : undefined;
  if (offer?.source === tenant) return { offer, side: "outgoing" as const };
  if (offer?.target === tenant) return { offer, side: "incoming" as const };
  return fail("Project move not found.", 404, "move_not_found");
}

export function moveReceipt(offer: MoveOffer, side: MoveDirection, now = Date.now()) {
  const status = moveStatus(offer, now);
  return {
    id: offer.id, project: offer.project, status, expiresAt: offer.expiresAt,
    direction: side,
    ...(offer.execution ? { phase: offer.execution.phase } : {}),
    ...(offer.execution?.failure ? { failure: offer.execution.failure } : {}),
    ...(side === "incoming" && status === "moved" && offer.execution?.skillMapping?.length ? { skillMapping: offer.execution.skillMapping } : {}),
    ...(side === "incoming" && status === "moved" && offer.execution?.checklist ? { checklist: offer.execution.checklist } : {}),
    ...(side === "incoming" ? { sourceOrganization: offer.source, targetProject: offer.targetProject ?? offer.project } : {}),
    ...(side === "outgoing" && offer.targetProject ? { targetProject: offer.targetProject } : {}),
  };
}

const reviewable = (offer: MoveOffer) => ["requested", "awaiting_name_confirmation"].includes(moveStatus(offer));

const rosterFor = (members: ReturnType<typeof membersFrom>, name: string) =>
  members.filter((m) => m.owner || m.workspaces === null || m.workspaces.includes(name))
    .map((m) => [m.id, m.role]).sort();

export function assertMoveRoster(offer: MoveOffer, users: readonly UserRecord[]) {
  const roster = rosterFor(membersFrom(users, offer.target!), offer.targetProject ?? offer.project);
  if (JSON.stringify(roster) !== JSON.stringify(offer.execution?.roster)) {
    throw new MoveExecutionError("target_changed", "The approved destination access changed.", 409);
  }
}

async function moveReview(offer: MoveOffer, projectName = offer.targetProject ?? offer.project) {
  const [identity, inventory, members] = await Promise.all([
    projectMoveIdentity(offer.source, offer.project, offer.sourceInstance),
    inventoryProjectMove(offer.source, offer.project),
    listMembers(offer.target!),
  ]);
  if (!inventory || identity?.instance !== offer.sourceInstance) fail("The source project is no longer available.", 409, "move_source_changed");
  const capacity = await projectMoveCapacity(offer.target!, projectName, inventory.meteredBytes, offer.id);
  const roster = rosterFor(members, projectName);
  const impact = inventory.impact.map(({ names: _names, ...item }) => item);
  const reviewVersion = sessionMac(JSON.stringify([
    offer.id, offer.target, projectName, identity.head, inventory.impact, inventory.blockers, capacity, roster,
  ]));
  return { reviewVersion, reviewBasis: sessionMac(JSON.stringify([identity.head, inventory.impact, roster])), impact, blockers: inventory.blockers, capacity, accessCount: roster.length, roster, databaseBasis: inventory.databaseBasis, head: identity.head };
}

export async function moveList(tenant: string, direction: MoveDirection, cursor?: string) {
  if (cursor !== undefined && !moveId.test(cursor)) fail("Invalid move cursor.", 400, "invalid_cursor");
  const rows = await listMoves(tenant, direction, cursor);
  return { moves: rows.slice(0, 30).map((offer) => moveReceipt(offer, direction)), nextCursor: rows.length > 30 ? rows[29].id : null };
}

export type MoveReceipt = ReturnType<typeof moveReceipt> & Partial<Omit<Awaited<ReturnType<typeof moveReview>>, "roster" | "reviewBasis" | "databaseBasis" | "head">> & {
  executionAvailable?: boolean;
  executionBlocker?: string;
  needsNameConfirmation?: boolean;
  sourceUnavailable?: boolean;
};

export async function moveDetail(tenant: string, id: string): Promise<MoveReceipt> {
  const { offer, side } = await visibleMove(tenant, id);
  const receipt = moveReceipt(offer, side);
  if (!reviewable(offer) || (side === "outgoing" && !offer.targetProject)) return receipt;
  try {
    const { roster: _roster, reviewBasis: _reviewBasis, databaseBasis: _databaseBasis, head: _head, ...review } = await moveReview(offer);
    if (side === "incoming") {
      const enabled = projectMoveOffersEnabled() && projectMoveExecutionEnabled();
      let executionAvailable = enabled && platform.edition() === "hosted" && moveObjectStoreAvailable();
      if (executionAvailable) {
        try {
          const inventory = await inventoryProjectMove(offer.source, offer.project);
          if (inventory) await assertMoveLayout(offer, inventory);
          else executionAvailable = false;
        } catch (err) {
          if (!(err instanceof MoveExecutionError)) throw err;
          executionAvailable = false;
        }
      }
      return {
        ...receipt, ...review, executionAvailable,
        ...(enabled && !executionAvailable ? { executionBlocker: "unsupported_layout" } : {}),
        needsNameConfirmation: !!offer.targetProject && review.reviewVersion !== offer.confirmedReview,
      };
    }
    return { ...receipt, reviewVersion: review.reviewVersion, impact: review.impact, blockers: review.blockers, needsNameConfirmation: offer.proposedReview === review.reviewVersion };
  } catch (err) {
    if ((err as { code?: string }).code !== "move_source_changed") throw err;
    return { ...receipt, sourceUnavailable: true };
  }
}

async function currentPerson(who: Person, users: readonly UserRecord[], tx?: Db) {
  const current = standingIn(users, who.tenant, who.actor.id);
  if (!current || !managesOrganization(current)) fail("Organization admin access changed.", 403, "move_membership_changed");
  const credential = who.actor.credential ?? (who.actor.via && { key: who.actor.via.cliLoginKey });
  if (!credential || !await credentialStands(who.tenant, current.person, credential, tx)) {
    fail("Sign in again to manage project moves.", 401, "move_sign_in_required");
  }
  return current;
}

function requireReview(review: Awaited<ReturnType<typeof moveReview>>, version: unknown) {
  if (review.reviewVersion !== version) fail("The move impact changed. Review it again.", 409, "stale_review");
}

async function freshSignIn(req: NextRequest, who: Person, what = "accept") {
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value, { readOnly: true });
  // Switching organizations retains the original expiration, so it cannot refresh this proof.
  const expires = session?.session?.expires ?? 0;
  const age = Date.now() - (expires - SESSION_DAYS * DAY);
  if (session?.id !== who.actor.id || session.tenant !== who.tenant || session.viewAs
      || session.session?.audience || age < 0 || age > FRESH_SIGN_IN) {
    fail(`Sign in again to ${what} this project move.`, 401, "fresh_sign_in_required");
  }
}

export async function decideMove(req: NextRequest, who: Person, id: string, body: Record<string, unknown>) {
  const action = body.action as MoveAction;
  if (!actions.includes(action)
      || (body.execute !== undefined && (action !== "accept" || typeof body.execute !== "boolean"))
      || (body.projectName !== undefined && (action !== "propose_name" || !safeName(body.projectName)))
      || (action === "propose_name" && !safeName(body.projectName))
      || ((action === "accept" || action === "confirm_name" || body.reviewVersion !== undefined)
        && (typeof body.reviewVersion !== "string" || !/^[a-f0-9]{64}$/.test(body.reviewVersion)))) {
    fail("Invalid project move decision.", 400, "invalid_move_decision");
  }
  const key = writeKey(req, who, `decision:${id}`, [action, body.projectName, body.reviewVersion, ...(body.execute === true ? [true] : [])]);
  const { offer, side } = await visibleMove(who.tenant, id);
  if ((action === "cancel" || action === "confirm_name") !== (side === "outgoing")) {
    fail("This organization cannot make that decision.", 403, "move_wrong_side");
  }
  const response = (status: MoveStatus, replay = false) => ({
    body: { id, status },
    init: moveResponseInit(req, action === "accept" ? 202 : 200, replay ? { "idempotent-replayed": "true" } : undefined),
  });
  const replayOf = (move: MoveOffer) => {
    const saved = move.decisions[key.id];
    if (!saved) return;
    checkReplay(saved.fingerprint, key.fingerprint);
    return response(saved.status, true);
  };
  const replay = replayOf(offer);
  if (replay) return replay;
  const status = moveStatus(offer);
  if (status === "expired") fail("This project move offer expired.", 410, "move_expired");
  if (!reviewable(offer) && !(action === "cancel" && status === "accepted")) fail("This offer cannot take that decision.", 409, "move_state_conflict");
  if (action === "confirm_name" && status !== "awaiting_name_confirmation") fail("There is no name proposal to confirm.", 409, "move_state_conflict");
  if (action === "accept") await freshSignIn(req, who);

  const execute = action === "accept" && body.execute === true;
  if (execute && !projectMoveExecutionEnabled()) fail("Project move execution is unavailable.", 404, "feature_off");
  if (execute && (platform.edition() !== "hosted" || !moveObjectStoreAvailable())) {
    fail("Project move execution requires hosted Postgres records, revision mirrors and object storage.", 422, "unsupported_project_data");
  }
  const decide = async () => {
    if (execute) {
      const { pending } = await flushRevisions({ tenant: offer.source, workspace: offer.project });
      if (pending) fail("Source changes are still publishing.", 409, "move_blocked", 5);
    }
    const checksImpact = action === "accept" || action === "confirm_name" || action === "propose_name";
    const review = checksImpact ? await moveReview(offer, body.projectName as string | undefined) : null;
    let patch: Partial<MoveOffer>;
    switch (action) {
      case "propose_name":
        if (!review!.capacity.projects.nameAvailable) fail("The proposed project name is in use.", 409, "move_name_conflict");
        patch = { status: "awaiting_name_confirmation", targetProject: body.projectName as string, proposedBy: who.actor.id, proposedReview: review!.reviewVersion, confirmedReview: undefined, confirmedBy: undefined, confirmedStay: undefined };
        break;
      case "confirm_name":
        requireReview(review!, body.reviewVersion);
        if (offer.proposedReview !== review!.reviewVersion) fail("The destination must renew the name proposal for this review.", 409, "stale_review");
        patch = { status: "requested", confirmedReview: review!.reviewVersion, confirmedBy: who.actor.id };
        break;
      case "accept":
        requireReview(review!, body.reviewVersion);
        await refuseLifecycle(offer);
        if (offer.targetProject && offer.confirmedReview !== review!.reviewVersion) fail("The source must confirm the proposed name for this review.", 409, "stale_review");
        if (!review!.capacity.projects.nameAvailable) fail("The destination project name is in use.", 409, "move_name_conflict");
        if (!review!.capacity.projects.fits) fail("The destination is at its project limit.", 402, "plan_limit");
        if (review!.blockers.some((b) => b.code === "inventory_unavailable")) fail("Project inventory is temporarily unavailable.", 503, "move_inventory_unavailable", 5);
        if (review!.blockers.some((b) => b.code === "unsupported_layout" || b.code === "unclassified_records")) fail("Project data is unsupported.", 422, "unsupported_project_data");
        if (review!.blockers.length) fail("The project has work that must finish first.", 409, "move_blocked");
        if ((await adminState(offer.target!)).suspended) fail("The destination organization is suspended.", 403, "move_target_suspended");
        if (execute) await checkMoveExecution(offer);
        patch = {
          status: execute ? "moving" : "accepted", acceptedBy: who.actor.id, acceptedReview: review!.reviewVersion,
          ...(execute ? { execution: { phase: "reserved", startedAt: Date.now() } as const } : {}),
        };
        break;
      case "cancel": patch = { status: "cancelled", to: undefined }; break;
      case "decline": patch = { status: "declined" }; break;
    }

    return withPeople(async (users, tx) => {
      const current = await currentPerson(who, users, tx);
      if (execute) {
        await lockMoveSnapshots(tx!, offer.source, offer.target!);
        await lockMoveEndpoints(tx!, endpoints(offer));
      }
      const live = (await readMove(id, tx, true))!;
      const repeated = replayOf(live);
      if (repeated) return repeated;
      if (moveStatus(live) === "expired") fail("This project move offer expired.", 410, "move_expired");
      if (live.consentRevision !== offer.consentRevision) fail("The offer changed. Reload it and try again.", 409, "move_state_conflict");
      if (checksImpact) {
        const sender = standingIn(users, offer.source, offer.sourceActor);
        if (!sender || !managesOrganization(sender) || sender.stay !== offer.sourceStay) {
          fail("The sender no longer has permission to move this project.", 403, "move_membership_changed");
        }
        const proposer = offer.proposedBy && standingIn(users, offer.target!, offer.proposedBy);
        if (action !== "propose_name" && offer.proposedBy && (!proposer || !managesOrganization(proposer) || proposer.stay !== offer.proposedStay)) {
          fail("The name proposal needs a current destination admin.", 403, "move_membership_changed");
        }
        const confirmer = offer.confirmedBy && standingIn(users, offer.source, offer.confirmedBy);
        if (action === "accept" && offer.confirmedBy && (!confirmer || !managesOrganization(confirmer) || confirmer.stay !== offer.confirmedStay)) {
          fail("The source must confirm the name again.", 403, "move_membership_changed");
        }
        const name = (body.projectName as string | undefined) ?? offer.targetProject ?? offer.project;
        const roster = rosterFor(membersFrom(users, offer.target!), name);
        if (JSON.stringify(review!.roster) !== JSON.stringify(roster)) fail("The destination access changed. Review it again.", 409, "stale_review");
      }
      if (execute) {
        const latest = await lockedMoveInventory(tx!, live.source, live.project);
        if (latest.head !== review!.head || latest.databaseBasis !== review!.databaseBasis) {
          fail("The move impact changed. Review it again.", 409, "stale_review");
        }
        patch.execution = { ...patch.execution!, reviewBasis: review!.reviewBasis, roster: review!.roster };
      }
      const now = Date.now();
      if (action === "accept") {
        patch.acceptedStay = current.stay;
        patch.acceptedAt = new Date(now).toISOString();
      }
      if (action === "propose_name") patch.proposedStay = current.stay;
      if (action === "confirm_name") patch.confirmedStay = current.stay;
      const nextStatus = patch.status!;
      // The source's cancellation must not wait on private destination work.
      const notices = action === "cancel" ? live.notices.filter((notice) => notice.action !== "offer" && notice.action !== "ambiguous") : live.notices;
      const next = await saveMove(live, {
        ...patch,
        consentRevision: (live.consentRevision ?? 0) + 1,
        notices: [...notices, { action, actor: who.actor.id, event: live.revision + 1, at: now }],
        decisions: { ...live.decisions, [key.id]: { fingerprint: key.fingerprint, status: nextStatus } },
      }, tx);
      if (!next) fail("The offer changed. Reload it and try again.", 409, "move_state_conflict");
      return response(nextStatus);
    });
  };
  return execute ? withMoveProjectLocks(offer.source, offer.project, offer.target!, offer.targetProject ?? offer.project, decide) : decide();
}

// A rename or delete that stopped half way keeps its mark after its lock is
// gone: accepting then would copy a half-deleted project, or reserve a name a
// rename in the destination is still taking (security check, 19 Dec 2026).
async function refuseLifecycle(offer: MoveOffer) {
  try {
    await assertProjectMoveAccess(offer.source, offer.project, true);
    await assertProjectMoveAccess(offer.target!, offer.targetProject ?? offer.project, true);
  } catch (err) {
    if (err instanceof ProjectMoving) fail("A rename or delete of this project, or of the destination name, has not finished.", 409, "move_blocked", 5);
    throw err;
  }
}

export async function checkMoveExecution(offer: MoveOffer) {
  if (offer.execution?.reviewBasis) {
    const review = await moveReview(offer);
    if (review.reviewBasis !== offer.execution.reviewBasis) {
      throw new MoveExecutionError("source_changed", "The approved project data or destination access changed.", 409);
    }
  }
  const name = offer.targetProject ?? offer.project;
  const [identity, inventory, target, brand, sourceBrand, names] = await Promise.all([
    projectMoveIdentity(offer.source, offer.project, offer.sourceInstance),
    inventoryProjectMove(offer.source, offer.project),
    adminState(offer.target!),
    teamBrand(offer.target!),
    teamBrand(offer.source),
    projectMoveNames(offer.target!, offer.id),
  ]);
  if (!inventory || !identity?.head || identity.instance !== offer.sourceInstance) {
    throw new MoveExecutionError("source_changed", "The source project is no longer available.", 409);
  }
  if (inventory.blockers.length) throw new MoveExecutionError("source_changed", "The source project has work that must finish first.", 409);
  if (target.suspended || brand !== sourceBrand || names.cleaning.has(name)) {
    throw new MoveExecutionError("target_changed", "The destination organization or project name is unavailable.", 409);
  }
  await assertMoveLayout(offer, inventory);
  if (inventory.impact.some((item) => item.kind === "schedules" && item.count)) {
    const flows = await snapshotFiles(offer.source, offer.project, identity.head, "flows");
    if (!flows) throw new Error("The source project revision could not be read.");
    try {
      await assertMoveScheduleLimits(offer.target!, name, flows);
    } catch (err) {
      if ((err as { code?: string }).code === "plan_limit") {
        throw new MoveExecutionError("target_changed", "The move exceeds the destination's schedule limits.", 402);
      }
      throw err;
    }
  }
  const capacity = await projectMoveCapacity(offer.target!, name, inventory.meteredBytes, offer.id);
  assertMoveCapacity(capacity);
}

export function assertMoveCapacity(capacity: Awaited<ReturnType<typeof projectMoveCapacity>>) {
  if (!capacity.projects.nameAvailable || !capacity.projects.fits) {
    throw new MoveExecutionError("target_changed", "The destination name or project capacity has changed.", capacity.projects.fits ? 409 : 402);
  }
  if (capacity.storage.projectedBytes === null) throw new Error("The destination storage inventory is unavailable.");
}


export async function resolveMoveDestination(source: string, to: MoveDestination) {
  const brand = await teamBrand(source);
  if ("organizationId" in to) {
    const target = to.organizationId;
    if (target !== source && await ownerOf(target) && await teamBrand(target) === brand) return { target };
    return {};
  }
  const owned = await verifiedOwnerOrganizations(to.ownerEmail);
  if (owned.length > 1) return { ambiguous: to.ownerEmail };
  const [target] = owned;
  if (target && target !== source && await teamBrand(target) === brand) return { target };
  return {};
}

