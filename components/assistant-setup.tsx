"use client";

// Finish setup: the values the assistant (or a starter) needs from the
// person, one masked field each. Around them, what it made is tried: a
// Preview that needs none of them, and the real run once they are in
// (flow-preview.tsx).
//
// A value goes from its field straight to the project's secrets (PUT
// /v1/secrets) and is dropped from the page. It is never put in the chat, the
// tab's storage or a request to the assistant. What is set is read back from
// the names-only listing, so a conversation opened again shows how it stands.

import { $t } from "@/i18n";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Callout, Chip } from "@foldrun/ui/react/page";
import { Input } from "@foldrun/ui/react/input";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { RunBlock, useFlowTry } from "@/components/flow-preview";
import { dashboardJson } from "@/components/dashboard-response";
import { Markdown } from "@/components/markdown";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { needs, useCan } from "@/components/role";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { saveItem, setupSteps, testBlocked, valueState, type SecretEntry, type SetupItem, type ValueState } from "@/components/assistant-setup-model";

/** A secret's type in words, as Settings names it. */
const kindLabel = (kind: string): string =>
  ({
    key: $t("settings.connections.plainValue"),
    api: $t("settings.connections.apiHeaders"),
    "client-cert": $t("settings.connections.clientCertificate"),
    identity: $t("settings.connections.identityKeyless"),
    "token-exchange": $t("settings.connections.oauthTokenExchange"),
    oauth2: $t("settings.connections.oauthAutoRefresh"),
    "service-account": $t("settings.connections.serviceAccount"),
    file: $t("settings.connections.file"),
  })[kind] ?? kind;

export function SetupCard({
  tenant,
  workspace,
  items,
  flow,
  unsaved,
  busy,
  onWhy,
}: {
  tenant: string;
  workspace: string;
  items: SetupItem[];
  /** The flow the runs start. */
  flow: string | null;
  /** Proposed files are not saved yet, so a run would not have them. */
  unsaved: boolean;
  /** A reply is on its way: another message has to wait. */
  busy: boolean;
  /** Ask the assistant about a failed run. */
  onWhy: (runId: string) => void;
}) {
  const [secrets, setSecrets] = useState<SecretEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<SecretEntry[] | null> => {
    try {
      const res = await fetch(`/v1/secrets?project=${encodeURIComponent(workspace)}`, { headers: { "x-foldrun-organization": tenant } });
      if (!res.ok) throw new Error();
      const { secrets: now } = (await dashboardJson(res)) as { secrets: SecretEntry[] };
      setSecrets(now);
      setError(null);
      return now;
    } catch {
      setError($t("components.assistant-setup.couldNotCheck"));
      return null;
    }
  }, [tenant, workspace]);
  useEffect(() => {
    // After this render: the read sets state, which an effect body must not.
    queueMicrotask(() => void load());
  }, [load]);

  // Nothing to give: nothing to wait for.
  const states = items.length === 0 ? [] : secrets && items.map((i) => valueState(i.name, secrets));
  const tried = useFlowTry({ tenant, workspace, flow });
  const block = { tried, tenant, workspace, busy, onAsk: onWhy };
  // The first thing to see is the text. What it needs from the person waits
  // while a Preview is on its way (hidden, so a half-typed value stays).
  const previewing = tried.starting === "preview" || (tried.state === "running" && tried.run?.test === true);
  return (
    <section aria-label={items.length ? $t("components.assistant-setup.title") : $t("first-result.preview.tryIt")} className="space-y-3 border-t border-line pt-3">
      <RunBlock of="preview" blocked={unsaved ? "files" : flow ? null : "flow"} {...block} />
      <div hidden={previewing} className="space-y-3">
        {items.length > 0 && (
          <div className="border-t border-line pt-3">
            <h3 className="text-sm font-medium text-fg">{$t("components.assistant-setup.title")}</h3>
            <p className="text-xs text-fg-muted">{$t("components.assistant-setup.about")}</p>
          </div>
        )}
        {error && (
          <Callout size="sm" tone="danger" role="alert" actions={<Button size="xs" onClick={() => void load()}>{$t("components.assistant-setup.tryAgain")}</Button>}>
            {error}
          </Callout>
        )}
        {items.map((item, i) => (
          <Value key={item.name} item={item} state={states?.[i] ?? null} tenant={tenant} workspace={workspace} load={load} />
        ))}
        <RunBlock of="real" blocked={testBlocked({ flow, unsaved, states })} {...block} />
      </div>
    </section>
  );
}

