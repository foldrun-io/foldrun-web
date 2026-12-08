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
import { INVITE_HOLD_MS, liveOffer, markJoined, type WaitlistEntry, type WaitlistLocale } from "@/platform/signup-seats";
import { findUser } from "@/server/users";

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
    text: `A place on ${BRAND_NAMES[brand]} is yours.\n\nOpen this link to make your account:\n${link}\n\nIt works until ${dayOf(until, "en")}; after that the place goes to the next person waiting.\n`,
  };
}

/** Mail the note that the address is on the list, in the language of the page it joined from. */
export async function mailJoined(brand: Brand, email: string, place: number, locale: Locale = "en"): Promise<boolean> {
  const m = joinedMail(brand, place, locale);
  const sent = await platformSend("", email, m.subject, m.text, undefined, "security", undefined, brand);
  if (!sent.ok) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "joined" });
  return sent.ok;
}

/** The link's `from` for one offer: it names the brand and the entry, so it redeems that offer alone. */
export const offerFrom = (brand: Brand, id: string) => `waitlist:${brand}:${id}`;

/**
 * Mail each offered entry its sign-up link, until the end of its hold. An
 * address that has a login by now is not mailed: its entry is marked joined
 * and the seat it held goes back (markJoined). Returns how many went.
 */
export async function mailInvites(brand: Brand, entries: WaitlistEntry[]): Promise<{ sent: number; failed: string[] }> {
  const origin = waitlistOrigin(brand);
  const failed: string[] = [];
  let sent = 0;
  for (const e of entries) {
    if (await findUser(e.email)) {
      await markJoined(brand, e.email);
      continue;
    }
    if (!origin) {
      failed.push(e.id);
      continue;
    }
    const until = new Date(new Date(e.invitedAt ?? Date.now()).getTime() + INVITE_HOLD_MS);
    const link = signupLinkUrl(origin, { email: e.email, from: offerFrom(brand, e.id) });
    const m = inviteMail(brand, link, until, e.locale);
    const r = await platformSend("", e.email, m.subject, m.text, undefined, "security", undefined, brand);
    if (r.ok) sent++;
    else failed.push(e.id);
  }
  if (failed.length) opsLog("warn", "signup.waitlist_mail_not_sent", { kind: "invite", count: failed.length });
  return { sent, failed };
}

/**
 * What a sign-up link is worth on this host: `ok` false for a waiting-list
 * link whose offer is not live, not this brand's, or that names no offer;
 * `offer`, the entry a live one redeems (checked again, and used up, in the
 * users write). Every other link is unchanged.
 */
export async function waitlistLinkCheck(link: { email: string; from?: string | null }, brand: Brand): Promise<{ ok: boolean; offer?: string }> {
  const from = link.from ?? "";
  if (from !== "waitlist" && !from.startsWith("waitlist:")) return { ok: true };
  const m = /^waitlist:(foldrun|cloudagent):(wl_[A-Za-z0-9_-]{1,40})$/.exec(from);
  if (!m || m[1] !== brand) return { ok: false };
  return (await liveOffer(brand, link.email, undefined, new Date(), m[2])) ? { ok: true, offer: m[2] } : { ok: false };
}
