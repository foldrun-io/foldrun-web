"use client";

// The Service accounts page's working part (In/Out S2): list, make, disable
// and delete accounts; issue, rotate and revoke their keys. Every call is a
// /v1/projects/<ws>/service-accounts route or /v1/keys, which refuse anyone
// but a person who manages the project; a refusal is shown as the API says it.

import { $t } from "@/i18n";
import { useCallback, useEffect, useState } from "react";
import { Bot, KeyRound } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Checkbox } from "@foldrun/ui/react/choice";
import { Callout, Chip, EmptyState, Field, SettingsCard, Tag } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { CopyField } from "@/components/copy-field";
import { LocalTime } from "@/components/local-time";
import { WithEmails } from "@/components/email";

type Key = { id: string; prefix: string; label: string; flows: string[]; createdAt: string; issuedBy: string | null; expiresAt: string | null; replacedBy: string | null; lastUsedAt: string | null };
type Account = { id: string; name: string; description: string | null; createdAt: string; createdBy: string; disabledAt: string | null; keys: Key[] };
type View = { serviceAccounts: Account[]; legacyA2aKeys: Key[] };

export function ServiceAccountsPanel({ workspace, tenant, published }: { workspace: string; tenant: string; published: string[] }) {
  const base = `/v1/projects/${encodeURIComponent(workspace)}/service-accounts`;
  const hdr = (json = false): Record<string, string> => ({ ...(tenant !== "default" ? { "x-foldrun-organization": tenant } : {}), ...(json ? { "content-type": "application/json" } : {}) });
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [issuing, setIssuing] = useState<string | null>(null);
  const [flows, setFlows] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [shown, setShown] = useState<{ account: string; id: string; key: string } | null>(null);
  const [confirm, confirmDialog] = useConfirm();

  // What the list says, fetched — no state set here, so the mount effect sets it only when the answer comes.
  const fetchView = useCallback(async (): Promise<{ view: View } | { error: string }> => {
    const res = await fetch(base, { headers: hdr() }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    return !res || !res.ok ? { error: (body as { error?: string }).error ?? $t("workspace.service-accounts.couldNotLoad") } : { view: body as View };
  }, [base, tenant]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = (r: { view: View } | { error: string }) => {
    if ("error" in r) return setError(r.error);
    setError(null);
    setView(r.view);
  };
  const load = useCallback(async () => apply(await fetchView()), [fetchView]);
  useEffect(() => {
    let live = true;
    void fetchView().then((r) => live && apply(r));
    return () => {
      live = false;
    };
  }, [fetchView]);

  /** One call at a time; the API's own words on a refusal. */
  const act = async (fn: () => Promise<Response>, after?: (body: Record<string, unknown>) => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) setError((body.error as string | undefined) ?? $t("workspace.service-accounts.failed"));
      else {
        after?.(body);
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : $t("workspace.service-accounts.failed"));
    } finally {
      setBusy(false);
    }
  };

  // A record, not a project file, so not CreateForm's: the body says what it is first.
  const create = () =>
    act(
      () => fetch(base, { method: "POST", headers: hdr(true), body: JSON.stringify({ description: description.trim() || undefined, name: name.trim() }) }),
      () => {
        setName("");
        setDescription("");
      },
    );
  const issue = (sa: Account) =>
    act(
      () => fetch("/v1/keys", { method: "POST", headers: hdr(true), body: JSON.stringify({ serviceAccount: sa.id, project: workspace, flows, label: label.trim() || sa.name }) }),
      (b) => {
        setShown({ account: sa.id, id: String(b.id), key: String(b.key) });
        setIssuing(null);
        setFlows([]);
        setLabel("");
      },
    );
  const rotate = async (sa: Account, k: Key) => {
    if (!(await confirm({ title: $t("workspace.service-accounts.rotateTitle"), body: $t("workspace.service-accounts.rotateBody"), confirmLabel: $t("workspace.service-accounts.rotate") }))) return;
    await act(() => fetch(`/v1/keys/${encodeURIComponent(k.id)}/rotate`, { method: "POST", headers: hdr(true), body: JSON.stringify({ grace: "1h" }) }), (b) => setShown({ account: sa.id, id: String(b.id), key: String(b.key) }));
  };
  const revoke = async (k: Key) => {
    if (!(await confirm({ title: $t("workspace.service-accounts.revokeTitle"), body: $t("workspace.service-accounts.revokeBody"), confirmLabel: $t("workspace.service-accounts.revoke") }))) return;
    await act(() => fetch("/v1/keys", { method: "DELETE", headers: hdr(true), body: JSON.stringify({ id: k.id }) }), () => setShown((s) => (s?.id === k.id ? null : s)));
  };
  const disable = async (sa: Account) => {
    if (!(await confirm({ title: $t("workspace.service-accounts.disableTitle", { name: sa.name }), body: $t("workspace.service-accounts.disableBody", { n: sa.keys.length }), confirmLabel: $t("workspace.service-accounts.disable") }))) return;
    await act(() => fetch(`${base}/${encodeURIComponent(sa.id)}`, { method: "PATCH", headers: hdr(true), body: JSON.stringify({ disabled: true }) }), () => setShown((s) => (s?.account === sa.id ? null : s)));
  };
  const remove = async (sa: Account) => {
    if (!(await confirm({ title: $t("workspace.service-accounts.deleteTitle", { name: sa.name }), body: $t("workspace.service-accounts.deleteBody", { n: sa.keys.length }), confirmLabel: $t("workspace.service-accounts.delete") }))) return;
    await act(() => fetch(`${base}/${encodeURIComponent(sa.id)}`, { method: "DELETE", headers: hdr() }), () => setShown((s) => (s?.account === sa.id ? null : s)));
  };

  const keyRow = (k: Key, sa?: Account) => (
    <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2 first:border-t-0">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium text-fg">
          {k.label} <code className="font-mono text-xs text-fg-muted">{k.prefix}…</code>
        </p>
        <p className="text-xs text-fg-muted">
          {k.flows.join(", ")} · {k.issuedBy ? <WithEmails text={$t("workspace.service-accounts.issuedBy", { who: k.issuedBy })} /> : null}
          {k.expiresAt ? <> · {$t("workspace.service-accounts.expires")} <LocalTime iso={k.expiresAt} /></> : null}
          {k.replacedBy ? <> · {$t("workspace.service-accounts.rotatedGrace")}</> : null}
          {" · "}
          {k.lastUsedAt ? <>{$t("workspace.service-accounts.lastUsed")} <LocalTime iso={k.lastUsedAt} /></> : $t("workspace.service-accounts.neverUsed")}
        </p>
      </div>
      <div className="flex gap-2">
        {sa && !sa.disabledAt && !k.replacedBy ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => void rotate(sa, k)}>{$t("workspace.service-accounts.rotate")}</Button> : null}
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void revoke(k)}>{$t("workspace.service-accounts.revoke")}</Button>
      </div>
    </li>
  );

  return (
    <div className="space-y-4">
      {confirmDialog}
      {error ? <Callout tone="danger">{error}</Callout> : null}

      <SettingsCard title={$t("workspace.service-accounts.newTitle")} description={$t("workspace.service-accounts.newBody")}>
        <div className="flex flex-wrap items-end gap-2">
          <Field label={$t("workspace.service-accounts.name")} className="min-w-[240px] flex-1">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="acme-partner" />
          </Field>
          <Field label={$t("workspace.service-accounts.description")} className="min-w-[240px] flex-1">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
          </Field>
          <Button disabled={busy || !name.trim()} onClick={() => void create()}>{$t("workspace.service-accounts.create")}</Button>
        </div>
      </SettingsCard>

      {view && view.serviceAccounts.length === 0 ? (
        <EmptyState icon={<Bot />} title={$t("workspace.service-accounts.noneTitle")} description={$t("workspace.service-accounts.noneBody")} />
      ) : null}

      {view?.serviceAccounts.map((sa) => (
        <SettingsCard
          key={sa.id}
          title={sa.name}
          description={<WithEmails text={sa.description ? $t("workspace.service-accounts.madeByWith", { who: sa.createdBy, description: sa.description }) : $t("workspace.service-accounts.madeBy", { who: sa.createdBy })} />}
          actions={
            <span className="flex flex-wrap items-center gap-2">
              {sa.disabledAt ? <Chip tone="bad">{$t("workspace.service-accounts.disabled")}</Chip> : null}
              {!sa.disabledAt ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => void disable(sa)}>{$t("workspace.service-accounts.disable")}</Button> : null}
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void remove(sa)}>{$t("workspace.service-accounts.delete")}</Button>
            </span>
          }
        >
          {/* The secret shown once, from the mint's own answer (a failed refresh must not hide it); gone on a confirmed revoke, disable or delete. */}
          {shown?.account === sa.id && !sa.disabledAt ? (
            <Callout tone="success">
              <p className="mb-2 text-sm">{$t("workspace.service-accounts.shownOnce")}</p>
              <CopyField label={$t("components.copy-field.apiKey")} value={shown.key} className="w-full min-w-0" />
            </Callout>
          ) : null}
          {sa.keys.length ? <ul className="mt-2">{sa.keys.map((k) => keyRow(k, sa))}</ul> : <p className="text-sm text-fg-muted">{$t("workspace.service-accounts.noKeys")}</p>}
          {!sa.disabledAt &&
            (issuing === sa.id ? (
              <div className="mt-3 space-y-3 rounded-md border border-border p-3">
                {published.length === 0 ? (
                  <p className="text-sm text-fg-muted">{$t("workspace.service-accounts.noPublished")}</p>
                ) : (
                  <>
                    {/* A group of checkboxes, each its own label: not inside Field's <label>. */}
                    <div role="group" aria-label={$t("workspace.service-accounts.flows")} className="flex flex-col gap-1.5">
                      <p className="text-sm font-medium text-fg">{$t("workspace.service-accounts.flows")}</p>
                      <div className="flex flex-wrap gap-3">
                        {published.map((f) => (
                          <label key={f} className="inline-flex items-center gap-1.5 font-mono text-sm text-fg-secondary">
                            <Checkbox checked={flows.includes(f)} onCheckedChange={(on: boolean) => setFlows((x) => (on ? [...x, f] : x.filter((y) => y !== f)))} />
                            {f}
                          </label>
                        ))}
                      </div>
                    </div>
                    <Field label={$t("workspace.service-accounts.keyLabel")}>
                      <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={sa.name} />
                    </Field>
                    <p className="text-xs text-fg-muted">{$t("workspace.service-accounts.lifetime")}</p>
                  </>
                )}
                <div className="flex gap-2">
                  <Button disabled={busy || flows.length === 0} onClick={() => void issue(sa)}>{$t("workspace.service-accounts.issue")}</Button>
                  <Button variant="secondary" onClick={() => setIssuing(null)}>{$t("workspace.service-accounts.cancel")}</Button>
                </div>
              </div>
            ) : (
              <Button className="mt-3" variant="secondary" size="sm" disabled={busy} onClick={() => { setIssuing(sa.id); setFlows([]); setLabel(""); }}>
                <KeyRound aria-hidden className="size-4" /> {$t("workspace.service-accounts.newKey")}
              </Button>
            ))}
        </SettingsCard>
      ))}

      {view && view.legacyA2aKeys.length ? (
        <SettingsCard title={$t("workspace.service-accounts.legacyTitle")} description={$t("workspace.service-accounts.legacyBody")} actions={<Tag>{$t("workspace.service-accounts.legacy")}</Tag>}>
          <ul>{view.legacyA2aKeys.map((k) => keyRow(k))}</ul>
        </SettingsCard>
      ) : null}
    </div>
  );
}
