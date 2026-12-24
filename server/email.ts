// Mail the platform sends on a person's behalf: invites, resets, sign-in
// codes, address confirmation, login changes and security notices.
//
// All of it goes through the INSTALL's own sender (FOL-317, 25 Nov 2026),
// never an account's: every one of these mails carries a secret that signs
// someone in, or tells a person their login changed. Sent through an
// account's own Resend key, that account's mail provider (and whoever holds
// its dashboard) could read a member's reset link and take over the login.
// Only an install with no sender of its own (a self-hosted box that set no
// FOLDRUN_RESEND_API_KEY) falls back to the account's sender, where the
// account's owner is also the one who runs the install. An account's own
// sender is still used for what is the account's mail: run notifications.

import { opsError } from "@/lib/ops-log.ts";
import { RESET_LIFETIME_TEXT, VERIFY_LIFETIME_TEXT, SIGNUP_LINK_LIFETIME_TEXT } from "./lifetimes.ts";
import { creditsRate } from "@/lib/run-budget";
import { formatMoney, usdToCredits } from "@/lib/credits";
import { accountMail } from "@/lib/notify";
import { platform } from "@/lib/platform";

import { sendMail, type MailCategory } from "@/lib/mail";
import { oneLine } from "@/lib/mail-layout";
import * as fa from "./mail-fa.ts";
import { factorMail, inviteMail, welcomeMail, type FactorChange, type SharedMail } from "./mail-shared.ts";
import { installOrigin } from "./auth-flows.ts";
import { teamBrand, installMailFor, mailFaceOf, BRAND_NAMES, type Brand } from "@/platform/team-brand";
export { brandedMail, senderFor } from "@/platform/team-brand";

// Every mail here speaks for a brand (CloudAgent plan, owner LOCK 4 Dec
// 2026): foldrun, or CloudAgent for a team that signed up on CloudAgent's
// site. A sender that names no brand is given the team's home brand
// (platform team-brand.ts), so a CloudAgent team never gets a foldrun mail;
// a route that knows the page's brand passes it (server/brand.ts mailBrand).
const brandOf = async (tenant: string, brand: Brand | undefined): Promise<Brand> => brand ?? (await teamBrand(tenant));

/** The brand's language, and its dashboard's address ("" when the install has none). */
export const mailLang = (b: Brand) => (b === "cloudagent" ? "fa" as const : "en" as const);
export const dashboardOf = (b: Brand): string => (mailFaceOf(b)?.origin ?? installOrigin() ?? "").replace(/\/+$/, "");
const page = (b: Brand, path: string) => { const o = dashboardOf(b); return o ? `${o}${path}` : ""; };

/** The sender for sign-in, recovery and security mail: the install's key and
 *  address; the account's own only where the install has none. */
export function authMail(tenant: string, brand: Brand = "foldrun"): { key: string; from: string } | null {
  // The install's key and the brand's sender; CloudAgent's own mail account
  // when its key and sender are both set (platform team-brand.ts).
  const own = installMailFor(brand);
  if (own) return own;
  // The hosted platform never hands a member's sign-in mail to an account's
  // provider, even while its own sender is missing (Codex, FOL-317): it fails
  // closed. Only a self-hosted install with no sender uses the account's.
  if (platform.edition() === "hosted") return null;
  return accountMail(tenant);
}

const sharedParts = (m: SharedMail) => ({ subject: m.subject, text: m.text, ...m.layout });

export async function sendInviteEmail(
  tenant: string,
  to: string,
  url: string,
  detail: { from: string; role: string; scope: string; expires: Date },
  brand?: Brand,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const b = await brandOf(tenant, brand);
  const name = BRAND_NAMES[b];
  const mail = authMail(tenant, b);
  if (!mail) return { ok: false, error: "the platform has no mail credential (FOLDRUN_RESEND_API_KEY) — copy the link instead" };
  const res = await sendMail({
    tenant,
    mail,
    // The brand is known here: no second read of it that could drop the mail.
    face: mailFaceOf(b),
    to,
    category: "invites",
    ...sharedParts(inviteMail({ ...detail, organization: tenant, url }, name, mailLang(b))),
  });
  if (!res.ok) return { ok: false, error: res.status ? `the mail service refused it (HTTP ${res.status})` : res.error ?? "not sent" };
  return { ok: true };
}

