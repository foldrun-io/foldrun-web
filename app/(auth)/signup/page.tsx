import { $el, $rich, $t } from "@/i18n";
import { Suspense } from "react";
import Link from "@foldrun/ui/react/link";
import { cookies } from "next/headers";
import { cn } from "@foldrun/ui/react/cn";
import { buttonVariants } from "@foldrun/ui/react/button";
import { findMember, findUser, hasUsers, inviteDoor, peekInvite, setupTokenRequired, verifySession, SESSION_COOKIE } from "@/server/users";
import { JoinAccount, SignOutHere } from "../join-account";
import { readSignupLink } from "@/server/signup-links";
import { waitlistLinkCheck } from "@/server/waitlist";
import { cloudagentSignupPaused, signupModesSeated, signupPageState } from "@/server/signup";
import { WaitlistForm } from "./waitlist-form";
import { platform } from "@/lib/platform";
import { AuthForm } from "../auth-form";
import { Email } from "@/components/email";
import { AuthCard } from "../brand";
import { ProviderChoices } from "../providers";
import { offeredProviders } from "@/server/sign-in-providers";
import { CodeSignup } from "./code-signup";
import { codeSignInAvailable } from "@/server/login-codes";
import { smsAvailable } from "@/server/sms";

import { requestBrand, requestLocale } from "@/server/locale";
export async function generateMetadata() {
  await requestLocale();
  return { title: $t("auth.signup-page.createAccount") };
}
export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; setup?: string; link?: string }>;
}) {
  await requestLocale();
  const { invite, setup, link } = await searchParams;

  // A sign-up link the platform mailed to one address (server/signup-links.ts):
  // its own permission, like an invite, so the open-signup setting does not
  // apply. Read, not used: the account is made when the form posts.
  if (link !== undefined) {
    // A link makes a new team: on CloudAgent's host while its sign-up is
    // paused, say so before any form (Codex r1). Team invites are unchanged.
    if ((await requestBrand()) === "cloudagent" && cloudagentSignupPaused()) {
      return <AuthCard center title={$t("auth.signup-page.newAccountRegistrationIsClosed")} hint={<>{$t("auth.signup-page.noNewAccountsHereNow")}</>} />;
    }
    const read = readSignupLink(link);
    const linked = read && (await waitlistLinkCheck(read, await requestBrand())).ok ? read : null;
    if (!linked) {
      return (
        <AuthCard center title={$t("auth.signup-page.thatSignUpLinkIsNo")} hint={$t("auth.signup-page.itHasExpiredOrIsNot")} />
      );
    }
    if (await findUser(linked.email)) {
      return (
        <AuthCard
          center
          title={$t("auth.signup-page.thisAddressAlreadyHasAnAccount")}
          hint={
            <>
              {$rich("auth.signup-page.isAlreadySignedUpSignIn", { email: $el(<Email value={linked.email} />) })}
            </>
          }
          footer={
            <Link href="/login" className="font-medium text-fg hover:underline">
              {$t("auth.signup-page.signIn")}
            </Link>
          }
        />
      );
    }
    return (
      <AuthCard
        title={$t("auth.signup-page.createYourAccount")}
        hint={
          <>
            {$rich("auth.signup-page.forChooseAnAccountNameAnd", { email: $el(<Email value={linked.email} />) })}
          </>
        }
        footer={
          <>
            {$rich("auth.signup-page.alreadyHaveOneSignIn", { link: (chunks) => <Link href="/login" className="font-medium text-fg hover:underline">{chunks}</Link> })}
          </>
        }
      >
        <Suspense>
          <AuthForm mode="signup" link={{ token: link, email: linked.email }} />
        </Suspense>
      </AuthCard>
    );
  }
  // Looked at, not used up: the invite is spent only when the form posts
  // and the member is created (acceptInvite).
  const invited = invite ? await peekInvite(invite) : null;
  // The doors as this server runs them — the same resolver the POST and
  // GET /v1/signup use (server/signup.ts).
  const modes = await signupModesSeated(await hasUsers(), await requestBrand());
  const state = signupPageState({
    inviteGiven: Boolean(invite),
    inviteValid: Boolean(invited),
    // No setup link to ask for where the first account cannot be made
    // (CloudAgent's host while paused, Codex r2): the page says closed.
    setupRequired: !invited && modes.bootstrap && (await setupTokenRequired()),
    setupGiven: Boolean(setup),
    modes,
  });

  // A valid invite is its own permission: someone on the team sent it, so
  // the install's open-signup setting does not apply.
  if (state === "invite" && invited) {
    // The address already has a login (FOL-464): the form below would be
    // refused, so the page says where the person stands, and does not offer it.
    const door = await inviteDoor(invited);
    // Who is looking: a signed-in person joins with the login they have
    // (FOL-464), one login in several accounts.
    const me = await verifySession((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null);
    const account = <span className="font-mono">{invited.tenant}</span>;
    const invitedAs = $t("auth.signup-page.youWereInvitedAsWithAccess", { role: invited.role, part: invited.workspaces === null ? $t("auth.signup-page.everyWorkspace") : invited.workspaces.length ? invited.workspaces.join(", ") : $t("auth.signup-page.noWorkspaceYet") });
    const signInHere = `/login?next=${encodeURIComponent(`/signup?invite=${encodeURIComponent(invite!)}`)}`;
    if (me && !me.viewAs) {
      // Signed in with another address than the one invited: the link is not theirs to use.
      if (invited.email && invited.email !== me.email.toLowerCase()) {
        return (
          <AuthCard
            title={$t("auth.signup-page.thisInviteIsForAnotherAddress")}
            hint={<>{$rich("auth.signup-page.itWasSentToAndYouAre", { email: $el(<Email value={invited.email} />), me: $el(<Email value={me.email} />) })}</>}
          >
            <SignOutHere />
          </AuthCard>
        );
      }
      if (await findMember(invited.tenant, { id: me.id })) {
        return (
          <AuthCard
            title={<>{$rich("auth.signup-page.youAreAlreadyIn", { tenant: invited.tenant, span: () => account })}</>}
            hint={<>{$rich("auth.signup-page.youAreSignedInAs", { email: $el(<Email value={me.email} />) })}</>}
          >
            <JoinAccount from={me.tenant} as={me.id} account={invited.tenant} label={$t("auth.signup-page.open", { tenant: invited.tenant })} />
          </AuthCard>
        );
      }
      return (
        <AuthCard
          title={<>{$rich("auth.signup-page.join", { tenant: invited.tenant, span: () => account })}</>}
          hint={
            <>
              {invitedAs} {$rich("auth.signup-page.youAreSignedInAsJoin", { email: $el(<Email value={me.email} />) })}
            </>
          }
        >
          <JoinAccount from={me.tenant} as={me.id} invite={invite!} label={$t("auth.signup-page.joinButton", { tenant: invited.tenant })} {...(invited.email ? { decline: invited.id } : {})} />
        </AuthCard>
      );
    }
    // Not signed in, and the address already has a login: the form below
    // would be refused, so the page sends them to sign in and come back.
    // Only the mailed link picks the door: it reached that inbox. The copy
    // link is held by the inviter, and a page that picked would tell them
    // whether any address they type has a login; it shows the same form for
    // every address, with the way to sign in below it. "Already a member"
    // the inviter can read in the member list anyway.
    if (invited.email && (door === "member" || (door === "elsewhere" && invited.mailed))) {
      return (
        <AuthCard
          title={<>{door === "member" ? $rich("auth.signup-page.youAreAlreadyIn", { tenant: invited.tenant, span: () => account }) : $rich("auth.signup-page.signInToJoin", { tenant: invited.tenant, span: () => account })}</>}
          hint={
            door === "member" ? (
              <>{$rich("auth.signup-page.isAlreadyAMemberSignIn", { email: $el(<Email value={invited.email} />) })}</>
            ) : (
              <>
                {$rich("auth.signup-page.alreadyHasALoginSignIn", { email: $el(<Email value={invited.email} />) })} {invitedAs}
              </>
            )
          }
        >
          <Link href={signInHere} className={cn(buttonVariants({ variant: "primary" }), "w-full")}>
            {$t("auth.signup-page.signIn")}
          </Link>
        </AuthCard>
      );
    }
    return (
      <AuthCard
        title={
          <>
            {$rich("auth.signup-page.join", { tenant: invited.tenant, span: (chunks) => <span className="font-mono">{chunks}</span> })}
          </>
        }
        hint={
          <>
            {$t("auth.signup-page.youWereInvitedAsWithAccess", { role: invited.role, part: invited.workspaces === null ? $t("auth.signup-page.everyWorkspace") : invited.workspaces.length ? invited.workspaces.join(", ") : $t("auth.signup-page.noWorkspaceYet") })}
            {invited.email ? (
              <>
                {" "}{$rich("auth.signup-page.signUpWithTheInviteIs", { email: $el(<Email value={invited.email} />) })}
              </>
            ) : (
              $t("auth.signup-page.theLinkWorksOnce")
            )}
          </>
        }
        footer={<>{$rich("auth.signup-page.alreadyHaveALoginSignInToJoin", { link: (chunks) => <Link href={signInHere} className="font-medium text-fg hover:underline">{chunks}</Link> })}</>}
      >
        <Suspense>
          <AuthForm mode="signup" invite={invite} {...(invited.email ? { inviteEmail: invited.email } : {})} />
        </Suspense>
      </AuthCard>
    );
  }
  if (state === "invite-invalid") {
    return (
      <AuthCard center title={$t("auth.signup-page.thatInviteIsNoLongerValid")} hint={$t("auth.signup-page.usedRevokedOrExpiredAskYour")} />
    );
  }

  // The install's first account, where a setup token was set: the link the
  // installer printed carries it. Without it, say where to find it — never
  // whether a given token was close.
  if (state === "setup") {
    return (
      <AuthCard
        center
        title={$t("auth.signup-page.openYourSetupLink")}
        hint={
          <>
            {$rich("auth.signup-page.thisInstallSEnvAsFoldrun", { code: (chunks) => <code className="rounded bg-muted px-1">{chunks}</code> })}
          </>
        }
      />
    );
  }

  // The sign-up seats are used up (FOL-534): the waiting list. Hosted only:
  // its offers are made from the operator console.
  const footer = (
    <>
      {$rich("auth.signup-page.alreadyHaveAnAccountSignIn", { link: (chunks) => <Link href="/login" className="font-medium text-fg hover:underline">{chunks}</Link> })}
    </>
  );
  const hosted = platform.edition() === "hosted";
  if (hosted && (state === "full" || state === "closed")) {
    return (
      <AuthCard
        center
        title={state === "full" ? $t("auth.signup-page.allPlacesAreTaken") : $t("auth.signup-page.newAccountRegistrationIsClosed")}
        hint={state === "full" ? $t("auth.signup-page.leaveYourAddressForAPlace") : $t("auth.signup-page.closedLeaveYourAddress")}
      >
        {/* The form carries the sign-in link itself, before and after joining: no second one in the footer. */}
        <WaitlistForm />
      </AuthCard>
    );
  }

  // Neither the first account nor free sign-up, on an install of its own:
  // registration is closed, and a person asks whoever runs the install.
  // Signing in, and a valid invite, still work.
  // Full counts as closed here: the waiting list is the hosted install's.
  if (state === "closed" || state === "full") {
    return (
      <AuthCard
        center
        title={$t("auth.signup-page.newAccountRegistrationIsClosed")}
        hint={<>{$rich("auth.signup-page.thisInstallDoesnSYoursStart", { code: (chunks) => <code className="rounded bg-muted px-1">{chunks}</code> })}</>}
        footer={footer}
      />
    );
  }
  // As cloudhost's sign-up (FOL-765): GitHub / GitLab, "or", the form, and
  // "Have an account? Sign in" as the card's last row. Where the install
  // mails codes, the form is cloudhost's too (FOL-531): email and, where this
  // brand texts, mobile, a code to each, no password; the install's first
  // account (its setup link) keeps the form with a password.
  const brand = await requestBrand();
  const byCode = !setup && codeSignInAvailable();
  const mobile = byCode && smsAvailable(brand) ? brand : null;
  return (
    <AuthCard title={$t("auth.signup-page.createYourAccount")} hint={mobile ? $t("auth.code-signup.weVerifyBoth") : byCode ? $t("auth.code-signup.weVerifyEmail") : $t("auth.signup-page.aFolderOfMarkdownRunningOn")}>
      <div className="space-y-4">
        {/* GitHub / GitLab (FOL-539): only through the free door, never for the install's first account. */}
        {!setup && modes.free && modes.seatsLeft !== null && <p className="text-center text-sm text-fg-muted" role="status">{$t("auth.signup-page.placesLeft", { n: modes.seatsLeft })}</p>}
        {!setup && modes.free && <ProviderChoices providers={offeredProviders(await requestBrand())} mode="signup" />}
        <Suspense>
          {byCode ? <CodeSignup mobile={mobile} /> : <AuthForm mode="signup" setup={setup} />}
        </Suspense>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-fg">
        <span>{$rich("auth.signup-page.alreadyHaveOneSignIn", { link: (chunks) => <Link href="/login" className="text-fg underline">{chunks}</Link> })}</span>
      </div>
    </AuthCard>
  );
}
