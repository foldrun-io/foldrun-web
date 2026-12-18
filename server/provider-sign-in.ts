// Who a GitHub or GitLab sign-in is here, and what it may do (FOL-539;
// cloudhost's D91, D99, D107). The provider side is server/sign-in-providers.ts.
//
//  1. A provider id already linked to a login signs that login in.
//  2. An address that already has a login, not linked yet, never signs in on
//     the provider's word alone (D99): the person signs in once with the code
//     emailed to that address, in the same browser, and the link is written
//     then (a sealed cookie carries it to the code's routes). Whoever adds a
//     victim's address at a provider gets nothing.
//  3. A new address signs up (the browser only), through the same doors as
//     any sign-up: a closed install or CloudAgent's paused sign-up refuses it.
//     The provider verified the address, so no confirmation mail, and no
//     mobile check (D107). The team's brand is the host's.
//
// A person with an authenticator still gets the authenticator step after any
// of these, as after an emailed code.

import { NextRequest, NextResponse } from "next/server";
import { audit } from "./audit.ts";
import { rateLimit } from "@/platform/cache";
import { opsError } from "@/lib/ops-log.ts";
import { findUser, findUserById, freeAccountNameFor, hasUsers, createUserWithoutPassword, setEmailVerified, setupTokenRequired, type UserRecord } from "./users.ts";
import { signupModesSeated } from "./signup.ts";
import { SignupError } from "@/platform/signup.ts";
import { grantTrialIfEarned } from "./trial.ts";
import { NAME_TAKEN } from "./account-names.ts";
import { findSignInIdentity, linkSignInIdentity, unlinkSignInIdentity } from "@/platform/sign-in-identities";
import { identityProvider, seal, unseal, type Provider, type ProviderConfig, type ProviderPerson } from "./sign-in-providers.ts";
import type { Brand } from "@/platform/team-brand";

/** As app/v1/auth/signup: 20 sign-ups a quarter hour from one caller, counted together. */
const SIGNUP_PER_IP = { limit: 20, windowSec: 15 * 60 };

export type Resolution =
  | { kind: "user"; user: UserRecord; created: boolean }
  /** The address has a login that this provider id is not linked to yet. */
  | { kind: "link"; user: UserRecord }
  /** Nobody has the address, and this door does not sign up (the CLI). */
  | { kind: "no-account" }
  /** Nobody has the address and sign-up is closed here. */
  | { kind: "closed" }
  /** Too many sign-ups from this caller just now (the sign-up form's own limit). */
  | { kind: "busy" };

/** The account name a provider sign-up starts with: from the login name, else the address. */
async function accountNameFor(who: ProviderPerson): Promise<string | null> {
  return freeAccountNameFor(who.login ?? who.email.split("@")[0], who.email);
}

