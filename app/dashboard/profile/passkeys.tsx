"use client";

// Profile → Security → Passkeys (FOL-766): the person's passkeys, adding one
// (the browser's authenticator makes it, user verification required) and
// removing one. Adding or removing needs a sign-in in the last ten minutes;
// past that the page says so and links to the sign-in. A passkey is bound
// to the site it was made on: one made on another of the install's sites is
// marked so (it signs in there, not here).

import { useEffect, useState } from "react";
import { startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Field, Callout, Tag } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import Link from "@foldrun/ui/react/link";
import { KeyRound } from "lucide-react";
import { $el, $rich, $t } from "@/i18n";
import { LocalTime } from "@/components/local-time";

interface Row {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  here: boolean;
}

export function PasskeyList() {
  const [state, setState] = useState<{ passkeys: Row[]; fresh: boolean } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [supported, setSupported] = useState(true);
  const [confirm, dialog] = useConfirm();

  const load = () =>
    fetch("/v1/auth/passkeys").then(async (res) => {
      if (!res.ok) return setError($t("profile.passkeys.couldNotLoad"));
      const body = (await res.json()) as { passkeys: Row[]; fresh: boolean };
      setState(body);
      setStale(!body.fresh);
    });

  useEffect(() => {
    const h = setTimeout(() => {
      setSupported(browserSupportsWebAuthn());
      void load();
    }, 0);
    return () => clearTimeout(h);
  }, []);

  async function refused(res: Response) {
    const body = (await res.json().catch(() => ({}))) as { code?: string; error?: unknown };
    if (body.code === "reauth_required" || (typeof body.error === "object" && (body.error as { code?: string })?.code === "reauth_required")) {
      setStale(true);
      return;
    }
    setError($t("profile.passkeys.couldNotAdd"));
  }

  async function add() {
    setBusy("add");
    setError("");
    try {
      const o = await fetch("/v1/auth/passkeys/register/options", { method: "POST" });
      if (!o.ok) return void (await refused(o));
      const { challengeId, options } = (await o.json()) as { challengeId: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] };
      let credential;
      try {
        credential = await startRegistration({ optionsJSON: options });
      } catch (e) {
        setError((e as Error)?.name === "NotAllowedError" ? $t("profile.passkeys.cancelled") : $t("profile.passkeys.couldNotAdd"));
        return;
      }
      const r = await fetch("/v1/auth/passkeys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challengeId, credential, name: name.trim() || $t("profile.passkeys.defaultName") }) });
      if (!r.ok) return void (await refused(r));
      setName("");
      await load();
    } catch {
      setError($t("profile.passkeys.couldNotAdd"));
    } finally {
      setBusy("");
    }
  }

  async function remove(row: Row) {
    if (!(await confirm({ title: $t("profile.passkeys.removeTitle", { name: row.name }), body: $t("profile.passkeys.removeBody"), confirmLabel: $t("profile.passkeys.remove") }))) return;
    setBusy(row.id);
    setError("");
    try {
      const r = await fetch(`/v1/auth/passkeys/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      if (!r.ok) await refused(r);
      else await load();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-4">
      {dialog}
      {!supported && <Callout tone="info">{$t("profile.passkeys.unsupported")}</Callout>}
      {stale && (
        <Callout tone="info">
          {$rich("profile.passkeys.signInAgain", { link: (chunks) => <Link href="/login?next=/dashboard/profile%23passkeys" className="underline">{chunks}</Link> })}
        </Callout>
      )}
      {state && state.passkeys.length === 0 && <p className="text-sm text-fg-muted">{$t("profile.passkeys.none")}</p>}
      {state && state.passkeys.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {state.passkeys.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3">
              <KeyRound className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium text-fg">
                  <span className="truncate">{p.name}</span>
                  {!p.here && <Tag>{$t("profile.passkeys.otherSite")}</Tag>}
                </div>
                <div className="text-xs text-fg-muted">
                  {p.lastUsedAt
                    ? $rich("profile.passkeys.addedLastUsed", { added: $el(<LocalTime iso={p.createdAt} />), used: $el(<LocalTime iso={p.lastUsedAt} />) })
                    : $rich("profile.passkeys.addedNeverUsed", { added: $el(<LocalTime iso={p.createdAt} />) })}
                </div>
              </div>
              <Button type="button" variant="danger-outline" size="sm" disabled={!!busy || stale} onClick={() => void remove(p)}>
                {$t("profile.passkeys.remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {supported && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <div className="min-w-48 flex-1">
            <Field label={$t("profile.passkeys.name")} hint={$t("profile.passkeys.nameHint")}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} placeholder={$t("profile.passkeys.defaultName")} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" size="md" disabled={!!busy || stale}>
            <KeyRound className="size-4" aria-hidden />
            {$t("profile.passkeys.add")}
          </Button>
        </form>
      )}
      {error && <div role="alert"><Callout tone="danger">{error}</Callout></div>}
    </div>
  );
}
