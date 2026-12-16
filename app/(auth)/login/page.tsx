import { $rich, $t } from "@/i18n";
import { Suspense } from "react";
import { cookies } from "next/headers";
import Link from "@foldrun/ui/react/link";
import { AuthForm } from "../auth-form";
import { AuthCard } from "../brand";
import { CodeLogin } from "./code-login";
import { ProviderChoices, providerFailure } from "../providers";
import { codeSignInAvailable } from "@/server/login-codes";
import { smsAvailable } from "@/server/sms";
import { requestBrand, requestLocale } from "@/server/locale";
import { offeredProviders, PROVIDER_NAMES } from "@/server/sign-in-providers";
import { LINK_COOKIE, pendingLinkOf } from "@/server/provider-sign-in";
import { safeNext } from "@/server/provider-pages";

export async function generateMetadata() {
  await requestLocale();
  return { title: $t("auth.login-page.signIn") };
}

export const dynamic = "force-dynamic";

// Sign in as cloudhost does (FOL-765, owner 7 Dec 2026): a one-time code to
// the email, no password and no API key. An install that cannot send mail
// (no database or no mail key: self-hosting) keeps the password form, or no
// one could sign in there. GitHub and GitLab sit above the email (FOL-539),
// each only where this host's brand has its registration with it; a passkey
// below it (FOL-766). Card, order and spacing are cloudhost's (FOL-765).
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; link?: string }> }) {
  await requestLocale();
  const { next, error } = await searchParams;
  const viaCode = codeSignInAvailable();
  const brand = await requestBrand();
  const providers = offeredProviders(brand);
  // A mobile number too, where this brand's provider texts codes (FOL-531).
  const mobile = viaCode && smsAvailable(brand) ? brand : null;
  // A GitHub / GitLab sign-in that found this address's login, waiting for one emailed code to link it.
  const link = viaCode ? pendingLinkOf((await cookies()).get(LINK_COOKIE)?.value) : null;
  const failure = providerFailure(error);
  const signUp = $rich("auth.login-page.noAccountSignUp", { link: (chunks) => <Link href="/signup" className="text-fg underline">{chunks}</Link> });
  return (
    <AuthCard
      title={viaCode ? $t("auth.login-page.signInTo") : $t("auth.login-page.signIn")}
      hint={viaCode ? (mobile ? $t("auth.login-page.noPasswordsWeSendACodeEmailOrMobile") : $t("auth.login-page.noPasswordsWeSendACode")) : $t("auth.login-page.yourAgentsKeptWorkingSeeWhat")}
      footer={viaCode ? undefined : signUp}
    >
      <Suspense>
        {viaCode ? (
          <CodeLogin
            // No cookie to fit here: the MCP consent's whole query (up to 8,000) rides in next (16 Dec 2026).
            next={safeNext(next, 10_000)}
            mobile={mobile}
            link={link ? { email: link.email, provider: PROVIDER_NAMES[link.provider] } : undefined}
            providers={<ProviderChoices providers={link ? [] : providers} mode="login" next={next} failure={failure} />}
          />
        ) : (
          <>
            <ProviderChoices providers={providers} mode="login" next={next} failure={failure} />
            <AuthForm mode="login" codeSignIn={false} />
          </>
        )}
      </Suspense>
      {viaCode && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-fg"><span>{signUp}</span></div>}
    </AuthCard>
  );
}
