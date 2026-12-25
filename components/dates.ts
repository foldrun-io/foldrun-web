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

/** "2026-12-25", or with its time "2026-12-25 14:30" — an instant in a log line, UTC. Jalali on a Persian page. */
export function utcStamp(iso: string, time = false): string {
  const fa = cal();
  const d = new Date(iso);
  if (!fa || Number.isNaN(d.getTime())) return iso.slice(0, time ? 16 : 10).replace("T", " ");
  return new Intl.DateTimeFormat(fa, { year: "numeric", month: "numeric", day: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}), timeZone: "UTC" }).format(d);
}

/** "12/25" — a day under a chart, from "2026-12-25". Jalali on a Persian page. */
export function dayTick(day: string): string {
  if (cal()) return new Intl.DateTimeFormat(cal(), { month: "numeric", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
  return day.slice(5).replace("-", "/");
}

/** The days a "2026-12" month covers, as a Persian page names it: the ledger's
 *  month is a Gregorian one, which is parts of two Jalali months, so naming
 *  one of them would call a December line by a month it is not in. */
function jalaliSpan(month: string, day: "numeric" | undefined): string {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const at = (d: Date, year: boolean) => {
    const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fa-IR-u-ca-persian", { ...o, timeZone: "UTC" }).format(d);
    // Written out part by part: Intl puts the year first when there is no day.
    return [day && part({ day }), part({ month: "long" }), year && part({ year: "numeric" }).replace(/[^۰-۹]/g, "")].filter(Boolean).join(" ");
  };
  const year = (d: Date) => new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric", timeZone: "UTC" }).format(d);
  return `${at(first, year(first) !== year(last))} تا ${at(last, true)}`;
}

/** "October 2026" — from "2026-10"; its days in the Jalali calendar on a Persian page. */
export function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (currentLocale() === "fa") return jalaliSpan(month, "numeric");
  return `${MONTHS[m - 1] ?? month} ${y}`;
}

/** "Oct 26" — a month in a narrow chip; "آذر تا دی ۱۴۰۵" on a Persian page. */
export function monthShort(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (currentLocale() === "fa") return jalaliSpan(month, undefined);
  return `${SHORT[m - 1] ?? month} ${String(y).slice(2)}`;
}