/** Everything here goes through core's sendMail with its category — all of
 *  them required ones (security, account), so none can be turned off and
 *  none carries an unsubscribe. */
export async function platformSend(
  tenant: string,
  to: string,
  subject: string,
  text: string,
  /** The heading, blocks and footer reason of a shared template (mail-shared.ts);
   *  otherwise core's sendMail lays the mail out from its text. */
  layout?: SharedMail["layout"] | { plainLinks: true },
  category: MailCategory = "security",
  /** The login the mail is about, when it is not the one it is sent to (a
   *  move to a new address is confirmed at the new one). */
  about?: string,
  /** The brand the mail speaks for; unset: the team's home brand. */
  brand?: Brand,
  idempotency?: { key: string; createdAt: number },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const b = await brandOf(tenant, brand);
  const mail = authMail(tenant, b);
  if (!mail) return { ok: false, error: "the platform has no mail credential (FOLDRUN_RESEND_API_KEY)" };
  // A login in several accounts (FOL-464) gets its sign-in and recovery mail
  // from the install's own sender or not at all: one account's provider,
  // which that account's admins can read, must never carry the way into the
  // others. Joining asks for the sender (users.ts joinAccount); this holds it
  // when the sender is taken away afterwards.
  if (!process.env.FOLDRUN_RESEND_API_KEY?.trim()) {
    const { findUser, accountsOf } = await import("./users.ts");
    const person = about ? { id: about } : await findUser(to);
    if (person && (await accountsOf(person.id)).length > 1) return { ok: false, error: "the platform has no mail credential (FOLDRUN_RESEND_API_KEY)" };
  }
  // The brand is known here: no second read of it that could drop a reset.
  const res = await sendMail({ tenant, mail, face: mailFaceOf(b), to, subject, text, ...layout, category, idempotency });
  if (!res.ok) return { ok: false, error: res.status ? `the mail service refused it (HTTP ${res.status})` : res.error ?? "not sent" };
  return { ok: true };
}

/** The offer and the receipt use the dashboard's rate. Show dollars if
 *  there is no rate or a small gift would round down to zero credits. */
export function welcomeAmount(usd: number, brand: Brand): string {
  const rate = creditsRate();
  const credits = rate && usdToCredits(usd, rate);
  if (brand === "cloudagent") return fa.welcomeAmount(usd, credits);
  return formatMoney(usd, credits ? rate : null);
}

export async function sendWelcomeEmail(tenant: string, to: string, usd: number) {
  const brand = await teamBrand(tenant);
  const name = BRAND_NAMES[brand];
  const amount = welcomeAmount(usd, brand);
  const m = welcomeMail({ organization: tenant, amount, url: page(brand, "/dashboard") }, name, mailLang(brand));
  return platformSend(tenant, to, m.subject, m.text, m.layout, "account", undefined, brand);
}

/** The reset link. Says who asked and from where, because the person
 *  reading it may not have — and then the one thing to do is nothing. */
export async function sendResetEmail(tenant: string, to: string, url: string, ip: string | null, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  if (b === "cloudagent") {
    const m = fa.resetMail(to, url, ip, BRAND_NAMES[b]);
    return platformSend(tenant, to, m.subject, m.text, undefined, "security", undefined, b);
  }
  return platformSend(tenant, to, `Reset your ${BRAND_NAMES[b]} password`,
    `Someone — hopefully you — asked to reset the password for ${to}${ip ? ` (from ${ip})` : ""}.\n\n` +
    `Set a new password:\n${url}\n\n` +
    `The link works once and for ${RESET_LIFETIME_TEXT}.\n` +
    `If you did not ask, ignore this: your password has not changed and nobody can change it without this link.\n`,
    undefined, "security", undefined, b);
}

