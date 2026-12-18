"use client";

// Sign in with a one-time code, first and only (FOL-765, owner 7 Dec 2026:
// "make its login identical to cloudhost.ir"): the email, "Send code", the six
// boxes, then the authenticator step for whoever turned it on. No password on
// this page (the route stays for now) and no API-key sign-in. GitHub and
// GitLab sit above the email (FOL-539, drawn by page.tsx and handed in as
// `providers`), a passkey below it (FOL-766); on the code step "Sign in
// another way" brings both back without losing the code. After a GitHub / GitLab sign-in, a login with an
// authenticator lands here with the challenge in the fragment (#mfa=…), and
// one whose address is not linked yet lands with that address filled in.
//
// Where this host's brand texts codes (FOL-531, `mobile`), the one field
// takes an email or a mobile number, in cloudhost's words ("Email or mobile
// number"): a number goes to the same routes as `phone`, its code by text.
// Elsewhere the field is the email alone, as before.
//
// A code already sent survives a reload in this tab: the address and when
// "Resend" opens are kept in session storage, never the code.

import { dashboardJson } from "@/components/dashboard-response";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout } from "@foldrun/ui/react/page";
import { CodeInput } from "@foldrun/ui/react/code-input";
import { OrDivider } from "@foldrun/ui/react/or-divider";
import { PasskeySignIn } from "./passkey-sign-in";
import { $el, $rich, $t } from "@/i18n";
import { Email } from "@/components/email";
import { sameOriginPath } from "../auth-form";
import { CODE_MS } from "@/server/code-lifetime";
import { looksLikePhone } from "@/server/phone-numbers";
import type { Brand } from "@/platform/team-brand";

const RESEND_AFTER_S = 30;
// As long as the code it waits for lives (server/code-lifetime.ts), no longer.
const KEEP_MS = CODE_MS;
const PENDING = "foldrun_signin_pending";
type Pending = { email: string; resendAt: number; until: number };

function loadPending(): Pending | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(PENDING) ?? "null") as Pending | null;
    return p && typeof p.email === "string" && p.until > Date.now() ? p : null;
  } catch {
    return null;
  }
}
function savePending(p: Pending) {
  try { sessionStorage.setItem(PENDING, JSON.stringify(p)); } catch { /* not kept: a reload starts over */ }
}
function clearPending() {
  try { sessionStorage.removeItem(PENDING); } catch { /* nothing kept */ }
}

