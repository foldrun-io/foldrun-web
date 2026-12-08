// Profile: you, on this install — your picture, your clock, your password,
// where you are signed in, what mail you get — and the team you share the account with. On the
// settings shell like every other settings page.

import { $el, $rich, $t } from "@/i18n";
import { cookies } from "next/headers";
import Link from "@foldrun/ui/react/link";
import { notFound } from "next/navigation";
import { verifySession, listMembers, allowedWorkspaces, SESSION_COOKIE } from "@/server/users";
import { listWorkspaces } from "@/lib/store";
import { scopeAllows, describeScope } from "@/platform/scope";
import { SettingsCard, EmptyState } from "@foldrun/ui/react/page";
import { UserRound } from "lucide-react";
import { HashTab } from "../settings/anchor";
import { LocalTime } from "@/components/local-time";
import { SettingsShell, SettingsSection } from "@/components/settings-shell";
import { SignOutButton } from "../settings/session";
import { TeamManager } from "../settings/team";
import { AvatarEditor } from "@/components/avatar";
import { avatarUrl } from "@/platform/avatars";
import { PasswordForm } from "./password";
import { MfaSection } from "./mfa";
import { PasskeyList } from "./passkeys";
import { PhoneNumber } from "./phone";
import { TimezoneForm } from "./timezone";
import { AppearanceForm } from "./appearance";
import { themePreference } from "@/components/theme-model";
import { NameForm, EmailForm } from "./identity";
import { SessionList } from "./sessions";
import { SignInList } from "./sign-ins";
import { NotificationPreferences } from "./notifications";
import { Email } from "@/components/email";

import { requestLocale } from "@/server/locale";
export const dynamic = "force-dynamic";