/** Someone asked for a sign-in code for an account whose address is not
 *  verified yet (FOL-315). A code cannot be used until it is, so this mails
 *  the reset link instead: setting a password there verifies the address. */
export async function sendUnverifiedCodeEmail(tenant: string, to: string, url: string, ip: string | null, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  if (b === "cloudagent") {
    const m = fa.unverifiedCodeMail(to, url, ip, BRAND_NAMES[b]);
    return platformSend(tenant, to, m.subject, m.text, undefined, "security", undefined, b);
  }
  return platformSend(tenant, to, `Set your ${BRAND_NAMES[b]} password to sign in`,
    `Someone — hopefully you — asked for a sign-in code for ${to}${ip ? ` (from ${ip})` : ""}.\n\n` +
    `This address is not confirmed yet, so a code cannot sign you in. Set a password here instead; it also confirms ` +
    `your address, and after that you can sign in with a password or an emailed code.\n\n` +
    `Set a password:\n${url}\n\n` +
    `The link works once and for ${RESET_LIFETIME_TEXT}.\n` +
    `If you did not ask, ignore this: nothing has changed and nobody can use this link without this email.\n`,
    undefined, "security", undefined, b);
}

/**
 * `trialCredits` is passed only when this person's confirmation actually
 * grants them — the owner of a new account, on the hosted platform. A
 * joiner's team already has a wallet and gets nothing, so promising them
 * credits would be a lie told at the least forgivable moment: the first
 * email we ever send them.
 */
export async function sendVerifyEmail(tenant: string, to: string, url: string, opts?: { trialCredits?: number; brand?: Brand }) {
  const b = await brandOf(tenant, opts?.brand);
  const trial = opts?.trialCredits;
  if (b === "cloudagent") {
    const m = fa.verifyMail(to, url, BRAND_NAMES[b], trial);
    return platformSend(tenant, to, m.subject, m.text, undefined, "security", undefined, b);
  }
  // What clicking DOES, rather than what it enables later. The old copy said
  // it "lets you reset your password later and receive notifications" —
  // true, dull, and not the reason: confirming is what turns the account on.
  const why = trial
    ? `Confirm your email to activate your profile. Your organization receives ${trial} free credits. No card needed.`
    : `Confirm your email to activate your profile, receive run notifications, and reset your password if you need to.`;
  // Someone may have signed up with an address that is not theirs: confirming
  // would hand them a working login, so the inbox's owner is told what to do
  // instead (FOL-317) — a reset ends their sessions and what they made.
  const notYou = "If you did not sign up, do not confirm: use \"Forgot password\" on the sign-in page with this address instead, which takes the login back and ends anything made with it.";
  return platformSend(
    tenant,
    to,
    `Confirm your email for ${BRAND_NAMES[b]}`,
    `Confirm that ${to} is yours.\n\nConfirm this address:\n${url}\n\n${why} The link is good for ${VERIFY_LIFETIME_TEXT}.\n\n${notYou}\n`,
    undefined,
    "security",
    undefined,
    b,
  );
}

/**
 * The sign-up link (server/signup-links.ts), to the address it opens an
 * account for. Sent with no account yet, so under the platform's own sender
 * (`tenant` is the platform's). Says what clicking does and that ignoring it
 * does nothing — the person may not have asked (someone typed their address).
 */
