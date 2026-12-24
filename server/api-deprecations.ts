// Warnings before an API route is switched off.
//
// A deprecated route or legacy alias still answers, with Deprecation
// and Sunset headers — which a script reads no more than a person reads a
// log. So an account that called it in the last 30 days hears about it by
// mail, from the platform's usage counts (platform api-usage.ts), with which
// key or person made the calls and how many:
//
//   seen   the first time it is seen calling a deprecated route
//   90d    90 days before the sunset
//   30d    30 days before
//   7d     a week before
//
// One mail per step at most, and only the most urgent one due: an account
// first seen a week before the sunset gets the week's warning, not four.
// A step is marked only once its mail went out, so an outage retries next
// hour. Steps need a sunset date; without one there is only `seen`. After
// the sunset nothing is sent — the route answers no more.
//
// Called hourly from instrumentation.ts under the housekeeping lease (the
// marks make it once even if two replicas both ran). Required mail, the
// `account` category: a thing the account relies on is about to stop.

import { faNum, faWhen, oneLine } from "@/lib/mail-layout";
import { teamBrand, brandDocsLink, brandFacts, BRAND_NAMES, mailFaceOf, type Brand } from "@/platform/team-brand";
import { brandOrigin } from "@/server/brand";
import { brandedMail } from "@/server/email";
import { opsError } from "@/lib/ops-log.ts";
import { platformMail } from "@/lib/notify";
import { sendMail } from "@/lib/mail";
import { callersOf, markNoticesSent, noticesSent, pruneApiUsage, type AccountUsage } from "@/platform/api-usage";
import { usageDeprecations, type Deprecation } from "./api-version.ts";
import { ownerOf } from "./users.ts";
import { installOrigin } from "@/server/auth-flows";

export const STEPS = [
  { step: "seen", days: Infinity },
  { step: "90d", days: 90 },
  { step: "30d", days: 30 },
  { step: "7d", days: 7 },
] as const;

type Send = (tenant: string, to: string, subject: string, text: string, brand?: Brand) => Promise<boolean>;

const resend: Send = async (tenant, to, subject, text, brand = "foldrun") => {
  const mail = brandedMail(platformMail(tenant), brand);
  if (!mail) return false;
  return (await sendMail({ tenant, mail, face: mailFaceOf(brand), to, subject, text, category: "account" })).ok;
};

const DAY = 86_400_000;
const date = (iso: string) => new Date(iso).toUTCString().slice(0, 16);

/** The steps due for a deprecation today, in order; [] once it is past. */
export function stepsDue(d: Pick<Deprecation, "sunsetAt">, now: number): string[] {
  if (!d.sunsetAt) return ["seen"];
  const left = Math.ceil((Date.parse(d.sunsetAt) - now) / DAY);
  if (left <= 0) return [];
  return STEPS.filter((s) => left <= s.days).map((s) => s.step);
}

export function deprecationNotice(
  tenant: string,
  d: Pick<Deprecation, "route" | "deprecatedAt" | "sunsetAt" | "link">,
  use: AccountUsage["deprecated"][number],
  now: number,
  origin = installOrigin(),
  brand: Brand = "foldrun",
) {
  // The brand's own docs and CLI (CloudAgent: its docs setting, `koder`).
  const link = d.link ? brandDocsLink(d.link, brand) : null;
  const left = d.sunsetAt ? Math.ceil((Date.parse(d.sunsetAt) - now) / DAY) : null;
  const when = d.sunsetAt ? `stops answering on ${date(d.sunsetAt)}${left !== null ? ` — in ${left} day${left === 1 ? "" : "s"}` : ""}` : "will be switched off; the date is not set yet";
  // A key's label or an app's name, typed by someone: one line, so it is never a link of its own.
  const callers = use.callers
    .slice(0, 10)
    .map((c) => `  - ${oneLine(c.credential ?? "") || "an unknown caller"}: ${c.requests} request${c.requests === 1 ? "" : "s"}, last ${date(c.lastSeen)}`)
    .join("\n");
  if (brand === "cloudagent") {
    const off = d.sunsetAt ? `از ${faWhen(d.sunsetAt, false)} دیگر پاسخ نمی‌دهد` : "به‌زودی خاموش می‌شود و تاریخ آن هنوز معلوم نیست";
    const by = use.callers.slice(0, 10).map((c) => `  ${oneLine(c.credential ?? "") || "?"} · ${faNum(c.requests)} · ${faWhen(c.lastSeen, false)}`).join("\n");
    return {
      subject: `API در ${BRAND_NAMES[brand]}: مسیر ${d.route} کنار گذاشته می‌شود`,
      text:
        `سازمان «${tenant}» هنوز از ${d.route} استفاده می‌کند. این مسیر منسوخ شده است و ${off}.\n\n` +
        `در ۳۰ روز گذشته ${faNum(use.requests)} بار فراخوانی شده است. کلید، تعداد و آخرین فراخوانی:\n\n${by}\n\n` +
        (link ? `جایگزین آن: ${link}\n\n` : "") +
        (origin ? `دیدن مصرف API:\n${origin}/dashboard/settings?tab=api#api\n\n` : "") +
        `در ترمینال:\n\n  ${brandFacts(brand).cli} api version\n\n` +
        `وقتی دیگر چیزی از آن استفاده نکند، این هشدارها هم تمام می‌شود.\n`,
    };
  }
  return {
    subject: d.sunsetAt ? `${BRAND_NAMES[brand]} API: ${d.route} stops working ${date(d.sunsetAt)}` : `${BRAND_NAMES[brand]} API: ${d.route} is deprecated`,
    text:
      `The organization "${tenant}" still calls ${d.route}, which was deprecated on ${date(d.deprecatedAt)} and ${when}.\n\n` +
      `In the last 30 days it was called ${use.requests} time${use.requests === 1 ? "" : "s"}, by:\n${callers}\n\n` +
      (link ? `What replaces it: ${link}\n\n` : "") +
      (origin ? `See your use of the API: ${origin}/dashboard/settings?tab=api#api\n\n` : "") +
      `Every response from it carries Deprecation and Sunset headers. Your use of the API, and of this route, is in API keys → API on the dashboard, or in a terminal:\n` +
      `  ${brandFacts(brand).cli} api version\n\n` +
      `Once nothing calls it, there is nothing more to do; these warnings stop.\n`,
  };
}

/**
 * Mail the owner of every account that called a deprecated route in the last
 * 30 days and has not had the step now due. Returns how many were sent. Also
 * drops usage rows past their keeping, on the same hourly beat.
 */
export async function warnDeprecatedCallers(now = Date.now(), send: Send = resend, deprecations: Deprecation[] = usageDeprecations()): Promise<number> {
  let sent = 0;
  for (const d of deprecations) {
    const due = stepsDue(d, now);
    if (!due.length) continue;
    for (const [tenant, use] of await callersOf(d.route, 30, new Date(now))) {
      const have = await noticesSent(tenant, d.route);
      const owed = due.filter((s) => !have.has(s));
      if (!owed.length) continue;
      const owner = await ownerOf(tenant);
      if (!owner?.email) continue;
      const brand = await teamBrand(tenant);
      const { subject, text } = deprecationNotice(tenant, d, use, now, brandOrigin(brand), brand);
      if (await send(tenant, owner.email, subject, text, brand)) {
        // The most urgent step went out; the earlier ones it covers are spent too.
        await markNoticesSent(tenant, d.route, owed, new Date(now));
        sent++;
      }
    }
  }
  await pruneApiUsage(new Date(now)).catch((err) => opsError("api_usage.prune_failed", err));
  return sent;
}
