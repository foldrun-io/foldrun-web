// Create the account and sign its owner in, one POST. The first user on an
// install signs up freely (there is no one to ask: the bootstrap door); after
// that a stranger needs the free door open — signup.open,
// FOLDRUN_OPEN_SIGNUP=1. Paid sign-up (a plan chosen here, then checkout) is
// not built yet (Part B, FOL-125): a body naming a plan is refused rather
// than quietly given a free account.

import { ORGANIZATION_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
import crypto from "node:crypto";
import { landingProject } from "@/server/landing-project";
import { hostBrand, mailBrand, originFor } from "@/server/brand";
import { opsLog } from "@/lib/ops-log.ts";
import { sendVerifyEmail } from "@/server/email";
import { billing } from "@/platform/billing";
import { platform } from "@/lib/platform";
import { verifyLink, publicOrigin } from "@/server/auth-flows";
import { errorResponse, refuse, refuseWith } from "@/server/api";
import { NextRequest, NextResponse } from "next/server";
import { clientIp, tooManyAttempts } from "@/server/limits";
import { requestOriginFull } from "@/server/origin";
import { acceptInvite, createLinkedAccount, doorOf, createUser, peekInvite, freeAccountNameFor, hasUsers, setEmailVerified, mintSession, recordSignupOrigin, sessionCookieOptions, SESSION_COOKIE, setupTokenRequired, setupTokenMatches } from "@/server/users";
import { cloudagentSignupPaused, signupModesSeated } from "@/server/signup";
import { refuseNonText } from "@/server/auth-input";
import { assertSignupAllowed, trialEligible } from "@/platform/signup";
import { tellInviter } from "@/server/invite-notices";
import { audit } from "@/server/audit";
import { rateLimit } from "@/platform/cache";
import { readSignupLink } from "@/server/signup-links";
import { waitlistLinkCheck } from "@/server/waitlist";
import { jsonObject } from "@/server/body";
import { NAME_TAKEN } from "@/server/account-names";

/** A taken account name is refused with a free one beside it (`code:
 *  name_taken`, `suggestion`), so the form can offer it in one click. The
 *  suggestion comes from the name and address the caller just sent, and
 *  which names exist is already what the refusal says. Null for any other
 *  refusal. */
async function nameTakenAnswer(err: unknown, account: string, email: string) {
  if (!(err instanceof Error) || err.message !== NAME_TAKEN) return null;
  const carried = (err as { status?: unknown }).status;
  const status = typeof carried === "number" ? carried : 400;
  const suggestion = await freeAccountNameFor(account, email);
  return refuseWith(NAME_TAKEN, status, { code: "name_taken", ...(suggestion ? { suggestion } : {}) });
}

// Signup had no limit at all, so the form could be asked about an unlimited
// number of addresses as fast as the box would answer. Login has had these
// two for a while and they answer the same two attacks: per-address stops
// someone hammering one account, per-IP stops one client working through a
// list — which the per-address limit never sees. Both are far above anything
// a person retrying a password meets.
const PER_EMAIL = { limit: 5, windowSec: 15 * 60 };
const PER_IP = { limit: 20, windowSec: 15 * 60 };


const tooMany = tooManyAttempts;

export async function POST(req: NextRequest) {
  try {
    const body = (await jsonObject(req, { optional: true })) as {
      email?: string;
      password?: string;
      account?: string; organization?: string;
      invite?: string;
      /** A sign-up link the platform mailed (server/signup-links.ts). */
      link?: string;
      /** The install's setup token, for its first account (FOLDRUN_SETUP_TOKEN). */
      setup?: string;
      /** Not taken yet: paid sign-up's plan choice (Part B). */
      plan?: unknown;
    };
    // A plan is the paid door, which no route opens yet. Refused whatever it
    // holds (null included) and before anything else, so a request meant for
    // paid sign-up is never turned into a free account by accident.
    if (body && typeof body === "object" && "plan" in body) {
      return refuse("choosing a plan at sign-up is not available yet — sign up without one", 400);
    }
    const organizationField = pinnedBefore(req, ORGANIZATION_VERSION) ? "account" : "organization";
    const notText = refuseNonText(body, "email", "password", organizationField, "invite", "setup", "link");
    if (notText) return notText;
    // Limited before anything is created, and before scrypt runs: hashing a
    // password is deliberately expensive, so an unlimited signup endpoint is
    // also an unlimited way to spend the box's CPU.
    const ip = clientIp(req);
    if (ip) {
      const byIp = await rateLimit(`signup:ip:${ip}`, PER_IP.limit, PER_IP.windowSec);
      if (!byIp.allowed) return tooMany(byIp.retryAfter);
    }
    // A stranger's sign-up (no invite, no link) on a closed or full install is refused here, before the
    // per-address limit: past it a used address would hear "too many tries" and a fresh one "closed" (FOL-534).
    // Only a credential that holds is an exemption: a made-up invite or link would otherwise spend the
    // address's budget and turn its real invite or offer away with "too many tries" (Codex r3).
    // ...and only for the address it is for: a real one sent with someone else's address spends nobody's budget (Codex r4).
    const asked = (body.email ?? "").trim().toLowerCase();
    const invitePeek = typeof body.invite === "string" && body.invite !== "" ? await peekInvite(body.invite) : null;
    const linkRead = typeof body.link === "string" && body.link !== "" ? readSignupLink(body.link) : null;
    // A real one for another address says whose it is (its holder can read that) and spends nothing.
    if (linkRead && linkRead.email !== asked) return refuse(`this link is for ${linkRead.email} — sign up with that address`, 400);
    if (invitePeek?.email && invitePeek.email !== asked) return refuse(`this invite was sent to ${invitePeek.email} — sign up with that address`, 400);
    const credential = invitePeek !== null || linkRead !== null;
    if (!credential) {
      assertSignupAllowed({ joining: false, request: "free", modes: await signupModesSeated(await hasUsers(), hostBrand(req)), accountExists: false, emailTaken: false, nameTaken: false });
    }
    // An invite sent to no address is limited by the invite itself: whoever holds it cannot spend someone
    // else's address budget with it (Codex r5).
    const bucket = invitePeek && !invitePeek.email ? `signup:invite:${crypto.createHash("sha256").update(String(body.invite)).digest("hex").slice(0, 32)}` : `signup:email:${asked}`;
    const byEmail = await rateLimit(bucket, PER_EMAIL.limit, PER_EMAIL.windowSec);
    if (!byEmail.allowed) return tooMany(byEmail.retryAfter);

    // A sign-up link (14 Nov 2026): mailed to one address by trusted server
    // code, so it opens an account even while registration is closed — for
    // that address only, which the link proves (it reached that inbox), so
    // the account starts verified and is sent no confirmation mail.
    if (typeof body.link === "string" && body.link !== "") {
      const link = readSignupLink(body.link);
      const offer = link ? await waitlistLinkCheck(link, hostBrand(req)) : { ok: false };
      if (!link || !offer.ok) return refuse("that sign-up link is no longer valid — ask for a new one where you got it", 400);
      // A link makes a new team too: none on CloudAgent's hosts while its sign-up is paused.
      if (hostBrand(req) === "cloudagent" && cloudagentSignupPaused()) {
        assertSignupAllowed({ joining: false, request: "free", modes: { bootstrap: false, free: false, paid: false }, accountExists: false, emailTaken: false, nameTaken: false });
      }
      if ((body.email ?? "").trim().toLowerCase() !== link.email) return refuse(`this link is for ${link.email} — sign up with that address`, 400);
      const user = await createLinkedAccount(link.email, body.password ?? "", (body[organizationField] as string | undefined) ?? "", hostBrand(req), { waitlistOffer: offer.offer }).catch(async (err) => {
        throw (await nameTakenAnswer(err, (body[organizationField] as string | undefined) ?? "", link.email)) ?? err;
      });
      await setEmailVerified(user.id, user.email);
      await audit("organization.created", { actor: user.email, tenant: user.tenant, subject: user.id, detail: { admission: "link", from: link.from } });
      const workspace = await landingProject(user.tenant);
      const origin = requestOriginFull(req);
      const session = await mintSession(user, req.headers.get("user-agent"), { origin });
      recordSignupOrigin(user.id, origin);
      const res = versionedJson(req, { ok: true, tenant: user.tenant, workspace, ...(link.next ? { next: link.next } : {}) });
      res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
      return res;
    }

    // An invite decides the account and bypasses the open-signup gate — a
    // member chose to let this person in. The invite's row is the proof and
    // says what they get; whatever `account` the body claims is ignored. It
    // is used up in the same transaction that creates the member, so a link
    // lets in one person, once (acceptInvite, server/users.ts).
    const invited = typeof body.invite === "string" && body.invite !== "";
    // The first account of an install that set a setup token: only with it.
    // Checked before anything about the address, like the open-signup gate.
    const setupOk = setupTokenMatches(body.setup);
    // Not where the first account cannot be made anyway (CloudAgent's host while paused): the door's own refusal says closed.
    if (!invited && !(hostBrand(req) === "cloudagent" && cloudagentSignupPaused()) && (await setupTokenRequired()) && !setupOk) {
      return refuse("this install's first organization needs its setup link — open the one the installer printed (…/signup?setup=…), or ask whoever runs this install for it", 403);
    }
    // A closed install refuses a stranger here, before the password's breach
    // lookup and scrypt: those ran first and the lock refused after, so with
    // no caller address to limit on, every new address bought both on an
    // install that would never take one (30 Oct 2026). The same sentence as
    // the lock's (core signup.ts, asked with nothing about the address), and
    // the lock still asks again for the race with the first sign-up.
    // Asked of the door this request asks for (free: there is no other yet)
    // with nothing about the address — the lock asks again, with it.
    if (!invited) {
      assertSignupAllowed({ joining: false, request: "free", modes: await signupModesSeated(await hasUsers(), hostBrand(req)), accountExists: false, emailTaken: false, nameTaken: false });
    }
    const joined = invited ? await acceptInvite(body.invite!, body.email ?? "", body.password ?? "") : null;
    const user = joined ? joined.user : await createUser(body.email ?? "", body.password ?? "", (body[organizationField] as string | undefined) ?? "", { request: "free", setupToken: setupOk, brand: hostBrand(req) }).catch(async (err) => {
      throw (await nameTakenAnswer(err, (body[organizationField] as string | undefined) ?? "", body.email ?? "")) ?? err;
    });
    // The first line of an account's log, or the line where a person joined it.
    await audit(joined ? "member.joined" : "organization.created", {
      actor: user.email,
      tenant: user.tenant,
      subject: user.id,
      detail: joined ? { role: joined.invite.role, workspaces: joined.invite.workspaces, inviteId: joined.invite.id, invitedBy: joined.invite.createdByEmail, confirmedByLink: joined.mailed } : { admission: doorOf(user.admission) ?? null },
    });
    // Prove the inbox, best effort: a sign-up that cannot get mail out is
    // still a sign-up; the dashboard will offer to resend until it lands.
    // Only the owner of a NEW account gets the trial on confirming, so only
    // they are told about it — see the grant in api/auth/verify.
    const trialCredits = !joined && platform.edition() === "hosted" && trialEligible(doorOf(user.admission)) ? billing().trialCredits() : undefined;
    // Not after the mailed invite link: it already proved the address.
    if (!joined?.mailed) {
      // A new team's brand is this page's; a joiner hears from the team they joined.
      const origin = publicOrigin(req);
      void mailBrand(req, user.tenant)
        .then((brand) => sendVerifyEmail(user.tenant, user.email, verifyLink(originFor(origin, brand), user), { trialCredits, brand }))
        .then((r) => {
          if (!r.ok) opsLog("warn", "auth.verification_mail_not_sent");
        })
        .catch(() => opsLog("warn", "auth.verification_mail_not_sent"));
    }
    if (joined) void tellInviter(joined.invite, "accepted");

    // A brand-new account gets a working workspace so the first thing its
    // owner sees is the product, not an empty list with a create button.
    // Joiners land in whatever their team already has.
    // Looked at and made under the plan's project lock (FOL-713 step 6), so a
    // joiner landing in a team with none cannot race a create to its last slot.
    const workspace = await landingProject(user.tenant);

    const origin = requestOriginFull(req);
    const session = await mintSession(user, req.headers.get('user-agent'), { origin });
    // A fresh account (not a joiner accepting an invite): record where it was opened from.
    if (!joined) recordSignupOrigin(user.id, origin);
    const res = versionedJson(req, { ok: true, tenant: user.tenant, workspace });
    res.cookies.set(SESSION_COOKIE, session.value, sessionCookieOptions(req, session.expires));
    return res;
  } catch (err) {
    // A refusal already shaped (nameTakenAnswer), thrown out of a .catch.
    if (err instanceof Response) return err as NextResponse;
    return errorResponse(err);
  }
}