export async function sendSignupLinkEmail(tenant: string, to: string, url: string, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  const name = BRAND_NAMES[b];
  if (b === "cloudagent") {
    const m = fa.signupLinkMail(to, url, name);
    return platformSend(tenant, to, m.subject, m.text, undefined, "account", undefined, b);
  }
  return platformSend(
    tenant,
    to,
    `Finish signing up for ${name}`,
    `Someone started signing up for ${name} with ${to}. Choose a name for your organization and a password for your profile.\n\nFinish signing up:\n${url}\n\nThe link is good for ${SIGNUP_LINK_LIFETIME_TEXT}.\nIf it was not you, ignore this email: your profile and organization are created when you finish signing up.\n`,
    undefined,
    "account",
    undefined,
    b,
  );
}

/** To the OLD address, after a change: the one person who must hear that a
 *  login moved is the one who no longer gets mail at where it moved to. No
 *  link — there is nothing for them to click; if it was not them, they
 *  reply and a human reverses it. */
export async function sendEmailChangedNotice(tenant: string, oldAddress: string, newAddress: string, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  const name = BRAND_NAMES[b];
  if (b === "cloudagent") {
    const m = fa.emailChangedMail(oldAddress, newAddress, name);
    return platformSend(tenant, oldAddress, m.subject, m.text, undefined, "security", undefined, b);
  }
  return platformSend(tenant, oldAddress, `Your ${name} login address was changed`,
    `The sign-in email for your ${name} profile changed from ${oldAddress} to ${newAddress}.\n\n` +
    `If that was you, there is nothing to do.\n\n` +
    `If it was not you, reply to this email straight away and we will reverse it.\n`,
    undefined, "security", undefined, b);
}

/**
 * To the NEW address, when someone asks to move their login there and the
 * address is free: the link that makes the move (emailChangeLink). Nothing
 * has moved yet, and nothing does unless this inbox clicks.
 */
export async function sendEmailChangeConfirm(tenant: string, to: string, from: string, url: string, about?: string, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  const name = BRAND_NAMES[b];
  if (b === "cloudagent") {
    const m = fa.emailChangeConfirmMail(to, from, url, name);
    return platformSend(tenant, to, m.subject, m.text, undefined, "security", about, b);
  }
  const lead = `Someone signed in as ${from} asked to move their ${name} login to ${to}.`;
  const after = `Nothing changes until you click. The link works once and for ${VERIFY_LIFETIME_TEXT}. If you did not ask for this, ignore it.`;
  return platformSend(
    tenant,
    to,
    `Confirm your new ${name} login address`,
    `${lead}\n\nMove my login here:\n${url}\n\n${after}\n`,
    undefined,
    "security",
    about,
    b,
  );
}

/**
 * To the NEW address, when it already has a login on this install: the
 * same one mail the free case gets, so the person who asked learns the
 * answer only by reading this inbox — the request itself answers the same
 * either way (30 Oct 2026: the old 409 told any signed-in person which
 * addresses had an account anywhere on the install).
 */
export async function sendEmailTakenNotice(tenant: string, to: string, from: string, brand?: Brand) {
  const b = await brandOf(tenant, brand);
  const name = BRAND_NAMES[b];
  if (b === "cloudagent") {
    const m = fa.emailTakenMail(to, from, name);
    return platformSend(tenant, to, m.subject, m.text, undefined, "security", undefined, b);
  }
  return platformSend(tenant, to, `Your ${name} login address was not changed`,
    `Someone signed in as ${from} asked to move their ${name} login to ${to}, but ${to} already has a ${name} login, so nothing was changed.\n\n` +
    `If that was you, sign in with ${to} instead, or pick another address. If it was not you, ignore this.\n`,
    undefined, "security", undefined, b);
}

/** To the platform's operator: an owner asked to close their account. The account
 *  is already suspended by the time this is sent; what is left is human —
 *  the last invoice, any refund, and when the data goes. */
