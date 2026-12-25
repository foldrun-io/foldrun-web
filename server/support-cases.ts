// Support cases at the web's doors (26 Dec 2026; the rules are the platform's, support-cases.ts): who reads which case,
// the body limit, and the mail when a case waits on somebody.
//
// A person is one viewer however they sign in: their sessions and their own `foldrun login` keys read the same cases. Any
// other key reads what it opened itself. An owner or admin of the whole organization reads every case in it.

import type { NextRequest } from "next/server";
import { ApiError, cliLoginPerson, requireCaller, requireHosted } from "@/server/api";
import type { Actor } from "@/server/auth";
import { refuseWhenLimited } from "@/server/limits";
import { findMember } from "@/server/users";
import { dashboardOf, platformSend } from "@/server/email";
import { opsError } from "@/lib/ops-log.ts";
import { platformAccount } from "@/platform/admin";
import { BRAND_NAMES, teamBrand } from "@/platform/team-brand";
import { caseAssignee, CaseError, casesEnabled, CASE_LIMITS, operatorsToTell, type CaseViewer, type SupportCase } from "@/platform/support-cases";
import * as fa from "./mail-fa.ts";

/** Three files of 2 MB as base64, the message beside them, and the JSON around both. */
export const CASE_BODY_MAX = Math.ceil((CASE_LIMITS.files * CASE_LIMITS.fileBytes * 4) / 3) + 256 * 1024;
/** Cases and messages one person, or one key, may send an hour. */
const SENT_PER_HOUR = 60;

export const viewerOf = (tenant: string, actor: Pick<Actor, "id" | "role" | "workspaces" | "kind"> & { name: string }): CaseViewer => ({
  tenant,
  actor: `${actor.kind}:${actor.id}`,
  userId: actor.kind === "user" ? actor.id : null,
  person: actor.name.includes("@") ? actor.name.trim().toLowerCase() : null,
  all: actor.workspaces === null && (actor.role === "owner" || actor.role === "admin"),
});

/** The caller as a viewer of cases. An install with no operators to answer has no such door. */
export async function caseCaller(req: NextRequest, write = false): Promise<{ who: CaseViewer; actor: Actor }> {
  const { tenant, actor } = await requireCaller(req);
  requireHosted();
  if (!casesEnabled()) throw new ApiError("not found", 404);
  if (write && actor.readOnly) throw new ApiError("a support view reads an organization's cases and writes in none", 403);
  const person = actor.kind === "key" && actor.origin === "cli-login" ? await cliLoginPerson(tenant, actor) : null;
  return { who: viewerOf(tenant, person ?? actor), actor };
}

export const limited = (who: CaseViewer) => refuseWhenLimited(`support-case:${who.tenant}:${who.actor}`, SENT_PER_HOUR, 3600);

/** The JSON body, whole or refused. */
export async function caseBody(req: NextRequest): Promise<unknown> {
  const tooBig = () => new ApiError(`a message with its files is at most ${CASE_LIMITS.files} files of ${CASE_LIMITS.fileBytes / 1024 / 1024} MB`, 413);
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CASE_BODY_MAX) throw tooBig();
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > CASE_BODY_MAX) throw tooBig();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError("the body is not JSON", 400);
  }
}

/** A platform refusal as the door answers it. */
export const caseRefusal = (err: unknown): unknown => (err instanceof CaseError ? new ApiError(err.message, err.status) : err);

/** A line of the message for a mail: enough to know what it is about. */
const start = (s: string) => { const one = s.replace(/\s+/g, " ").trim(), cut = [...one].slice(0, 600).join(""); return cut === one ? one : `${cut}…`; };

/** A case waits on support: mail whose case it is, or every operator. A mail that cannot go never undoes what was saved. */
export async function tellSupport(who: CaseViewer, k: SupportCase, body: string): Promise<void> {
  try {
    const brand = await teamBrand(who.tenant), to = await operatorsToTell(await caseAssignee(k.id));
    const text = `${who.person ?? "An API key"} of ${who.tenant} (${BRAND_NAMES[brand]}) wrote on support case #${k.number}, ${k.severity} severity: ${k.subject}\n\n${start(body)}\n\nAnswer it in the operator console, under Support.\n`;
    await Promise.all(to.map((address) => platformSend(platformAccount(), address, `Support case #${k.number}: ${k.subject}`, text, { plainLinks: true }, "account")));
  } catch (err) {
    opsError("support.operators_not_told", err, { tenant: who.tenant });
  }
}

/** Support answered: mail the person who opened the case, at their address now, while they are still a member. */
export async function tellCustomer(k: { id: string; tenant: string; userId: string | null; number: number; subject: string }, body: string): Promise<void> {
  try {
    const member = k.userId ? await findMember(k.tenant, { id: k.userId }) : null;
    if (!member) return;
    const brand = await teamBrand(k.tenant), name = BRAND_NAMES[brand], url = `${dashboardOf(brand)}/dashboard/help/cases/${k.id}`;
    const m = brand === "cloudagent" ? fa.caseAnsweredMail(k.number, k.subject, start(body), url, name) : {
      subject: `${name} support answered: ${k.subject}`,
      text: `${name} support answered your case #${k.number}, "${k.subject}":\n\n${start(body)}\n\nRead it all and answer in the dashboard:\n${url}\n`,
    };
    await platformSend(k.tenant, member.email, m.subject, m.text, { plainLinks: true }, "account", undefined, brand);
  } catch (err) {
    opsError("support.customer_not_told", err, { tenant: k.tenant });
  }
}
