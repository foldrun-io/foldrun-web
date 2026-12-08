"use client";

// Profile → Security → Mobile number (FOL-531): the person's number, which
// signs in with a texted code where this site texts codes. Adding or
// changing it texts a code to the new number; removing it asks first. Both
// need a sign-in in the last ten minutes, as passkeys do. Where this site's
// brand has no text provider the card says so and offers nothing.

import { useEffect, useRef, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout } from "@foldrun/ui/react/page";
import { CodeInput } from "@foldrun/ui/react/code-input";
import { useConfirm } from "@foldrun/ui/react/confirm";
import Link from "@foldrun/ui/react/link";
import { Smartphone } from "lucide-react";
import { $rich, $t } from "@/i18n";

type State = { available: boolean; phone: string | null; fresh: boolean };

export function PhoneNumber() {
  const [state, setState] = useState<State | null>(null);
  const [number, setNumber] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [confirm, dialog] = useConfirm();
  // One check at a time: the sixth digit and the button can both ask before `busy` lands.
  const checking = useRef(false);

  const load = () =>
    fetch("/v1/auth/phone").then(async (res) => {
      if (!res.ok) return setError($t("profile.phone.couldNotLoad"));
      const body = (await res.json()) as State;
      setState(body);
      setStale(!body.fresh);
    });

  useEffect(() => {
    const h = setTimeout(() => void load(), 0);
    return () => clearTimeout(h);
  }, []);

  async function refused(res: Response, fallback: string) {
    const body = (await res.json().catch(() => ({}))) as { code?: string; error?: unknown };
    const code = body.code ?? (typeof body.error === "object" ? (body.error as { code?: string })?.code : undefined);
    if (code === "reauth_required") return setStale(true);
    setError(code === "phone_taken" ? $t("profile.phone.taken") : code === "bad_phone" ? $t("profile.phone.badNumber") : code === "bad_code" ? $t("profile.phone.badCode") : typeof body.error === "string" ? body.error : fallback);
  }

  async function send() {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/v1/auth/phone", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: number }) });
      if (!r.ok) return void (await refused(r, $t("profile.phone.couldNotSend")));
      setSentTo(number);
      setCode("");
    } catch {
      setError($t("profile.phone.couldNotSend"));
    } finally {
      setBusy(false);
    }
  }

  async function verify(value: string) {
    if (!/^\d{6}$/.test(value) || busy || checking.current) return;
    checking.current = true;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/v1/auth/phone/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: value }) });
      if (!r.ok) return void (await refused(r, $t("profile.phone.badCode")));
      setSentTo(null);
      setNumber("");
      await load();
    } catch {
      setError($t("profile.phone.badCode"));
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  async function remove() {
    if (!(await confirm({ title: $t("profile.phone.removeTitle"), body: $t("profile.phone.removeBody"), confirmLabel: $t("profile.phone.remove") }))) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/v1/auth/phone", { method: "DELETE" });
      if (!r.ok) await refused(r, $t("profile.phone.couldNotRemove"));
      else await load();
    } finally {
      setBusy(false);
    }
  }

  if (state && !state.available && !state.phone) return <p className="text-sm text-fg-muted">{$t("profile.phone.unavailable")}</p>;

  return (
    <div className="space-y-4">
      {dialog}
      {stale && (
        <Callout tone="info">
          {$rich("profile.phone.signInAgain", { link: (chunks) => <Link href="/login?next=/dashboard/profile%23phone" className="underline">{chunks}</Link> })}
        </Callout>
      )}
      {state?.phone ? (
        <div className="flex items-center gap-3 rounded-lg border border-line px-4 py-3">
          <Smartphone className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="min-w-0 flex-1 text-sm font-medium text-fg" dir="ltr">{state.phone}</span>
          <Button type="button" variant="danger-outline" size="sm" disabled={busy || stale} onClick={() => void remove()}>
            {$t("profile.phone.remove")}
          </Button>
        </div>
      ) : (
        state && <p className="text-sm text-fg-muted">{$t("profile.phone.none")}</p>
      )}
      {state?.available && sentTo === null && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <div className="min-w-48 flex-1">
            <Field label={state.phone ? $t("profile.phone.newNumber") : $t("profile.phone.number")} hint={$t("profile.phone.numberHint")}>
              <Input name="phone" type="tel" inputMode="tel" autoComplete="tel" value={number} onChange={(e) => setNumber(e.target.value)} dir="ltr" required />
            </Field>
          </div>
          <Button type="submit" variant="secondary" size="md" disabled={busy || stale || !number}>
            <Smartphone className="size-4" aria-hidden />
            {$t("profile.phone.sendCode")}
          </Button>
        </form>
      )}
      {sentTo !== null && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void verify(code); }}>
          <p className="text-sm text-fg-muted">{$t("profile.phone.codeSentTo")} <span className="font-medium text-fg" dir="ltr">{sentTo}</span></p>
          <CodeInput value={code} onChange={setCode} onComplete={(c) => void verify(c)} label={$t("profile.phone.codeFromText")} autoFocus disabled={busy} />
          <div className="flex items-center gap-2">
            <Button type="submit" variant="primary" size="md" disabled={busy || !/^\d{6}$/.test(code)}>{$t("profile.phone.verify")}</Button>
            <Button type="button" variant="ghost" size="md" disabled={busy} onClick={() => { setSentTo(null); setError(""); }}>{$t("profile.phone.cancel")}</Button>
          </div>
        </form>
      )}
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
    </div>
  );
}
