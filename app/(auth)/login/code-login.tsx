"use client";

// Sign in with a one-time code, first and only (FOL-765, owner 7 Dec 2026:
// "make its login identical to cloudhost.ir"): the email, "Send code", the six
// boxes, then the authenticator step for whoever turned it on. No password on
// this page (the route stays for now) and no API-key sign-in. GitHub, GitLab
// and passkeys join above and below the email once they exist (FOL-766/767).
//
// A code already sent survives a reload in this tab: the address and when
// "Resend" opens are kept in session storage, never the code.

import { $t } from "@/i18n";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout } from "@foldrun/ui/react/page";
import { CodeInput } from "@foldrun/ui/react/code-input";
import { Email } from "@/components/email";
import { sameOriginPath } from "../auth-form";
import { CODE_MS } from "@/server/code-lifetime";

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

export function CodeLogin() {
  const next = useSearchParams().get("next") ?? "/dashboard";
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  // The second step: the code bought a challenge, not a session (MFA on).
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const complete = /^\d{6}$/.test(code);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // read after mount: session storage does not exist on the server
    const h = setTimeout(() => {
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
    const payload = (await res.json().catch(() => ({}))) as { error?: string; workspace?: string; mfa?: boolean; challenge?: string };
    return { ok: res.ok, payload };
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/login/code", { email });
      if (!ok) setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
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
      const { ok, payload } = await post("/v1/auth/login/code/verify", { email, code: value });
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

  if (challenge) {
    return (
      <form onSubmit={verifyMfa} className="space-y-4">
        <Field label={$t("auth.auth-form.codeFromYourAuthenticatorApp")} hint={$t("auth.auth-form.lostTheAppABackupCode")}>
          <Input name="code" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required placeholder={$t("auth.auth-form.123456OrABackupCode")} />
        </Field>
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !mfaCode}>{$t("auth.auth-form.verify")}</Button>
      </form>
    );
  }

  if (sent) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); void verify(code); }} className="space-y-4">
        <p className="text-sm text-fg-muted">{$t("auth.login-page.weSentACodeTo")}</p>
        <p className="text-sm font-medium text-fg" dir="ltr"><Email value={email} /></p>
        <CodeInput value={code} onChange={setCode} onComplete={(c) => void verify(c)} label={$t("auth.auth-form.codeFromYourEmail")} autoFocus disabled={busy} />
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !complete}>{$t("auth.auth-form.verify")}</Button>
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => { setSent(false); setCode(""); setError(null); clearPending(); }}>{$t("auth.login-page.changeAddress")}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={wait > 0 || busy} onClick={() => void send()}>
            {wait > 0 ? $t("auth.login-page.resendIn", { n: wait }) : $t("auth.login-page.resend")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={send} className="space-y-4">
      <Field label={$t("auth.auth-form.email")}>
        <Input name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus required placeholder="you@example.com" dir="ltr" />
      </Field>
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !email}>{$t("auth.login-page.sendCode")}</Button>
    </form>
  );
}
