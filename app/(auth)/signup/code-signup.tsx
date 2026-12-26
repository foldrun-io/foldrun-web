"use client";

// Sign up as cloudhost does (FOL-531, owner 8 Dec 2026: "identical to
// cloudhost's"): the email and, where this host's brand texts codes, the
// mobile number; "Send code"; then a code from each, and the account is
// made. No password. The team is named from the address (renamed in team
// settings). cloudhost also asks for an invite code here; foldrun does not
// (owner: no invite code), and team invites keep their own form.

import { dashboardJson } from "@/components/dashboard-response";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout } from "@foldrun/ui/react/page";
import { CodeInput } from "@foldrun/ui/react/code-input";
import { CountryCodePicker, toE164 } from "@foldrun/ui/react/country-code-picker";
import { $t } from "@/i18n";
import { Email } from "@/components/email";
import { sameOriginPath } from "../auth-form";
import type { Brand } from "@/platform/team-brand";
import { normalisePhone } from "@/server/phone-numbers";

const RESEND_AFTER_S = 30;

export function CodeSignup({ mobile = null }: { mobile?: Brand | null }) {
  const next = useSearchParams().get("next");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  // The country whose dial code is prepended to the typed number. CloudAgent
  // texts Iranian mobiles only (Melipayamak), so it starts on Iran; foldrun
  // (Twilio) starts on a common default and the whole list is searchable.
  const [country, setCountry] = useState(mobile === "cloudagent" ? "IR" : "US");
  // The page's own language, so the picker shows and sorts country names in it.
  const [locale] = useState(() => (typeof document !== "undefined" ? document.documentElement.lang || "en" : "en"));
  const [sent, setSent] = useState(false);
  const [texted, setTexted] = useState(false);
  const [emailCode, setEmailCode] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = /^\d{6}$/.test(emailCode) && (!texted || /^\d{6}$/.test(phoneCode));

  useEffect(() => {
    if (wait <= 0) return;
    const h = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(h);
  }, [wait]);

  // The number to send: the brand's own normaliser first — it already takes
  // every Iranian form CloudAgent supports (a bare 989…, 09…, 9…, +98, 0098,
  // Persian/Arabic digits) and foldrun's +…/00… — and only when that cannot
  // read it (a foldrun national number) does the picker's country supply the
  // code. The server re-normalises whatever we send, so this never widens what
  // is accepted; it only stops the picker from mangling a number the brand
  // already understood (Codex, 26 Dec 2026).
  const e164 = (p: string) => (mobile ? normalisePhone(p, mobile) : null) ?? toE164(country, p);

  async function post(path: string, body: Record<string, string>) {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const payload = (await dashboardJson(res, "POST").catch(() => ({}))) as { error?: string; code?: string; minutes?: number; workspace?: string | null; phone?: boolean };
    return { ok: res.ok, payload };
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/signup/code", mobile ? { email, phone: e164(phone) } : { email });
      if (!ok) setError(payload.code === "send_budget_full" && payload.minutes ? $t("auth.code-signup.busyTryLater", { minutes: payload.minutes }) : (payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain")));
      else {
        setSent(true);
        setTexted(Boolean(payload.phone));
        setEmailCode("");
        setPhoneCode("");
        setWait(RESEND_AFTER_S);
      }
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    }
    setBusy(false);
  }

  async function verify(e?: FormEvent) {
    e?.preventDefault();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, payload } = await post("/v1/auth/signup/code/verify", texted ? { email, emailCode, phone: e164(phone), phoneCode } : { email, emailCode });
      if (ok) {
        // A new account starts in the welcome flow, as the password form's does.
        window.location.assign((next && sameOriginPath(next)) ?? "/dashboard/welcome");
        return;
      }
      setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    }
    setBusy(false);
  }

  if (sent) {
    return (
      <form onSubmit={verify} className="space-y-3">
        <p className="text-sm text-fg-muted">{texted ? $t("auth.code-signup.weSentTwoCodes") : $t("auth.login-page.weSentACodeTo")}</p>
        <p className="text-sm font-medium text-fg" dir="ltr"><Email value={email} />{texted && <> · {phone}</>}</p>
        <CodeInput value={emailCode} onChange={setEmailCode} label={$t("auth.auth-form.codeFromYourEmail")} autoFocus disabled={busy} />
        {texted && <CodeInput value={phoneCode} onChange={setPhoneCode} label={$t("auth.login-page.codeFromYourText")} disabled={busy} />}
        <p className="text-xs text-fg-muted">{$t("auth.code-signup.noCodeIfTaken")}</p>
        {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
        <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !complete}>{$t("auth.code-signup.createAccount")}</Button>
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => { setSent(false); setError(null); }}>{$t("auth.code-signup.changeDetails")}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={wait > 0 || busy} onClick={() => void send()}>
            {wait > 0 ? $t("auth.login-page.resendIn", { n: wait }) : $t("auth.login-page.resend")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={send} className="space-y-3">
      <Field label={$t("auth.auth-form.email")}>
        <Input name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus required dir="ltr" />
      </Field>
      {mobile && (
        <Field label={$t("auth.code-signup.mobile")} htmlFor="signup-mobile">
          <div className="flex gap-2" dir="ltr">
            <CountryCodePicker
              aria-label={$t("auth.code-signup.country")}
              className="w-32 shrink-0"
              value={country}
              onChange={setCountry}
              locale={locale}
              labels={{ search: $t("auth.code-signup.countrySearch"), noMatches: $t("auth.code-signup.countryNoMatches") }}
            />
            <Input id="signup-mobile" name="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" required inputMode="tel" placeholder={mobile === "cloudagent" ? $t("auth.code-signup.mobilePlaceholderIr") : $t("auth.code-signup.mobilePlaceholder")} dir="ltr" className="min-w-0 flex-1" />
          </div>
        </Field>
      )}
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
      <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !email || (Boolean(mobile) && !phone)}>{$t("auth.login-page.sendCode")}</Button>
    </form>
  );
}
