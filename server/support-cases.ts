// Support cases at the web's doors (26 Dec 2026; the rules are the platform's, support-cases.ts): who reads which case,
// the body limit, and the mail when a case waits on somebody.
//
// A person is one viewer however they sign in: their sessions and their own `foldrun login` keys read the same cases. Any
// other key, an admin's too, reads what it opened itself. A person who is an owner or admin of the whole organization reads
// every case in it.

import type { NextRequest, NextResponse } from "next/server";
import { ApiError, cliLoginPerson, errorResponse, requireCaller, requireHosted } from "@/server/api";
import type { Actor } from "@/server/auth";
import { NO_REPLAY_HEADER } from "@/server/idempotency";
import { refuseWhenLimited, tooManyAttempts } from "@/server/limits";
import { findMember } from "@/server/users";
import { dashboardOf, platformSend } from "@/server/email";
import { opsError } from "@/lib/ops-log.ts";
import { platformAccount } from "@/platform/admin";
import { BRAND_NAMES, teamBrand } from "@/platform/team-brand";
import { caseAssignee, CaseError, casesEnabled, CASE_LIMITS, operatorsToTell, type CaseViewer, type SupportCase } from "@/platform/support-cases";
import * as fa from "./mail-fa.ts";

/** Three files of 2 MB as base64, the message beside them, and the JSON around both. */
export const CASE_BODY_MAX = Math.ceil((CASE_LIMITS.files * CASE_LIMITS.fileBytes * 4) / 3) + 256 * 1024;
/** Cases and messages one person may send an hour; the keys with no person behind them share one hour in an organization. */
const SENT_PER_HOUR = 60;

export const viewerOf = (tenant: string, actor: Pick<Actor, "id" | "role" | "workspaces" | "kind"> & { name: string }): CaseViewer => ({
  tenant,
  actor: `${actor.kind}:${actor.id}`,
  userId: actor.kind === "user" ? actor.id : null,
  person: actor.name.includes("@") ? actor.name.trim().toLowerCase() : null,
  all: actor.kind === "user" && actor.workspaces === null && (actor.role === "owner" || actor.role === "admin"),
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

/** A 429 is never kept under the Idempotency-Key: the same message sent again after Retry-After is taken then. */
function forNow(req: NextRequest, res: NextResponse): NextResponse {
  if (req.headers.get("idempotency-key")?.trim()) res.headers.set(NO_REPLAY_HEADER, "1");
  return res;
}
export async function limited(req: NextRequest, who: CaseViewer): Promise<NextResponse | null> {
  const slow = await refuseWhenLimited(who.userId ? `support-case:user:${who.userId}` : `support-case:${who.tenant}:keys`, SENT_PER_HOUR, 3600);
  return slow && forNow(req, slow);
}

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

/** A refusal as the door answers it; a day's limit is one to try again later, as the hour's is. */
export function caseRefused(req: NextRequest, err: unknown): NextResponse {
  if (err instanceof CaseError && err.status === 429) return forNow(req, tooManyAttempts(3600, err.message));
  return errorResponse(err instanceof CaseError ? new ApiError(err.message, err.status) : err) as NextResponse;
}

/** A line of the message for a mail: enough to know what it is about. */
const start = (s: string) => { const one = s.replace(/\s+/g, " ").trim(), cut = [...one].slice(0, 600).join(""); return cut === one ? one : `${cut}…`; };

/** A case waits on support: mail whose case it is, or every operator. A mail that cannot go never undoes what was saved. */
export async function tellSupport(who: CaseViewer, k: SupportCase, body: string): Promise<void> {
  try {
    const brand = await teamBrand(who.tenant), to = await operatorsToTell(await caseAssignee(k.id));
    const text = `${who.person ?? "An API key"} of ${who.tenant} (${BRAND_NAMES[brand]}) wrote on support case #${k.number}, ${k.severity} severity: ${k.subject}\n\n${start(body)}\n\nAnswer it in the operator console, under Support.\n`;
    const sent = await Promise.all(to.map((address) => platformSend(platformAccount(), address, `Support case #${k.number}: ${k.subject}`, text, { plainLinks: true }, "account")));
    const failed = sent.find((r) => !r.ok);
    if (failed && !failed.ok) throw new Error(failed.error);
  } catch (err) {
    opsError("support.operators_not_told", err, { tenant: who.tenant });
  }
}

/** Support answered: mail the person who opened the case, at their address now, while they are still a member. */
export async function tellCustomer(k: { id: string; tenant: string; userId: string | null; number: number; subject: string }, body: string): Promise<void> {
  try {
    const member = k.userId ? await findMember(k.tenant, { id: k.userId }) : null;
    if (!member) return;
    const brand = await teamBrand(k.tenant), name = BRAND_NAMES[brand], url = `${dashboardOf(brand)}/dashboard/help/cases/${k.id}${k.tenant === "default" ? "" : `?tenant=${encodeURIComponent(k.tenant)}`}`;
    const m = brand === "cloudagent" ? fa.caseAnsweredMail(k.number, k.subject, start(body), url, name) : {
      subject: `${name} support answered: ${k.subject}`,
      text: `${name} support answered your case #${k.number}, "${k.subject}":\n\n${start(body)}\n\nRead it all and answer in the dashboard:\n${url}\n`,
    };
    const sent = await platformSend(k.tenant, member.email, m.subject, m.text, { plainLinks: true }, "account", undefined, brand);
    if (!sent.ok) throw new Error(sent.error);
  } catch (err) {
    opsError("support.customer_not_told", err, { tenant: k.tenant });
  }
}
