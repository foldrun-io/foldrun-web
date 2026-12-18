"use client";

// "Sign in with a passkey" on the sign-in page (FOL-766): ask the server for
// a challenge, hand it to the browser's authenticator (discoverable: no
// address asked), send the answer back. The session lands in its cookie like
// any other sign-in; `onSignedIn` then goes where the page goes.

import { dashboardJson } from "@/components/dashboard-response";
import { useState } from "react";
import { startAuthentication, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { PasskeyButton } from "@foldrun/ui/react/passkey-button";
import { Callout } from "@foldrun/ui/react/page";
import { $t } from "@/i18n";

export function PasskeySignIn({ onSignedIn }: { onSignedIn: (payload: { workspace?: string }) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (!browserSupportsWebAuthn()) {
        setError($t("auth.login-page.passkeyUnsupported"));
        return;
      }
      const o = await fetch("/v1/auth/passkeys/signin/options", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!o.ok) {
        setError($t("auth.login-page.passkeyFailed"));
        return;
      }
      const { challengeId, options } = (await o.json()) as { challengeId: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] };
      let credential;
      try {
        credential = await startAuthentication({ optionsJSON: options });
      } catch (e) {
        // The person closed the browser's prompt, or chose nothing: not an error to shout about.
        setError((e as Error)?.name === "NotAllowedError" ? $t("auth.login-page.passkeyCancelled") : $t("auth.login-page.passkeyFailed"));
        return;
      }
      const v = await fetch("/v1/auth/passkeys/signin/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challengeId, credential }) });
      const payload = (await dashboardJson(v, "POST").catch(() => ({}))) as { workspace?: string };
      if (!v.ok) {
        setError($t("auth.login-page.passkeyFailed"));
        return;
      }
      onSignedIn(payload);
    } catch {
      setError($t("auth.login-page.passkeyFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <PasskeyButton label={$t("auth.login-page.signInWithPasskey")} onClick={() => void go()} busy={busy} />
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
    </div>
  );
}