export async function resolvePerson(c: ProviderConfig, who: ProviderPerson, o: { signUp: boolean; brand: Brand; ip?: string | null }): Promise<Resolution> {
  const idp = identityProvider(c);
  const linked = await findSignInIdentity(idp, who.subject);
  if (linked) {
    const user = await findUserById(linked.userId);
    if (user) {
      // The login name moves at the provider; the id does not.
      if (linked.login !== who.login) await linkSignInIdentity(idp, who.subject, user.id, who.login).catch(() => {});
      // The provider vouches for this address now: a login that still waits
      // to confirm the same address has it confirmed.
      // A form sign-up whose seat the places outran stays unconfirmed (setEmailVerified refuses it).
      if (!user.emailVerifiedAt && user.email === who.email) await setEmailVerified(user.id, user.email).catch((err) => { if ((err as { code?: string }).code !== "signups_closed") throw err; });
      return { kind: "user", user: (await findUserById(user.id)) ?? user, created: false };
    }
    // Its person is gone: forget the link, and read the address afresh.
    await unlinkSignInIdentity(idp, who.subject);
  }
  const existing = await findUser(who.email);
  if (existing) return { kind: "link", user: existing };
  if (!o.signUp) return { kind: "no-account" };
  // Asked before anything is made, with nothing about the address: the same
  // closed answer for every address (the lock asks again inside createUser).
  const modes = await signupModesSeated(await hasUsers(), o.brand);
  // The install's first account is its installer's (the setup link), never a provider's.
  if (!modes.free || (await setupTokenRequired())) return { kind: "closed" };
  // The sign-up form's own per-caller limit, shared: a provider is another door to the same thing.
  if (o.ip && !(await rateLimit(`signup:ip:${o.ip}`, SIGNUP_PER_IP.limit, SIGNUP_PER_IP.windowSec)).allowed) return { kind: "busy" };
  let user: UserRecord | null = null;
  for (let tries = 0; tries < 3 && !user; tries++) {
    const name = await accountNameFor(who);
    if (!name) return { kind: "closed" };
    try {
      user = await createUserWithoutPassword(who.email, name, { request: "free", brand: o.brand });
    } catch (err) {
      if (err instanceof Error && err.message === NAME_TAKEN) continue; // taken between the look and the write
      const status = (err as { status?: unknown }).status;
      // A refusal the lock gave (the last seat taken between the look above and the write) is closed, not a fault.
      if (err instanceof SignupError || (typeof status === "number" && status >= 400 && status < 500)) {
        // Someone signed up with the address in the meantime: link as for any login.
        const now = await findUser(who.email);
        if (now) return { kind: "link", user: now };
        return { kind: "closed" };
      }
      throw err;
    }
  }
  if (!user) return { kind: "closed" };
  await setEmailVerified(user.id, user.email);
  await linkSignInIdentity(idp, who.subject, user.id, who.login);
  await audit("organization.created", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { admission: user.admission ?? null, via: c.provider } });
  await audit("identity.linked", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { provider: idp, login: who.login, at: "sign-up" } });
  // The address is proved, so the trial (where there is one) lands now, as it does on confirming.
  await grantTrialIfEarned(user).catch((err) => opsError("auth.provider_trial_not_granted", err, { tenant: user!.tenant }, "warn"));
  return { kind: "user", user: (await findUserById(user.id)) ?? user, created: true };
}

// ---------- the pending link (step 2), browser only ----------

export const LINK_COOKIE = "foldrun_signin_link";
const LINK_KIND = "provider-link";
export const LINK_TTL_MS = 15 * 60 * 1000;

export interface PendingLink {
  provider: Provider;
  idp: string;
  subject: string;
  login: string | null;
  userId: string;
  email: string;
}

export function sealLink(l: PendingLink): string {
  return seal(LINK_KIND, { p: l.provider, i: l.idp, s: l.subject, l: l.login, u: l.userId, e: l.email }, LINK_TTL_MS);
}

export function readLink(token: string | null | undefined): PendingLink | null {
  const v = unseal(LINK_KIND, token);
  if (!v || (v.p !== "github" && v.p !== "gitlab") || typeof v.i !== "string" || typeof v.s !== "string" || typeof v.u !== "string" || typeof v.e !== "string") return null;
  return { provider: v.p, idp: v.i, subject: v.s, login: typeof v.l === "string" ? v.l : null, userId: v.u, email: v.e };
}

/** The link a browser carries, for the sign-in page: which provider and address. */
export function pendingLinkOf(cookieValue: string | undefined): { provider: Provider; email: string } | null {
  const l = readLink(cookieValue);
  return l ? { provider: l.provider, email: l.email } : null;
}

/**
 * After the person proved their address here (the emailed code, and the
 * authenticator when they have one): write the link the browser carries, if
 * it is for this person. Clears the cookie on the response either way once
 * read. Never fails the sign-in.
 */
export async function completePendingLink(req: NextRequest, res: NextResponse, user: { id: string; email: string; tenant: string }): Promise<void> {
  const raw = req.cookies.get(LINK_COOKIE)?.value;
  if (!raw) return;
  res.cookies.set(LINK_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  const l = readLink(raw);
  if (!l || l.userId !== user.id) return;
  try {
    await linkSignInIdentity(l.idp, l.subject, user.id, l.login);
    await audit("identity.linked", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { provider: l.idp, login: l.login, at: "sign-in" } });
  } catch (err) {
    opsError("auth.provider_link_failed", err, { provider: l.idp }, "warn");
  }
}
