// The sign-up waiting list's mail (FOL-534; owner, 8 Dec 2026). The list
// and the seats are the platform's (signup-seats.ts); this file mails what
// they decide: the note that an address is on the list, and the offer of a
// place, which is a sign-up link (signup-links.ts, door `link`) to that one
// address, good for as long as the platform holds its seat.

import { platformSend } from "@/server/email";
import { cloudagentOrigin, installOrigin } from "@/server/auth-flows";
import { signupLinkUrl } from "@/server/signup-links";
import { opsLog } from "@/lib/ops-log.ts";
import { BRAND_NAMES, type Brand } from "@/platform/team-brand";
import { INVITE_HOLD_MS, liveOffer, type WaitlistEntry } from "@/platform/signup-seats";

const DAYS = Math.round(INVITE_HOLD_MS / 86_400_000);

/** Where a brand's sign-up page is, outside a request; null: nowhere to send anyone. */
export function waitlistOrigin(brand: Brand): string | null {
  return brand === "cloudagent" ? (cloudagentOrigin() ?? installOrigin()) : installOrigin();
}

export const joinedMailText = (brand: Brand, place: number) =>
  `You're on the ${BRAND_NAMES[brand]} waiting list, number ${place} in line.\n\n` +
  `When a place opens we'll email you a link to sign up. There is nothing else to do.\n` +
  `If you did not ask for this, ignore this email.\n`;

export const inviteMailText = (brand: Brand, link: string) =>
  `A place on ${BRAND_NAMES[brand]} is yours.\n\n` +
  `Open this link to make your account:\n${link}\n\n` +
  `It works for ${DAYS} days; after that the place goes to the next person waiting.\n`;

/** Mail the note that the address is on the list. */
export async function mailJoined(brand: Brand, email: string, place: number): Promise<boolean> {
  const sent = await platformSend("", email, `You're on the ${BRAND_NAMES[brand]} waiting list`, joinedMailText(brand, place), undefined, "security", undefined, brand);
  if (!sent.ok) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "joined" });
  return sent.ok;
}

/** Mail each offered entry its sign-up link. Returns how many went. */
export async function mailInvites(brand: Brand, entries: WaitlistEntry[]): Promise<{ sent: number; failed: string[] }> {
  const origin = waitlistOrigin(brand);
  const failed: string[] = [];
  let sent = 0;
  for (const e of entries) {
    if (!origin) {
      failed.push(e.id);
      continue;
    }
    const link = signupLinkUrl(origin, { email: e.email, from: "waitlist" });
    const r = await platformSend("", e.email, `Your place on ${BRAND_NAMES[brand]}`, inviteMailText(brand, link), undefined, "security", undefined, brand);
    if (r.ok) sent++;
    else failed.push(e.id);
  }
  if (failed.length) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "invite", count: failed.length });
  return { sent, failed };
}

/**
 * A sign-up link the waiting list mailed (`from: "waitlist"`) opens an account
 * only while its offer is live, on the brand that offered it: removed, passed
 * on at a raise, past its hold, or used on the other brand's host, it is no
 * longer valid (Codex, FOL-534). Every other link is unchanged.
 */
export async function waitlistLinkLive(link: { email: string; from?: string | null }, brand: Brand): Promise<boolean> {
  if (link.from !== "waitlist") return true;
  return liveOffer(brand, link.email);
}
