// Mobile numbers as people type them, as one form (FOL-531).
//
// Every number is kept and compared in E.164 (`+989121234567`), so one
// number is one person whatever way it was typed. What a brand accepts is
// the brand's: CloudAgent texts through Melipayamak, which reaches Iranian
// mobiles, so only those (`09…`, `9…`, `+989…`, `00989…`, `989…`, Persian or
// Arabic digits allowed, as cloudhost's D49); foldrun texts through Twilio,
// so any number written with its country code (`+…` or `00…`), 8 to 15
// digits. No imports but a type: a client component may read it.

import type { Brand } from "@/platform/team-brand";

const PERSIAN = "۰۱۲۳۴۵۶۷۸۹";
const ARABIC = "٠١٢٣٤٥٦٧٨٩";

/** Persian and Arabic-Indic digits read as ASCII ones. */
export function asciiDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, (d) => String(Math.max(PERSIAN.indexOf(d), ARABIC.indexOf(d))));
}

/** What a person may type around the digits: spaces, dashes, dots, brackets. */
const SEPARATORS = /[\s‌‏‎\-.()]/g;

/** The number in E.164, or null when this brand does not take it. */
export function normalisePhone(raw: unknown, brand: Brand): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const s = asciiDigits(raw.trim()).replace(SEPARATORS, "");
  if (brand === "cloudagent") {
    // An Iranian mobile: 9 and nine more digits, after 0, +98, 0098 or 98.
    const m = /^(?:\+98|0098|98|0)?(9\d{9})$/.exec(s);
    return m ? `+98${m[1]}` : null;
  }
  const m = /^(?:\+|00)([1-9]\d{7,14})$/.exec(s);
  return m ? `+${m[1]}` : null;
}

/** Does what was typed in "Email or mobile number" read as a number? An
 *  address has an @; a number is digits with an optional leading +. */
export function looksLikePhone(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = asciiDigits(raw.trim()).replace(SEPARATORS, "");
  return !s.includes("@") && /^\+?\d{6,}$/.test(s);
}

/** A number as a log, an audit line or a notice shows it: the country and
 *  operator part and the last two digits (`+98912***67`), never the whole. */
export function maskPhone(e164: string): string {
  if (!/^\+\d{8,15}$/.test(e164)) return "***";
  return `${e164.slice(0, 6)}***${e164.slice(-2)}`;
}
