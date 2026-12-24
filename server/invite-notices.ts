// What an account hears about its invites (FOL-464): the one who made an
// invite is mailed when it is accepted, declined, or runs out unused, once
// each; all three are in the audit log. Never the reason a link was dead,
// and nothing to someone who has since left the account.

import type { InviteRow } from "@/platform/invites.ts";
import { dashboardOf, mailLang, platformSend } from "./email";
import { inviteResultMail } from "./mail-shared";
import { teamBrand } from "@/platform/team-brand";
import { audit } from "./audit";
import { claimExpiredInvites, releaseExpiredInvite, findMember } from "./users";

export type InviteOutcome = "accepted" | "declined" | "expired";

/** Tell the invite's maker how it ended: "sent", "nobody" when they have
 *  left the account (there is no one to tell), or "failed" when the mail
 *  could not go. Never throws: the outcome itself already happened, and a
 *  mail that cannot be sent must not undo it. */
export async function tellInviter(row: Pick<InviteRow, "tenant" | "email" | "createdBy" | "createdByEmail">, outcome: InviteOutcome): Promise<"sent" | "nobody" | "failed"> {
  try {
    const maker = await findMember(row.tenant, { id: row.createdBy });
    if (!maker) return "nobody";
    const brand = await teamBrand(row.tenant);
    const origin = dashboardOf(brand);
    const m = inviteResultMail(outcome, row.email ?? null, row.tenant, origin && `${origin}/dashboard/settings?tab=members`, mailLang(brand));
    const sent = await platformSend(row.tenant, maker.email, m.subject, m.text, m.layout, "invites", undefined, brand);
    return sent.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** How long after it ran out a notice whose mail failed is tried again. */
const RETRY_MS = 6 * 3_600_000;

/** The hourly beat (instrumentation.ts): invites that ran out unused are
 *  written to the audit log and their makers told. Taken ONE at a time, so
 *  a worker that dies loses at most the one in its hands. Each is audited
 *  whether or not the mail went (`told`); one whose mail failed is handed
 *  back and tried again by later beats for six hours, then left. */
export async function noticeExpiredInvites(max = 50): Promise<number> {
  let told = 0;
  const failed = new Set<string>();
  for (let i = 0; i < max; i++) {
    const [row] = await claimExpiredInvites(1, [...failed]);
    if (!row) break;
    const outcome = await tellInviter(row, "expired");
    await audit("member.invite_expired", { actor: "system", tenant: row.tenant, subject: row.email, detail: { inviteId: row.id, role: row.role, invitedBy: row.createdByEmail, told: outcome } });
    if (outcome === "failed" && Date.now() - Date.parse(row.expiresAt) < RETRY_MS) {
      failed.add(row.id);
      await releaseExpiredInvite(row.id).catch(() => {});
      continue;
    }
    if (outcome !== "failed") told++;
  }
  return told;
}
