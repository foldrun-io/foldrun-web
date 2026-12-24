// A week's notice before an API key stops working.
//
// A key with an end date is a CI job that will fail on a known day. The
// owner hears about it seven days ahead, once per key, by the platform's
// mail — and can rotate it in a click before anything breaks.
//
// Called on a timer from instrumentation.ts, under the housekeeping lease so
// two replicas do not both mail; the per-key `expiryWarnedAt` mark is what
// makes it once even if they did.

import { faWhen, oneLine } from "@/lib/mail-layout";
import { teamBrand, brandFacts, BRAND_NAMES, mailFaceOf, type Brand } from "@/platform/team-brand";
import { brandOrigin } from "@/server/brand";
import { brandedMail } from "@/server/email";
import { platformMail } from "@/lib/notify";
import { sendMail } from "@/lib/mail";
import { expiringKeys, markExpiryWarned, type ApiKeyRecord } from "./auth.ts";
import { ownerOf } from "./users.ts";
import { installOrigin } from "@/server/auth-flows";

export const WARN_BEFORE_MS = 7 * 86_400_000;

type Send = (tenant: string, to: string, subject: string, text: string, brand?: Brand) => Promise<boolean>;

// Through core's sendMail as `security` mail: a key about to stop working is
// the account's safety, so it is always sent — a preference cannot turn it off.
const resend: Send = async (tenant, to, subject, text, brand = "foldrun") => {
  const mail = brandedMail(platformMail(tenant), brand);
  if (!mail) return false;
  return (await sendMail({ tenant, mail, face: mailFaceOf(brand), to, subject, text, category: "security" })).ok;
};

export function expiryNotice(k: Pick<ApiKeyRecord, "label" | "prefix" | "expiresAt" | "tenant"> & Partial<Pick<ApiKeyRecord, "a2a">>, origin = installOrigin(), brand: Brand = "foldrun") {
  const label = oneLine(k.label);   // typed by a person: never a line of its own
  const day = new Date(k.expiresAt!).toUTCString().slice(0, 16);
  // A service account's key (In/Out S2) is rotated on its project's Service accounts, not the team's list.
  const project = k.a2a?.serviceAccount ? k.a2a.workspace : null;
  const where = project
    ? origin ? `${origin}/dashboard/${encodeURIComponent(project)}/service-accounts${k.tenant !== "default" ? `?tenant=${encodeURIComponent(k.tenant)}` : ""}` : `the ${project} project's Service accounts, on the dashboard`
    : origin ? `${origin}/dashboard/settings?tab=api#api-keys` : "API keys, on the dashboard";
  if (brand === "cloudagent") {
    const until = faWhen(k.expiresAt!, false);
    return {
      subject: `کلید API با نام «${label}» در ${BRAND_NAMES[brand]} رو به انقضاست`,
      text:
        `کلید API با نام «${label}» در سازمان «${k.tenant}» تا ${until} کار می‌کند. این کلید با این نویسه‌ها شروع می‌شود:\n\n  ${k.prefix}…\n\n` +
        `پس از آن، هر چیزی که از این کلید استفاده می‌کند رد می‌شود. کلید را تعویض کنید تا کلید تازه‌ای با همان نقش و همان پروژه‌ها بگیرید؛ کلید قبلی می‌تواند تا یک روز دیگر کار کند تا آن را جایگزین کنید.\n\n` +
        (origin ? `باز کردن کلیدهای API:\n${where}\n\n` : "") +
        `در ترمینال:\n\n  ${brandFacts(brand).cli} keys rotate <id> --grace 24h\n\n` +
        `اگر دیگر از این کلید استفاده نمی‌کنید، کاری لازم نیست.\n`,
    };
  }
  return {
    subject: `Your ${BRAND_NAMES[brand]} API key "${label}" expires ${day}`,
    text:
      `The API key "${label}" (${k.prefix}…) on the organization "${k.tenant}" stops working on ${day}.\n\n` +
      `Anything that uses it — a CI job, a script, a laptop — will be refused from then on. ` +
      `Rotate it to get a new key with the same role and projects, and keep the old one working for an hour or a day while you swap it in${origin ? "" : `, in ${where}`}.\n\n` +
      (origin ? `Open API keys:\n${where}\n\n` : "") +
      `Or in a terminal:\n  ${brandFacts(brand).cli} keys rotate <id> --grace 24h\n\n` +
      `If nothing uses it any more, let it lapse — there is nothing to do.\n`,
  };
}

/**
 * Mail the owner of every live key that ends within a week and has not been
 * warned. A key is marked only when the mail went out, so a mail outage is
 * retried next time rather than silently skipped. Returns how many were sent.
 */
export async function warnExpiringKeys(now = Date.now(), send: Send = resend): Promise<number> {
  let sent = 0;
  for (const k of await expiringKeys(new Date(now + WARN_BEFORE_MS))) {
    if (!k.expiresAt || Date.parse(k.expiresAt) <= now) continue; // already over: nothing to warn about
    const owner = await ownerOf(k.tenant);
    if (!owner?.email) continue;
    // The team's home brand: its name in the mail, its address in the link.
    const brand = await teamBrand(k.tenant);
    const { subject, text } = expiryNotice(k, brandOrigin(brand), brand);
    if (await send(k.tenant, owner.email, subject, text, brand)) {
      await markExpiryWarned(k.id, new Date(now));
      sent++;
    }
  }
  return sent;
}