export function sendCloseRequestNotice(platformTenant: string, to: string, account: string, by: string, reason: string) {
  return platformSend(platformTenant, to, `Close request: "${account}"`,
    `${by}, the owner of "${account}", asked for the organization to be closed.\n\n` +
    `Reason given: ${reason || "(none)"}\n\n` +
    `The organization is suspended now: no new runs, and people can still sign in to read and export their data. ` +
    `Nothing has been deleted. Settle the last invoice and any refund, then decide when the data goes.\n`, { plainLinks: true }, "account");
}

/** To the platform's operator: a customer asked for a restore from a backup — the
 *  runs, state, storage or database records they cannot restore themselves.
 *  Everything needed to find the archive and scope the restore is in the
 *  mail; the request is also a row (restore_requests) and an audit entry. */
export function sendRestoreRequestNotice(
  platformTenant: string,
  to: string,
  r: { id: string; tenant: string; workspace: string | null; what: string; target: string; backupId: string | null; note: string | null; by: string; at: string },
) {
  return platformSend(platformTenant, to, `Restore request: "${r.tenant}"${r.workspace ? ` / ${r.workspace}` : ""} (${r.what})`,
    `${r.by} asked for a restore from backup.\n\n` +
    `Organization:   ${r.tenant}\n` +
    `Project: ${r.workspace ?? "(all of them)"}\n` +
    `What:      ${r.what}\n` +
    `To:        ${r.target}\n` +
    `Archive:   ${r.backupId ?? "(not chosen — the nearest before that time)"}\n` +
    `Asked at:  ${r.at}\n` +
    `Request:   ${r.id}\n\n` +
    `Note: ${r.note || "(none)"}\n\n` +
    `Nothing has been restored. The runbook is foldrun-infra dev/README.md, "Restore"; restore into a scratch volume and copy back only this organization's paths.\n`, { plainLinks: true }, "account", undefined, undefined, { key: "restore-" + r.id, createdAt: Date.parse(r.at) });
}

/**
 * "Your sign-in changed" — after a password change or reset, the second
 * factor turned on or off, or a new API key. The person learns of it even
 * when it was not them, which is the point (ASVS 2.2.3). Never awaited by a
 * route: a mail outage must not fail the change it reports.
 */
export type Said = string | ((brand: string) => string);
export function sendSecurityNotice(tenant: string, to: string, said: Said | { en: Said; fa: Said }, ip: string | null, brand?: Brand): void {
  void brandOf(tenant, brand)
    .then((b) => {
      const one = typeof said === "object" ? (b === "cloudagent" ? said.fa : said.en) : said;
      return { b, what: oneLine(typeof one === "function" ? one(BRAND_NAMES[b]) : one) };
    })
    .then(({ b, what }) => {
      if (b === "cloudagent") {
        const m = fa.securityNoticeMail(what, to, ip, BRAND_NAMES[b]);
        return platformSend(tenant, to, m.subject, m.text, undefined, "security", undefined, b);
      }
      return platformSend(tenant, to, `${BRAND_NAMES[b]}: ${what}`,
        `${what[0].toUpperCase()}${what.slice(1)} on the ${BRAND_NAMES[b]} profile for ${to}${ip ? ` (from ${ip})` : ""}, at ${new Date().toUTCString()}.\n\n` +
        `If this was you, there is nothing to do.\n` +
        `If it was not, reset your password now from the sign-in page ("Forgot password"), then check Profile → Sessions and API keys.\n`,
        undefined, "security", undefined, b);
    })
    .catch((err) => opsError("email.security_notice_failed", err));
}

/** An authenticator app or a passkey was added or removed: the family's
 *  shared notice. Never awaited by a route, as sendSecurityNotice. */
export function sendFactorNotice(tenant: string, to: string, change: FactorChange, brand?: Brand): void {
  void brandOf(tenant, brand)
    .then((b) => {
      const m = factorMail(change, page(b, "/dashboard/profile"), BRAND_NAMES[b], mailLang(b));
      return platformSend(tenant, to, m.subject, m.text, m.layout, "security", undefined, b);
    })
    .catch((err) => opsError("email.security_notice_failed", err));
}