export function CodeLogin({ next, link, providers, passkeys = true, mobile = null }: { next: string; link?: { email: string; provider: string }; providers?: ReactNode; passkeys?: boolean; mobile?: Brand | null }) {
  const [email, setEmail] = useState(link?.email ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  // The second step: the code bought a challenge, not a session (MFA on).
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const complete = /^\d{6}$/.test(code);
  // What was typed is a number, where numbers are taken here: it is sent as one.
  const byPhone = mobile !== null && !link && looksLikePhone(email);
  const who = (): Record<string, string> => (byPhone ? { phone: email } : { email });
  const [error, setError] = useState<string | null>(null);
  // the code step's "sign in another way": the providers and the passkey, the code kept
  const [others, setOthers] = useState(false);

  useEffect(() => {
    // read after mount: session storage does not exist on the server
    const h = setTimeout(() => {
      // A GitHub / GitLab sign-in for a login with an authenticator: its step, here.
      const fromProvider = /^#mfa=([A-Za-z0-9._~-]+)$/.exec(window.location.hash)?.[1];
      if (fromProvider) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
        setChallenge(fromProvider);
        return;
      }
      const p = loadPending();
      if (!p) return;
      setEmail(p.email);
      setSent(true);
      setWait(Math.max(0, Math.ceil((p.resendAt - Date.now()) / 1000)));
    }, 0);
    return () => clearTimeout(h);
  }, []);

  useEffect(() => {
    if (wait <= 0) return;
    const h = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(h);
  }, [wait]);

  async function post(path: string, body: Record<string, string>) {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const payload = (await dashboardJson(res, "POST").catch(() => ({}))) as { error?: string; code?: string; minutes?: number; workspace?: string; mfa?: boolean; challenge?: string };
    return { ok: res.ok, payload };
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/login/code", who());
      if (!ok) setError(payload.code === "send_budget_full" && payload.minutes ? $t("auth.code-signup.busyTryLater", { minutes: payload.minutes }) : (payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain")));
      else {
        setSent(true);
        setCode("");
        setWait(RESEND_AFTER_S);
        savePending({ email, resendAt: Date.now() + RESEND_AFTER_S * 1000, until: Date.now() + KEEP_MS });
      }
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    }
    setBusy(false);
  }

  function land(payload: { workspace?: string }) {
    clearPending();
    const target = payload.workspace ? `/dashboard/${payload.workspace}` : "/dashboard";
    // A full navigation: after a sign-in the whole tree changes. Only a path
    // on this origin is honoured from ?next= (sameOriginPath).
    window.location.assign(next === "/dashboard" ? target : sameOriginPath(next) ?? target);
  }

  async function verify(value: string) {
    if (!/^\d{6}$/.test(value) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/login/code/verify", { ...who(), code: value });
      if (ok && payload.mfa && payload.challenge) {
        setChallenge(payload.challenge);
        setBusy(false);
        return;
      }
      if (ok) return land(payload);
      setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    }
    setBusy(false);
  }

  async function verifyMfa(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/mfa/verify", { challenge: challenge!, code: mfaCode });
      if (ok) return land(payload);
      setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    }
    setBusy(false);
  }

  const passkey = passkeys ? <PasskeySignIn onSignedIn={land} /> : null;

  if (challenge) {
    return (
      <form onSubmit={verifyMfa} className="space-y-3">
        <Field label={$t("auth.auth-form.codeFromYourAuthenticatorApp")} hint={$t("auth.auth-form.lostTheAppABackupCode")}>
          <Input name="code" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required placeholder={$t("auth.auth-form.123456OrABackupCode")} />
        </Field>
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !mfaCode}>{$t("auth.auth-form.verify")}</Button>
      </form>
    );
  }

  if (sent) {
    return (
      <div className="space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); void verify(code); }} className="space-y-3">
        {/* An unconfirmed address is mailed a set-password link in place of a code (FOL-315); the answer cannot say which, so the words cover both. */}
        <p className="text-sm text-fg-muted">{byPhone ? $t("auth.login-page.weTextedACodeTo") : $t("auth.login-page.weSentACodeOrLinkTo")}</p>
        <p className="text-sm font-medium text-fg" dir="ltr">{byPhone ? email : <Email value={email} />}</p>
        <CodeInput value={code} onChange={setCode} onComplete={(c) => void verify(c)} label={byPhone ? $t("auth.login-page.codeFromYourText") : $t("auth.auth-form.codeFromYourEmail")} autoFocus disabled={busy} />
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !complete}>{$t("auth.auth-form.verify")}</Button>
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => { setSent(false); setCode(""); setError(null); clearPending(); }}>{byPhone ? $t("auth.login-page.changeNumber") : $t("auth.login-page.changeAddress")}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={wait > 0 || busy} onClick={() => void send()}>
            {wait > 0 ? $t("auth.login-page.resendIn", { n: wait }) : $t("auth.login-page.resend")}
          </Button>
        </div>
        {!others && (providers || passkey) && (
          <Button type="button" variant="link" size="sm" className="w-full" onClick={() => setOthers(true)}>{$t("auth.login-page.otherWays")}</Button>
        )}
      </form>
      {others && (
        <>
          <OrDivider label={$t("auth.login-page.or")} />
          {providers}
          {passkey}
        </>
      )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!link && providers}
      <form onSubmit={send} className="space-y-3">
        {link && <Callout tone="info">{$rich("auth.login-page.linkPending", { provider: link.provider, email: $el(<Email value={link.email} />) })}</Callout>}
        {mobile && !link ? (
          <Field label={$t("auth.login-page.emailOrMobile")}>
            <Input name="email" type="text" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username webauthn" autoFocus required placeholder={mobile === "cloudagent" ? $t("auth.login-page.emailOrMobilePlaceholderIr") : $t("auth.login-page.emailOrMobilePlaceholder")} dir="ltr" />
          </Field>
        ) : (
          <Field label={$t("auth.auth-form.email")}>
            <Input name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username webauthn" autoFocus required placeholder="you@example.com" dir="ltr" />
          </Field>
        )}
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !email}>{$t("auth.login-page.sendCode")}</Button>
      </form>
      {!link && passkey && (
        <>
          <OrDivider label={$t("auth.login-page.or")} />
          {passkey}
        </>
      )}
    </div>
  );
}
