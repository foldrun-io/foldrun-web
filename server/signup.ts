// The sign-up switches as this server runs them (7 Nov 2026): one resolver
// for the sign-up page, POST /v1/auth/signup, /v1/auth/session and the
// open GET /v1/signup, so none of them works the doors out differently.
//
// The rules are core's (platform signup.ts): free is signup.open, paid is
// hosted-only and effective only when billing's signupOffer() finds nothing
// in its way, and the first account is its own door (bootstrap), never
// advertised as free sign-up. What this file adds is where the inputs come
// from: the edition, the settings snapshot, and billing() — the only way
// open code reaches the hosted business.

import { platform } from "@/lib/platform";
import { billing } from "@/platform/billing";
import { settingText } from "@/platform/settings";
import { signupModes, type PublicPlan, type SignupModes, type SignupOffer } from "@/platform/signup";
import type { Brand } from "@/platform/team-brand";
import { seatsLeft } from "@/platform/signup-seats";

/** The origins that may read GET /v1/signup from a browser: foldrun.io's
 *  sign-up buttons and plan cards, and the docs site's. Exact matches,
 *  comma-separated in FOLDRUN_SIGNUP_ORIGINS to replace the list. */
export function signupOrigins(): string[] {
  const env = process.env.FOLDRUN_SIGNUP_ORIGINS;
  if (env) return env.split(",").map((s) => s.trim()).filter(Boolean);
  return ["https://foldrun.io", "https://www.foldrun.io", "https://docs.foldrun.io"];
}

function inputs(): { hosted: boolean; freeSetting: boolean; offer: SignupOffer | null } {
  const hosted = platform.edition() === "hosted";
  return {
    hosted,
    freeSetting: settingText("FOLDRUN_OPEN_SIGNUP") === "1",
    offer: hosted ? (billing().signupOffer?.() ?? null) : null,
  };
}

/** Every door, effectively, on this pod now. `usersExist` decides the
 *  bootstrap door: pass what the caller read (inside the users lock when it
 *  admits; a plain read when it only decides what to show). */
export function signupModesNow(usersExist: boolean, brand: Brand = "foldrun", read = inputs(), seats: number | null = null): SignupModes {
  const modes = signupModes({ ...read, usersExist, seatsLeft: seats });
  // A pause on CloudAgent's hosts (signup.cloudagent_paused, the runbook's
  // rollback, 7 Dec 2026): no stranger's door there, the free one nor the
  // paid one, nor an empty install's first account (Codex r1: that one is
  // made on foldrun's host). An invite is its own door and still works;
  // foldrun's are as set.
  return brand === "cloudagent" && cloudagentSignupPaused() ? { ...modes, bootstrap: false, free: false, paid: false } : modes;
}

/** The doors with the brand's sign-up seats read now (FOL-534): what every
 *  page and early check asks, so a full sign-up is shown and refused the
 *  same way. Advisory like the rest: the sign-up asks again under the users
 *  lock, from a read inside it. A seats store that cannot be read throws. */
export async function signupModesSeated(usersExist: boolean, brand: Brand = "foldrun"): Promise<SignupModes> {
  return signupModesNow(usersExist, brand, inputs(), await seatsLeft(brand));
}

/** Whether new teams on CloudAgent's hosts are refused for now. */
export const cloudagentSignupPaused = (): boolean => settingText("FOLDRUN_CLOUDAGENT_SIGNUP_PAUSED") === "1";

/** GET /v1/signup's answer — exactly these keys. */
export interface PublicSignup {
  free: boolean;
  paid: boolean;
  plans: PublicPlan[];
  /** Places left while a stranger's door is open under a limit; null: no
   *  limit, or no door open (FOL-534). */
  seatsLeft: number | null;
  /** No stranger's door is open: POST /v1/signup/waitlist takes an address. */
  waitlist: boolean;
}

/**
 * What the public may know: is the free door open, is the paid one, and —
 * only when paid sign-up is in effect — the plans it sells. Advisory: the
 * sign-up POST asks again. The bootstrap door is never reported (it is the
 * install's, not the public's), so this reads no user rows at all.
 */
export async function publicSignup(brand: Brand = "foldrun"): Promise<PublicSignup> {
  const i = inputs();
  // One read of the offer for both the modes and the plans (Codex r2).
  const m = signupModesNow(true, brand, i, await seatsLeft(brand));
  const plans = m.paid && i.offer ? i.offer.plans : [];
  const open = m.free || m.paid;
  return {
    free: m.free,
    paid: m.paid,
    seatsLeft: open ? m.seatsLeft : null,
    // The waiting list is the hosted install's (its console makes the offers); a self-hosted one says ask whoever runs it.
    waitlist: !open && platform.edition() === "hosted",
    // Field by field: nothing billing adds to a plan later reaches the
    // public by accident.
    plans: plans.map((p) => ({
      id: p.id,
      name: p.name,
      price: { amount: p.price.amount, currency: p.price.currency, interval: p.price.interval },
      credits: p.credits,
      storageGb: p.storageGb,
      vcpu: p.vcpu,
      memoryGiB: p.memoryGiB,
      priority: p.priority,
    })),
  };
}

/** What the sign-up page draws. */
export type SignupPageState = "invite" | "invite-invalid" | "setup" | "form" | "closed" | "full";

/**
 * The sign-up page's decision, kept apart from the page so it can be tested:
 * a valid invite is its own permission; a dead one says so; the first
 * account of an install with a setup token needs its link; the form shows
 * for the first account or while free sign-up is open; otherwise
 * registration is closed. Paid sign-up draws nothing here yet — its plan
 * choice is Part B (FOL-125) — so with only the paid door open the page is
 * closed, which is the safe way round until that form exists.
 */
export function signupPageState(i: {
  inviteGiven: boolean;
  inviteValid: boolean;
  setupRequired: boolean;
  setupGiven: boolean;
  modes: Pick<SignupModes, "bootstrap" | "free" | "paid"> & { full?: boolean };
}): SignupPageState {
  if (i.inviteValid) return "invite";
  if (i.inviteGiven) return "invite-invalid";
  if (i.setupRequired && !i.setupGiven) return "setup";
  if (i.modes.bootstrap || i.modes.free) return "form";
  // The seats are used up (FOL-534): the waiting list, said as full, not closed.
  if (i.modes.full) return "full";
  return "closed";
}
