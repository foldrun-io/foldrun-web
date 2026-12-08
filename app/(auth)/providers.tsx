// "Continue with GitHub / GitLab" above the email on the sign-in and sign-up
// pages (FOL-539, as cloudhost's card): one button per provider this host's
// brand has a registration with, then "or". Server-rendered: each button is a
// form that posts to /auth/<provider>.
import { $t } from "@/i18n";
import { ProviderButton } from "@foldrun/ui/react/provider-button";
import { OrDivider } from "@foldrun/ui/react/or-divider";
import { Callout } from "@foldrun/ui/react/page";
import { PROVIDER_NAMES, type Provider } from "@/server/sign-in-providers";

const FAILURES = ["state", "denied", "unverified", "unavailable", "refused", "closed", "busy", "taken"] as const;
type Failure = (typeof FAILURES)[number];

/** A provider sign-in's failure named in the page's address, or null. */
export function providerFailure(v: string | undefined): Failure | null {
  return (FAILURES as readonly string[]).includes(v ?? "") ? (v as Failure) : null;
}

function failureText(f: Failure): string {
  switch (f) {
    case "state":
      return $t("auth.login-page.failedState");
    case "denied":
      return $t("auth.login-page.failedDenied");
    case "unverified":
      return $t("auth.login-page.failedUnverified");
    case "unavailable":
      return $t("auth.login-page.failedUnavailable");
    case "refused":
      return $t("auth.login-page.failedRefused");
    case "closed":
      return $t("auth.login-page.failedClosed");
    case "busy":
      return $t("auth.login-page.failedBusy");
    case "taken":
      return $t("auth.login-page.failedTaken");
  }
}

export function ProviderChoices({ providers, mode, next, failure }: { providers: Provider[]; mode: "login" | "signup"; next?: string; failure?: Failure | null }) {
  const fields: Record<string, string> = { mode };
  if (next && next.startsWith("/") && !next.startsWith("//")) fields.next = next;
  if (!failure && providers.length === 0) return null;
  return (
    <div className="space-y-4">
      {failure && (
        <div role="alert">
          <Callout tone="danger">{failureText(failure)}</Callout>
        </div>
      )}
      {providers.length > 0 && (
        <div className="space-y-4">
          {providers.map((p) => (
            <ProviderButton key={p} provider={p} action={`/auth/${p}`} fields={fields} label={mode === "signup" ? $t("auth.login-page.signUpWith", { provider: PROVIDER_NAMES[p] }) : $t("auth.login-page.continueWith", { provider: PROVIDER_NAMES[p] })} />
          ))}
          <OrDivider label={$t("auth.login-page.or")} />
        </div>
      )}
    </div>
  );
}
