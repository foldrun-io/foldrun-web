"use client";

// The waiting list (FOL-534; owner, 8 Dec 2026): while sign-up is closed or
// its places are taken, a person leaves an address and is mailed a sign-up
// link when a place opens. The answer is the same whether the address was on
// the list already, so the page never says who is listed.

import { useState, type FormEvent } from "react";
import Link from "@foldrun/ui/react/link";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout } from "@foldrun/ui/react/page";
import { $rich, $t } from "@/i18n";

/** The list is for new accounts only: a person who already has one is sent to sign in, before and after joining
 *  (a member with an account once joined the list here and waited for a link that would never come). */
function HaveAccount() {
  return <Callout tone="info">{$rich("auth.waitlist.haveAccountSignIn", { link: (chunks) => <Link href="/login" className="font-medium text-fg underline">{chunks}</Link> })}</Callout>;
}

export function WaitlistForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/v1/signup/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) setDone(true);
      else setError(payload.error ?? $t("auth.auth-form.somethingWentWrongTryAgain"));
    } catch (err) {
      setError($t("auth.auth-form.couldNotReachTheServer", { v0: String(err instanceof Error ? err.message : err) }));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div role="status">
        <Callout tone="success">{$t("auth.waitlist.youAreOnTheList")}</Callout>
        <div className="mt-3"><HaveAccount /></div>
      </div>
    );
  }
  return (
    <form onSubmit={join} className="space-y-3">
      <HaveAccount />
      <Field label={$t("auth.auth-form.email")}>
        <Input name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required dir="ltr" />
      </Field>
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
      <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy || !email}>{$t("auth.waitlist.join")}</Button>
    </form>
  );
}