function Value({ item, state, tenant, workspace, load }: { item: SetupItem; state: ValueState | null; tenant: string; workspace: string; load: () => Promise<SecretEntry[] | null> }) {
  const maySave = useCan("secrets:write");
  const [value, setValue] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const open = (state !== null && state !== "set") || replacing;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!state) return;
    setSaving(true);
    setError(null);
    const { name } = item;
    const end = await saveItem({
      name,
      shown: state,
      list: load,
      confirm: (entry) =>
        confirm({
          title: $t("components.assistant-setup.replaceTitle", { name }),
          body: entry.kind
            ? $t("components.assistant-setup.replaceKind", { name, kind: kindLabel(entry.kind) })
            : $t("components.assistant-setup.replaceSites", { name, sites: (entry.sites ?? []).join(", ") }),
          confirmLabel: $t("components.assistant-setup.replace"),
          cancelLabel: $t("components.create.cancel"),
        }),
      put: (createOnly) => saveValue(tenant, workspace, name, value.trim(), createOnly),
    });
    setSaving(false);
    if (end === "exists") return setError($t("components.assistant-setup.exists", { name }));
    if (end === "unread") return setError($t("components.assistant-setup.couldNotCheck"));
    if (end === "cancelled") return;
    if (end !== "saved") return setError(end.text);
    setValue("");
    setReplacing(false);
    await load();
  };

  return (
    <div className="space-y-2 rounded-lg border border-line px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-fg">{item.label}</p>
          {/* The label is the model's words; this is what is written. */}
          <p dir="ltr" className="break-all font-mono text-[11px] text-fg-muted rtl:text-end">{item.name}</p>
        </div>
        {state && <Chip tone={state === "set" ? "good" : "warn"}>{state === "set" ? $t("components.assistant-setup.set") : $t("components.assistant-setup.notSet")}</Chip>}
        {state === "set" && !replacing && maySave && (
          <Button variant="ghost" size="xs" onClick={() => setReplacing(true)}>
            {$t("components.assistant-setup.replace")}
          </Button>
        )}
      </div>
      {open && (
        <>
          {state === "wrong-type" && <p className="text-xs text-warning">{$t("components.assistant-setup.wrongType")}</p>}
          <Markdown text={setupSteps(item.how)} className="text-xs text-fg-secondary" />
          <form onSubmit={(e) => void save(e)} className="flex items-center gap-2">
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              aria-label={item.label}
              value={value}
              disabled={!maySave || saving}
              onChange={(e) => setValue(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Tooltip label={maySave ? undefined : needs("secrets:write")}>
              <span className="inline-flex">
                <Button type="submit" variant="primary" size="md" disabled={!maySave || saving || !value.trim()}>
                  {saving ? $t("components.assistant.saving") : $t("components.assistant.save")}
                </Button>
              </span>
            </Tooltip>
          </form>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {confirmDialog}
    </div>
  );
}

/** One value into the project's secrets, as a plain value a program is given:
 *  a new value keeps the old one's sites unless it is told `sites: []`. Null
 *  when it is in, else the refusal. */
export async function saveValue(tenant: string, workspace: string, name: string, value: string, createOnly = false): Promise<(Refusal & { status: number }) | null> {
  let status = 0;
  let text: string | undefined;
  try {
    const res = await fetch("/v1/secrets", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      body: JSON.stringify({ project: workspace, name, value, sites: [], ...(createOnly ? { create_only: true } : {}) }),
    });
    if (res.ok) return null;
    status = res.status;
    text = ((await res.json().catch(() => ({}))) as { error?: string }).error;
  } catch {
    // status 0: never reached the platform
  }
  return { ...refusalOf({ status, text, tenant }), status };
}
