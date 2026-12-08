// Dates written out for people, one way on every billing and admin page.
//
// UTC on purpose, like money.ts's fixed grouping: these render on the
// server, where the box's own zone is nobody's, and a billing date is the
// ledger's date. A time a person acts on goes through <LocalTime>, which
// knows the viewer's clock; these are for "resets 12 Oct" and "October 2026".
//
// On a Persian page the calendar is Jalali and the digits Persian (owner,
// 8 Dec 2026: "make sure calendar in persian is jalali everywhere"), the same
// `fa-IR-u-ca-persian` locale <LocalTime> uses; English is byte-for-byte
// unchanged. currentLocale() is read at render, never at module load.

import { currentLocale } from "@/i18n";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** The Intl locale for the reader: Jalali on a Persian page, else the host's. */
function cal(): string | undefined {
  return currentLocale() === "fa" ? "fa-IR-u-ca-persian" : undefined;
}

/** "12 Oct" — a day this year, from an ISO instant. Jalali on a Persian page. */
export function longDate(iso: string): string {
  const d = new Date(iso);
  const fa = cal();
  if (fa) return new Intl.DateTimeFormat(fa, { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
  return `${d.getUTCDate()} ${SHORT[d.getUTCMonth()]}`;
}

/** "October 2026" — from "2026-10". Jalali on a Persian page. */
export function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const fa = cal();
  if (fa) return new Intl.DateTimeFormat(fa, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  return `${MONTHS[m - 1] ?? month} ${y}`;
}

/** "Oct 26" — a month in a narrow chip. Jalali on a Persian page. */
export function monthShort(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const fa = cal();
  if (fa) return new Intl.DateTimeFormat(fa, { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  return `${SHORT[m - 1] ?? month} ${String(y).slice(2)}`;
}
