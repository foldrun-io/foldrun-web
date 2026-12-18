"use client";

// Webhooks (Out) (FOL-683): the account's own
// webhooks — where foldrun POSTs the events each lists, from every project
// or the ones named, signed with a secret shown once. The same routes as
// `foldrun webhooks subscriptions` (/v1/webhooks); rendered only for an admin
// over every project, as those routes refuse anyone else.

import { dashboardJson } from "@/components/dashboard-response";
import { withLearnMore } from "@/components/learn-more";
import { $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { SettingsCard, Field, Chip, Callout, EmptyState } from "@foldrun/ui/react/page";
import { isConnectionUrl } from "@/components/connection-tool-model";
import { WEBHOOK_EVENT_LABEL } from "@/components/value-labels";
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

// The server applies the install's egress policy.
export const webhookReceiverUrlValid = (url: string) => isConnectionUrl(url, ["https:", "http:"]);

export function subscriptionEventGroups() {
  return [
    { label: $t("settings.webhook-subscriptions.runs"), events: ["failed", "completed", "blocked", "paused", "quarantined", "sla"] },
    { label: $t("settings.webhook-subscriptions.people"), events: ["awaiting-approval", "asking"] },
    { label: $t("settings.webhook-subscriptions.money"), events: ["budget"] },
    { label: $t("settings.webhook-subscriptions.health"), events: ["room", "provider", "alert", "security"] },
    { label: $t("settings.webhook-subscriptions.all"), events: ["*"] },
  ];
}

function eventLabel(name: string) {
  return WEBHOOK_EVENT_LABEL[name] ?? name;
}

export function WebhookSubscriptionsCard({
  tenant,
  subscriptions,
  events,
  availableProjects,
  max,
}: {
  tenant: string;
  subscriptions: SubscriptionView[];
  events: { name: string; about: string }[];
  availableProjects: string[];
  max: number;
}) {
  const id = useId();
  const router = useRouter();
  const [ask, dialog] = useConfirm();
  const [url, setUrl] = useState("");
  const [chosen, setChosen] = useState<string[]>(["failed", "awaiting-approval"]);
  const [projects, setProjects] = useState<string[]>([]);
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
      const out = (await dashboardJson(res, method).catch(() => ({}))) as Record<string, unknown> & { error?: string };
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

  const validUrl = webhookReceiverUrlValid(url);

  const add = async () => {
    if (!validUrl || chosen.length === 0) return;
    const out = await send("add", "/v1/webhooks", "POST", {
      url: url.trim(),
      events: chosen,
      ...(projects.length ? { workspaces: projects } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
    if (!out) return;
    const made = out.subscription as SubscriptionView;
    setSecret({ id: made.id, value: String(out.secret) });
    setUrl("");
    setProjects([]);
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

  const eventOptions = new Map(subscriptionEventGroups().flatMap(({ label, events: names }) =>
    names.map((name) => [name, {
      group: label,
      about: name === "*" ? $t("settings.webhook-subscriptions.everyEventAbout")
        : name === "asking" ? $t("settings.webhook-subscriptions.askingOnly")
        : events.find((event) => event.name === name)?.about,
    }] as const)));
  const removeLabel = (name: string) => $t("settings.webhook-subscriptions.removeChoice", { name });
  const changeEvents = (next: string[]) => {
    // MultiSelect appends the new choice. Selecting All clears individual
    // events, and choosing an individual event clears All.
    setChosen(next.at(-1) === "*" ? ["*"] : next.filter((name) => name !== "*"));
  };

  return (
    <SettingsCard title={$t("settings.webhook-subscriptions.title")} description={withLearnMore($t("settings.webhook-subscriptions.description"), "notifications#organization-webhook-subscriptions")}>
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
                  events: s.events.map(eventLabel).join(", "),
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
            <Field label={$t("settings.webhook-subscriptions.url")} hint={$t("settings.webhook-subscriptions.urlHint")}
              error={url.trim() && !validUrl ? $t("settings.webhook-subscriptions.urlInvalid") : undefined}>
              <Input type="url" value={url} disabled={busy !== null} placeholder="https://" onChange={(e) => setUrl(e.target.value)}
                aria-invalid={!!url.trim() && !validUrl} className="w-full font-mono" />
            </Field>
            <Field htmlFor={`${id}-projects`} label={$t("settings.webhook-subscriptions.projects")} hint={$t("settings.webhook-subscriptions.projectsHint")}>
              <MultiSelect id={`${id}-projects`} value={projects} options={availableProjects}
                disabled={busy !== null || !availableProjects.length} onChange={setProjects}
                label={$t("settings.webhook-subscriptions.projects")} removeLabel={removeLabel}
                placeholder={projects.length ? undefined : $t("settings.webhook-subscriptions.everyProject")} />
            </Field>
          </div>
          <Field htmlFor={`${id}-events`} className="mt-3" label={$t("settings.webhook-subscriptions.events")} hint={$t("settings.webhook-subscriptions.eventsHint")}>
            <MultiSelect id={`${id}-events`}
              value={chosen} options={[...eventOptions.keys()]} onChange={changeEvents}
              label={$t("settings.webhook-subscriptions.events")} disabled={busy !== null}
              chipLabel={eventLabel} removeLabel={(name) => removeLabel(eventLabel(name))}
              optionLabel={(name) => {
                const option = eventOptions.get(name);
                return <>
                  <span className="text-fg-muted">{option?.group}</span>{" "}
                  <span className="font-medium">{eventLabel(name)}</span>{" "}
                  <span className="font-mono text-fg-muted">{name}</span>{" "}
                  <span className="text-fg-muted">{option?.about}</span>
                </>;
              }}
            />
          </Field>
          <div className="mt-3 max-w-md">
            <Field label={$t("settings.webhook-subscriptions.note")}>
              <Input value={description} disabled={busy !== null} maxLength={200} onChange={(e) => setDescription(e.target.value)} aria-label={$t("settings.webhook-subscriptions.note")} className="w-full" />
            </Field>
          </div>
          <div className="mt-3 flex justify-end">
            <Button variant="primary" disabled={busy !== null || !validUrl || chosen.length === 0} onClick={() => void add()}>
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