export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; tab?: string }>;
}) {
  await requestLocale();
  const { tenant = "default", tab: tabParam } = await searchParams;
  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);

  if (!session) {
    return (
      <SettingsShell title={$t("profile.page.profile")} subtitle={$t("profile.page.whoYouAreOnThisInstall")}>
        <EmptyState
          icon={<UserRound />}
          title={$t("profile.page.noOneIsSignedIn")}
          description={
            <>
              {$rich("profile.page.thisInstallIsRunningWithAuthentication", { code: (chunks) => <code className="font-mono text-xs">{chunks}</code>, link: (chunks) => <Link href={`/dashboard/settings?tab=api${qs ? `&${qs.slice(1)}` : ""}`} className="font-medium text-link hover:underline">{chunks}</Link>, link2: (chunks) => <Link href={`/dashboard/settings${qs}`} className="font-medium text-link hover:underline">{chunks}</Link> })}
            </>
          }
        />
      </SettingsShell>
    );
  }

  if (tenant !== "default" && tenant !== session.tenant) notFound();
  const members = (await listMembers(session.tenant)).map((m) => ({ ...m, avatar: avatarUrl(session.tenant, "user", m.id) }));
  const scope = await allowedWorkspaces(session.tenant, session.id);
  const workspaces = listWorkspaces(session.tenant).map((w) => w.name).filter((w) => scopeAllows(scope, w));
  const me = members.find((m) => m.id === session.id);

  const TABS = ["general", "security", "notifications", "team"] as const;
  type Tab = (typeof TABS)[number];
  const tab: Tab = TABS.includes(tabParam as Tab) ? (tabParam as Tab) : "general";
  const base = "/dashboard/profile";
  const amp = tenant !== "default" ? `&tenant=${tenant}` : "";
  const href = (t: Tab) => (t === "general" ? `${base}${qs}` : `${base}?tab=${t}${amp}`);
  // Old one-column anchors, each now on a tab (an unsubscribe page, a bookmark).
  const SECTIONS: Record<string, Tab> = { you: "general", name: "general", email: "general", timezone: "general", appearance: "general", password: "security", mfa: "security", sessions: "security", "sign-ins": "security", notifications: "notifications", team: "team" };

  return (
    <SettingsShell
      title={$t("profile.page.profile")}
      subtitle={$t("profile.page.youOnThisInstallAndWho")}
      actions={<SignOutButton />}
      tabs={[
        { label: $t("profile.page.general"), href: href("general"), active: tab === "general" },
        { label: $t("profile.page.security"), href: href("security"), active: tab === "security" },
        { label: $t("profile.page.notifications"), href: href("notifications"), active: tab === "notifications" },
        { label: $t("profile.page.team"), href: href("team"), active: tab === "team", badge: members.length },
      ]}
    >
      <HashTab sections={SECTIONS} current={tab} base={`${base}${qs}`} defaultTab="general" />
      {tab === "general" && (
        <>
          <SettingsCard id="you" title={$t("profile.page.you")} description={$t("profile.page.yourPictureIsShownWhereverYou")}>
            <div className="flex flex-wrap items-center gap-6">
              <AvatarEditor kind="user" id={session.id} name={session.email} src={avatarUrl(session.tenant, "user", session.id)} tenant={session.tenant} />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-fg">
                  <Email value={session.email} />
                </p>
                <p className="mt-0.5 text-sm text-fg-muted">
                  {me?.owner ? $t("profile.page.owner") : (me?.role ?? "member")}{" "}{$rich("profile.page.ofJoined", { tenant: session.tenant, span: (chunks) => <span className="font-mono text-fg-secondary">{chunks}</span>, part: me?.owner ? $t("profile.page.allWorkspace") : describeScope(me?.workspaces ?? null), localTime: $el(<LocalTime iso={session.createdAt} />) })}
                </p>
              </div>
            </div>
          </SettingsCard>
          <SettingsCard id="name" title={$t("profile.page.name")} description={$t("profile.page.howYouAreAddressedInMail")}>
            <NameForm firstName={session.firstName ?? null} lastName={session.lastName ?? null} />
          </SettingsCard>
          <SettingsCard id="email" title={$t("profile.page.email")} description={$t("profile.page.yourLoginChangingItAsksFor")}>
            <EmailForm current={session.email} />
          </SettingsCard>
          <SettingsCard id="timezone" title={$t("profile.page.timezone")} description={$t("profile.page.howYouReadTimestampsEveryRun")}>
            <TimezoneForm current={session.timezone ?? null} />
          </SettingsCard>
          <SettingsCard id="appearance" title={$t("profile.page.appearance")} description={$t("profile.page.lightDarkOrTheSameAs")}>
            <AppearanceForm current={themePreference(session.prefs)} />
          </SettingsCard>
        </>
      )}

      {tab === "security" && (
        <>
          <SettingsCard id="password" title={$t("profile.page.password")} description={$t("profile.page.changingItDoesNotEndSessions")}>
            <PasswordForm />
          </SettingsCard>
          <SettingsCard id="mfa" title={$t("profile.page.twoFactorAuthentication")} description={$t("profile.page.aCodeFromAnAuthenticatorApp")}>
            <MfaSection enabled={!!session.mfaEnabledAt} />
          </SettingsCard>
          <SettingsCard id="passkeys" title={$t("profile.page.passkeys")} description={$t("profile.page.passkeysHint")}>
            <PasskeyList />
          </SettingsCard>
          <SettingsCard id="phone" title={$t("profile.page.mobileNumber")} description={$t("profile.page.mobileNumberHint")}>
            <PhoneNumber />
          </SettingsCard>
          <SettingsCard id="sessions" title={$t("profile.page.signedInOn")} description={$t("profile.page.everyDeviceHoldingASessionFor")}>
            <SessionList />
          </SettingsCard>
          <SettingsCard id="sign-ins" title={$t("profile.page.signInWith")} description={$t("profile.page.theAccountsYouSignInWith")}>
            <SignInList />
          </SettingsCard>
        </>
      )}

      {tab === "notifications" && (
        <SettingsSection
          id="notifications"
          title={$t("profile.page.notifications")}
          description={$t("profile.page.whatMailYouGetRunAlerts")}
        >
          <NotificationPreferences workspaces={workspaces} />
        </SettingsSection>
      )}

      {tab === "team" && (
        <SettingsSection id="team" title={$t("profile.page.team")} description={$t("profile.page.whoSharesThisAccountWhatEach")}>
          <TeamManager members={members} self={session.email} workspaces={workspaces} />
        </SettingsSection>
      )}
    </SettingsShell>
  );
}
