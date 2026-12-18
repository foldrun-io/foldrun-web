"use client";

// Webhooks (Out) (FOL-683): the account's own
// webhooks — where foldrun POSTs the events each lists, from every project
// or the ones named, signed with a secret shown once. The same routes as
// `foldrun webhooks subscriptions` (/v1/webhooks); rendered only for an admin
// over every project, as those routes refuse anyone else.

import { $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { Checkbox } from "@foldrun/ui/react/choice";
import { SettingsCard, Field, Chip, Callout, EmptyState } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { Webhook } from "lucide-react";
import { CopyField } from "@/components/copy-field";
import { LocalTime } from "@/components/local-time";
import { WithEmails } from "@/components/email";
import { WebhookDeliveries } from "../[workspace]/triggers/webhook-deliveries";

export interface SubscriptionView {
  id: string;
  url: string;
  events: string[];
  workspaces: string[] | null;
  description: string | null;
  secretHint: string;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  endpoint: { failingSince: string | null; disabledAt: string | null; disabledReason: string | null };
}

/** The filter words a subscription may list beside the events, and what each takes. */
const FILTERS = [
  { word: "asking", about: () => $t("settings.webhook-subscriptions.askingOnly") },
  { word: "*", about: () => $t("settings.webhook-subscriptions.everyEvent") },
];

export function WebhookSubscriptionsCard({
  tenant,
  subscriptions,
  events,
  max,
}: {
  tenant: string;
  subscriptions: SubscriptionView[];
  events: { name: string; about: string }[];
  max: number;
}) {
  const router = useRouter();
  const [ask, dialog] = useConfirm();
  const [url, setUrl] = useState("");
  const [chosen, setChosen] = useState<string[]>(["failed", "awaiting-approval"]);
  const [projects, setProjects] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const headers = { "x-foldrun-organization": tenant, "content-type": "application/json" };

  const send = async (what: string, path: string, method: string, body?: unknown) => {
    setBusy(what);
    setError(null);
    setSaid(null);
    try {
      const res = await fetch(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const out = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
      if (!res.ok) throw new Error(out.error ?? $t("settings.webhook-subscriptions.refused", { status: String(res.status) }));
      router.refresh();
      return out;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    const workspaces = projects.split(",").map((p) => p.trim()).filter(Boolean);
    const out = await send("add", "/v1/webhooks", "POST", {
      url: url.trim(),
      events: chosen,
      // Only commas typed is sent empty, for the API to refuse: dropped, it
      // would mean every project (Codex review).
      ...(projects.trim() ? { workspaces } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
    if (!out) return;
    const made = out.subscription as SubscriptionView;
    setSecret({ id: made.id, value: String(out.secret) });
    setUrl("");
    setProjects("");
    setDescription("");
    setSaid($t("settings.webhook-subscriptions.subscribed", { id: made.id }));
  };

  const test = async (id: string) => {
    const out = await send(`test:${id}`, `/v1/webhooks/${encodeURIComponent(id)}/test`, "POST");
    if (!out) return;
    setSaid(out.ok ? $t("settings.webhook-subscriptions.testAccepted", { id }) : $t("settings.webhook-subscriptions.testRefused", { id, detail: String(out.detail ?? "") }));
  };

  const toggle = async (s: SubscriptionView) => {
    const out = await send(`toggle:${s.id}`, `/v1/webhooks/${encodeURIComponent(s.id)}`, "PATCH", { enabled: !s.enabled });
    if (out) setSaid(s.enabled ? $t("settings.webhook-subscriptions.turnedOff", { id: s.id }) : $t("settings.webhook-subscriptions.turnedOn", { id: s.id }));
  };

  const rotate = async (id: string) => {
    const ok = await ask({ title: $t("settings.webhook-subscriptions.rotateTitle", { id }), body: $t("settings.webhook-subscriptions.rotateBody"), confirmLabel: $t("settings.webhook-subscriptions.rotate") });
    if (!ok) return;
    const out = await send(`rotate:${id}`, `/v1/webhooks/${encodeURIComponent(id)}`, "PATCH", { rotateSecret: true });
    if (out?.secret) setSecret({ id, value: String(out.secret) });
  };

  const remove = async (id: string) => {
    const ok = await ask({ title: $t("settings.webhook-subscriptions.deleteTitle", { id }), body: $t("settings.webhook-subscriptions.deleteBody"), confirmLabel: $t("settings.webhook-subscriptions.delete") });
    if (!ok) return;
    if (await send(`delete:${id}`, `/v1/webhooks/${encodeURIComponent(id)}`, "DELETE")) {
      if (secret?.id === id) setSecret(null);
      setSaid($t("settings.webhook-subscriptions.deleted", { id }));
    }
  };

  const pick = (name: string, on: boolean) => setChosen((c) => (on ? [...new Set([...c, name])] : c.filter((x) => x !== name)));

  return (
    <SettingsCard title={$t("settings.webhook-subscriptions.title")} description={$t("settings.webhook-subscriptions.description")}>
      {dialog}
      {secret && (
        <Callout tone="warning" role="status" title={$t("settings.webhook-subscriptions.secretTitle", { id: secret.id })} className="mb-4 px-4 py-3">
          <p className="mb-2 text-[13px]">{$t("settings.webhook-subscriptions.secretBody")}</p>
          <CopyField label={$t("components.copy-field.signingSecret")} value={secret.value} />
          <div className="mt-2 flex justify-end">
            <Button variant="ghost" size="xs" onClick={() => setSecret(null)}>
              {$t("settings.webhook-subscriptions.secretStored")}
            </Button>
          </div>
        </Callout>
      )}

      {subscriptions.length === 0 ? (
        <EmptyState compact icon={<Webhook />} title={$t("settings.webhook-subscriptions.none")} description={$t("settings.webhook-subscriptions.noneHint")} />
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line">
          {subscriptions.map((s) => (
            <li key={s.id} className="px-3 py-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono text-fg">{s.id}</span>
                {!s.enabled ? (
                  <Chip>{$t("settings.webhook-subscriptions.stateOff")}</Chip>
                ) : s.endpoint.disabledAt ? (
                  <Chip tone="bad">{$t("settings.webhook-subscriptions.stateSwitchedOff")}</Chip>
                ) : (
                  <Chip tone="good">{$t("settings.webhook-subscriptions.stateOn")}</Chip>
                )}
                <span className="min-w-0 flex-1 truncate font-mono text-fg-secondary">{s.url}</span>
              </div>
              <p className="mt-1 text-xs text-fg-muted">
                {$t("settings.webhook-subscriptions.facts", {
                  events: s.events.join(", "),
                  projects: s.workspaces ? s.workspaces.join(", ") : $t("settings.webhook-subscriptions.everyProject"),
                  hint: s.secretHint,
                })}
                {s.description ? <> · <WithEmails text={s.description} /></> : null}
                {s.createdBy ? <> · <WithEmails text={s.createdBy} /></> : null} · <LocalTime iso={s.createdAt} options={{ day: "numeric", month: "short", year: "numeric" }} />
              </p>
              {s.endpoint.disabledAt && (
                <p role="alert" className="mt-1 text-xs text-danger">
                  {$t("settings.webhook-subscriptions.switchedOffWhy", { reason: s.endpoint.disabledReason ?? "" })}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="secondary" size="xs" disabled={busy !== null} onClick={() => void test(s.id)}>
                  {$t("settings.webhook-subscriptions.test")}
                </Button>
                <Button variant="ghost" size="xs" disabled={busy !== null} onClick={() => void toggle(s)}>
                  {s.enabled ? $t("settings.webhook-subscriptions.turnOff") : $t("settings.webhook-subscriptions.turnOn")}
                </Button>
                <Button variant="ghost" size="xs" disabled={busy !== null} onClick={() => void rotate(s.id)}>
                  {$t("settings.webhook-subscriptions.rotate")}
                </Button>
                <Button variant="ghost" size="xs" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                  {open === s.id ? $t("settings.webhook-subscriptions.hideDeliveries") : $t("settings.webhook-subscriptions.showDeliveries")}
                </Button>
                <Button variant="ghost" size="xs" disabled={busy !== null} onClick={() => void remove(s.id)}>
                  {$t("settings.webhook-subscriptions.delete")}
                </Button>
              </div>
              {open === s.id && (
                <div className="mt-3">
                  <WebhookDeliveries subscription={s.id} tenant={tenant} onRedelivered={() => router.refresh()} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {subscriptions.length < max && (
        <div id="add-subscription" className="mt-5 scroll-mt-24 border-t border-line-faint pt-4">
          <h3 className="text-sm font-semibold text-fg">{$t("settings.webhook-subscriptions.addTitle")}</h3>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field label={$t("settings.webhook-subscriptions.url")} hint={$t("settings.webhook-subscriptions.urlHint")}>
              <Input value={url} disabled={busy !== null} placeholder="https://" onChange={(e) => setUrl(e.target.value)} aria-label={$t("settings.webhook-subscriptions.url")} className="w-full font-mono" />
            </Field>
            <Field label={$t("settings.webhook-subscriptions.projects")} hint={$t("settings.webhook-subscriptions.projectsHint")}>
              <Input value={projects} disabled={busy !== null} onChange={(e) => setProjects(e.target.value)} aria-label={$t("settings.webhook-subscriptions.projects")} className="w-full font-mono" />
            </Field>
          </div>
          <fieldset className="mt-3">
            <legend className="text-[13px] font-medium text-fg">{$t("settings.webhook-subscriptions.events")}</legend>
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {events.map((e) => (
                <label key={e.name} className="inline-flex items-start gap-2 text-[13px]">
                  <Checkbox checked={chosen.includes(e.name)} disabled={busy !== null} onCheckedChange={(on: boolean) => pick(e.name, on)} />
                  <span>
                    <span className="font-mono text-fg">{e.name}</span> <span className="text-fg-muted">{e.about}</span>
                  </span>
                </label>
              ))}
              {FILTERS.map((f) => (
                <label key={f.word} className="inline-flex items-start gap-2 text-[13px]">
                  <Checkbox checked={chosen.includes(f.word)} disabled={busy !== null} onCheckedChange={(on: boolean) => pick(f.word, on)} />
                  <span>
                    <span className="font-mono text-fg">{f.word}</span>{" "}
                    <span className="text-fg-muted">{f.about()}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="mt-3 max-w-md">
            <Field label={$t("settings.webhook-subscriptions.note")}>
              <Input value={description} disabled={busy !== null} maxLength={200} onChange={(e) => setDescription(e.target.value)} aria-label={$t("settings.webhook-subscriptions.note")} className="w-full" />
            </Field>
          </div>
          <div className="mt-3 flex justify-end">
            <Button variant="primary" disabled={busy !== null || !url.trim() || chosen.length === 0} onClick={() => void add()}>
              {$t("settings.webhook-subscriptions.add")}
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
      {said && <p role="status" className="mt-3 text-[13px] text-fg-secondary">{said}</p>}
    </SettingsCard>
  );
}
