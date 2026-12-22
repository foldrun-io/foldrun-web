import { versionedJson } from "@/server/api-version";
// The team behind an account. GET lists members with their roles; POST mints
// an invite link that grants one. An invite is a row (since 29 Oct 2026):
// the link names it, it works once, for seven days, and it can be revoked —
// GET/DELETE /v1/organization/invites. A newer invite to the same address revokes
// the older ones still pending.

import { mailBrand, originFor } from "@/server/brand";
import { NextRequest } from "next/server";
import { requireCaller, requirePerson, errorResponse, ApiError, viaDetail } from "@/server/api";
import { listMembers, mintInvite, findMember } from "@/server/users";
import { assertActorConfirmed } from "@/server/email-confirmed";
import { listWorkspaces } from "@/lib/store";
import { describeScope, scopeAllows } from "@/platform/scope";
import { sendInviteEmail } from "@/server/email";
import { publicOrigin } from "@/server/auth-flows";
import { audit } from "@/server/audit";
import { isRole, can } from "@/platform/permissions";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { countInvite, ONE_MAILBOX } from "@/server/invite-limits";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const members = await listMembers(tenant);
    // A caller scoped to some workspaces sees each teammate's scope only
    // where it overlaps their own — the names of the workspaces they were
    // not given are not learned from the team page. "All workspaces"
    // stays as it is: it names nothing.
    const visible = actor.workspaces === null
      ? members
      : members.map((m) => ({ ...m, workspaces: m.workspaces === null ? null : m.workspaces.filter((w) => scopeAllows(actor.workspaces, w)) }));
    return versionedJson(req, { members: visible });
  } catch (err) {
    return errorResponse(err);
  }
}

async function postOnce(req: NextRequest) {
  try {
    // A person: signed in, or their own `foldrun login` key (at the lower
    // of its role and theirs — an owner's key invites no admin).
    const { tenant, actor } = await requirePerson(req, "organization:manage", { cliLogin: true });
    const body = (await jsonObject(req, { optional: true })) as { role?: unknown; workspaces?: unknown; email?: unknown; send?: unknown };
    const role = body.role ?? "editor";
    if (!isRole(role) || role === "owner") throw new ApiError("role must be viewer, editor or admin", 400);
    if (role === "admin" && !can(actor.role, "admins:manage")) {
      throw new ApiError("only the owner can invite an admin", 403);
    }
    // Scope: null (or absent) opens every workspace; a list opens those.
    // Nobody can hand out more than they hold.
    // Anything else is a 400, never an invite to every project (`projects`
    // arrives here as `workspaces`, server/project-request-names.ts).
    if (body.workspaces !== undefined && body.workspaces !== null
      && (!Array.isArray(body.workspaces) || body.workspaces.some((w) => typeof w !== "string"))) {
      throw new ApiError("projects must be a list of project names or null", 400);
    }
    let workspaces: string[] | null = null;
    if (Array.isArray(body.workspaces)) {
      workspaces = body.workspaces as string[];
      const have = listWorkspaces(tenant).map((w) => w.name);
      const unknown = workspaces.filter((w) => !have.includes(w));
      if (unknown.length) throw new ApiError(`no such project: ${unknown.join(", ")}`, 400);
      if (actor.workspaces && workspaces.some((w) => !actor.workspaces!.includes(w))) throw new ApiError("you can only share projects you can open", 403);
    } else if (actor.workspaces) {
      throw new ApiError("you are scoped to some projects, so an invite must name which", 403);
    }
    const email = typeof body.email === "string" && body.email.trim() ? body.email.trim().toLowerCase() : null;
    // One mailbox, exactly: a comma or a bracket would be read by the mailer
    // as more than one, and counted by the day's limit as another.
    if (email && !ONE_MAILBOX.test(email)) throw new ApiError(`"${email}" is not an email address`, 400);
    // Refusals first, so one that makes nothing counts against nobody's day.
    await assertActorConfirmed(tenant, actor);
    if (email && (await findMember(tenant, { email }))) throw new ApiError(`${email} is already a member of this organization`, 409);
    await countInvite(tenant, actor.id, email && body.send !== false ? email : null);
    const invite = await mintInvite(tenant, role, { workspaces, email, by: { id: actor.id, email: actor.name, role: actor.role, workspaces: actor.workspaces } });
    const path = `/signup?invite=${encodeURIComponent(invite.token)}`;
    // The same origin the reset and verify mails use: FOLDRUN_PUBLIC_URL,
    // else the request's own. Built from x-forwarded-host with an http://
    // default, this mailed an http:// link to whatever host header a
    // client chose to send.
    const origin = publicOrigin(req);
    let sent: { ok: true } | { ok: false; error: string } | null = null;
    if (email && body.send !== false) {
      // The team's brand (CloudAgent's page asks as CloudAgent): its name in the mail, its address in the link.
      const brand = await mailBrand(req, tenant);
      sent = await sendInviteEmail(tenant, email, `${originFor(origin, brand)}/signup?invite=${encodeURIComponent(invite.mailToken)}`, { from: actor.name, role, scope: describeScope(workspaces), expires: invite.expires }, brand);
    }
    if (invite.superseded.length) {
      await audit("member.invite_revoked", { actor: actor.name, tenant, subject: email, detail: { invites: invite.superseded, reason: "superseded by a newer invite to the same address", ...viaDetail(actor) } });
    }
    await audit("member.invited", { actor: actor.name, tenant, subject: email, detail: { inviteId: invite.id, role, workspaces, email, sent: sent?.ok ?? null, superseded: invite.superseded, ...viaDetail(actor) } });
    return versionedJson(req, {
      ok: true,
      id: invite.id,
      role,
      workspaces,
      email,
      path,
      expires: invite.expires.toISOString(),
      sent: sent ? sent.ok : null,
      sendError: sent && !sent.ok ? sent.error : null,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** At most once per Idempotency-Key — server/idempotency.ts. */
export async function POST(...args: Parameters<typeof postOnce>) {
  // `path` carries the join token: answered once, never kept for a replay.
  return idempotent(args[0], () => postOnce(...args), { secretFields: ["path"] });
}
