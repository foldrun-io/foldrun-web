import { $rich, $t } from "@/i18n";
import { Suspense } from "react";
import Link from "@foldrun/ui/react/link";
import { AuthForm } from "../auth-form";
import { AuthCard } from "../brand";
import { CodeLogin } from "./code-login";
import { codeSignInAvailable } from "@/server/login-codes";
import { requestLocale } from "@/server/locale";

export async function generateMetadata() {
  await requestLocale();
  return { title: $t("auth.login-page.signIn") };
}

export const dynamic = "force-dynamic";

// Sign in as cloudhost does (FOL-765, owner 7 Dec 2026): a one-time code to
// the email, no password and no API key. An install that cannot send mail
// (no database or no mail key: self-hosting) keeps the password form, or no
// one could sign in there.
export default async function LoginPage() {
  await requestLocale();
  const viaCode = codeSignInAvailable();
  const signUp = $rich("auth.login-page.noAccountSignUp", { link: (chunks) => <Link href="/signup" className="font-medium text-fg underline underline-offset-2">{chunks}</Link> });
  return (
    <AuthCard
      title={viaCode ? $t("auth.login-page.signInTo") : $t("auth.login-page.signIn")}
      hint={viaCode ? $t("auth.login-page.noPasswordsWeSendACode") : $t("auth.login-page.yourAgentsKeptWorkingSeeWhat")}
      footer={viaCode ? undefined : signUp}
    >
      <Suspense>
        {viaCode ? <CodeLogin /> : <AuthForm mode="login" codeSignIn={false} />}
      </Suspense>
      {viaCode && <div className="mt-5 text-sm text-fg-muted">{signUp}</div>}
    </AuthCard>
  );
}
