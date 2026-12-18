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
import { INVITE_HOLD_MS, liveOffer, markJoined, type OfferRef, type WaitlistEntry, type WaitlistLocale } from "@/platform/signup-seats";
import { registeredEmails } from "@/server/users";

/** Where a brand's sign-up page is, outside a request; null: nowhere to send anyone. CloudAgent's offers go to
 *  CloudAgent's own address only: the install's would open a link its host refuses (Codex r2). */
export function waitlistOrigin(brand: Brand): string | null {
  return brand === "cloudagent" ? cloudagentOrigin() : installOrigin();
}

type Locale = WaitlistLocale;
const faDigits = (x: string | number) => String(x).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
/** A day as the reader writes it: Persian (Jalali, Persian digits) or English, in UTC. */
function dayOf(at: Date, locale: Locale): string {
  return locale === "fa"
    ? new Intl.DateTimeFormat("fa-IR-u-ca-persian", { dateStyle: "long", timeZone: "UTC" }).format(at)
    : new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(at);
}

export function joinedMail(brand: Brand, place: number, locale: Locale = "en"): { subject: string; text: string } {
  if (locale === "fa") {
    const name = BRAND_NAMES[brand];
    return {
      subject: `در فهرست انتظار ${name} هستید`,
      text: `نشانی شما در فهرست انتظار ${name} ثبت شد؛ نفر ${faDigits(place)} در صف هستید.\n\nوقتی جایی باز شود، پیوند ثبت‌نام را برایتان می‌فرستیم. کار دیگری لازم نیست.\nاگر این درخواست از شما نبوده، این ایمیل را نادیده بگیرید.\n`,
    };
  }
  return {
    subject: `You're on the ${BRAND_NAMES[brand]} waiting list`,
    text: `You're on the ${BRAND_NAMES[brand]} waiting list, number ${place} in line.\n\nWhen a place opens we'll email you a link to sign up. There is nothing else to do.\nIf you did not ask for this, ignore this email.\n`,
  };
}

export function inviteMail(brand: Brand, link: string, until: Date, locale: Locale = "en"): { subject: string; text: string } {
  if (locale === "fa") {
    const name = BRAND_NAMES[brand];
    return {
      subject: `جای شما در ${name} آماده است`,
      text: `یک جا در ${name} برای شما نگه داشته‌ایم.\n\nبرای ساختن حساب، این پیوند را باز کنید:\n${link}\n\nاین پیوند تا ${dayOf(until, "fa")} کار می‌کند؛ پس از آن، جا به نفر بعدی فهرست انتظار می‌رسد.\n`,
    };
  }
  return {
    subject: `Your place on ${BRAND_NAMES[brand]}`,
    text: `A place on ${BRAND_NAMES[brand]} is yours.\n\nOpen this link to make your organization:\n${link}\n\nIt works until ${dayOf(until, "en")}; after that the place goes to the next person waiting.\n`,
  };
}

/** Mail the note that the address is on the list, in the language of the page it joined from. */
export async function mailJoined(brand: Brand, email: string, place: number, locale: Locale = "en"): Promise<boolean> {
  const m = joinedMail(brand, place, locale);
  const sent = await platformSend("", email, m.subject, m.text, undefined, "security", undefined, brand);
  if (!sent.ok) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "joined" });
  return sent.ok;
}

/** The link's `from` for one offer: it names the brand, the entry and when it was offered, so it redeems that
 *  offer alone, never a later offer to the same entry (Codex r3). */
export const offerFrom = (brand: Brand, id: string, at: number) => `waitlist:${brand}:${id}:${at.toString(36)}`;

/**
 * Mail each offered entry its sign-up link, good until the end of its hold.
 * An address that has a login by now is not mailed: its entry is marked
 * joined (`skipped`), and the seat it held goes back when there is a limit
 * to give it back to (`returned`). Mail stops at `budgetMs` (the console's
 * request must answer): the rest are `failed`, still offered, and can be
 * sent again from the console.
 */
export async function mailInvites(brand: Brand, entries: WaitlistEntry[], opts: { budgetMs?: number; stopAt?: number } = {}): Promise<{ sent: number; failed: string[]; returned: number; skipped: number }> {
  const origin = waitlistOrigin(brand);
  const failed: string[] = [];
  let sent = 0;
  let returned = 0;
  let skipped = 0;
  // `stopAt` (a moment) lets the caller count from when its own request began.
  const stopAt = opts.stopAt ?? Date.now() + (opts.budgetMs ?? 60_000);
  // One read of who has a login, not one per entry (Codex r3).
  const registered = await registeredEmails(entries.map((e) => e.email));
  for (const e of entries) {
    if (Date.now() > stopAt) {
      failed.push(e.id);
      continue;
    }
    if (registered.has(e.email)) {
      // Not an offer any more; a seat counted only when one really came back (Codex r4, console review).
      // Counted once the entry is really marked; a failed mark stays offered and comes back to be tried again.
      try {
        if (await markJoined(brand, e.email)) returned++;
        skipped++;
      } catch {
        failed.push(e.id);
      }
      continue;
    }
    if (!origin || !e.invitedAt) {
      failed.push(e.id);
      continue;
    }
    const at = Date.parse(e.invitedAt);
    const until = new Date(at + INVITE_HOLD_MS);
    // Its hold ran out while the batch was sending: a link now would open nothing, so none is sent (Codex r4).
    if (until.getTime() - Date.now() < 60_000) {
      failed.push(e.id);
      continue;
    }
    // One address's error is that address's alone: those before it stay sent (Codex, console review).
    try {
      const link = signupLinkUrl(origin, { email: e.email, from: offerFrom(brand, e.id, at) }, { ttlMs: until.getTime() - Date.now() });
      const m = inviteMail(brand, link, until, e.locale);
      const r = await platformSend("", e.email, m.subject, m.text, undefined, "security", undefined, brand);
      if (r.ok) sent++;
      else failed.push(e.id);
    } catch {
      failed.push(e.id);
    }
  }
  if (failed.length) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "invite", count: failed.length });
  return { sent, failed, returned, skipped };
}

/**
 * What a sign-up link is worth on this host: `ok` false for a waiting-list
 * link whose offer is not live, not this brand's, or that names no offer;
 * `offer`, the entry a live one redeems (checked again, and used up, in the
 * users write). Every other link is unchanged.
 */
export async function waitlistLinkCheck(link: { email: string; from?: string | null }, brand: Brand): Promise<{ ok: boolean; offer?: OfferRef }> {
  const from = link.from ?? "";
  if (from !== "waitlist" && !from.startsWith("waitlist:")) return { ok: true };
  const m = /^waitlist:(foldrun|cloudagent):(wl_[A-Za-z0-9_-]{1,40}):([0-9a-z]{1,12})$/.exec(from);
  if (!m || m[1] !== brand) return { ok: false };
  const offer = { id: m[2], at: parseInt(m[3], 36) };
  return (await liveOffer(brand, link.email, undefined, new Date(), offer)) ? { ok: true, offer } : { ok: false };
}
