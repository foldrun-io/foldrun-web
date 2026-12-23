"use client";

// Finish setup: the values the assistant (or a starter) needs from the
// person, one masked field each, and a test run once they are in.
//
// A value goes from its field straight to the project's secrets (PUT
// /v1/secrets) and is dropped from the page. It is never put in the chat, the
// tab's storage or a request to the assistant. What is set is read back from
// the names-only listing, so a conversation opened again shows how it stands.

import { $t } from "@/i18n";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@foldrun/ui/react/link";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Callout, Chip } from "@foldrun/ui/react/page";
import { Input } from "@foldrun/ui/react/input";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { useRunOverlay } from "@/app/dashboard/[workspace]/flows/use-run-overlay";
import { dashboardJson } from "@/components/dashboard-response";
import { Markdown } from "@/components/markdown";
import { isLive, outcomeOf } from "@/components/outcome-model";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { needs, useCan } from "@/components/role";
import { useRunSupply } from "@/components/run-supply";
import { latestRun, testBlocked, testState, valueState, type RunState, type SetupItem, type ValueState } from "@/components/assistant-setup-model";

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
  /** The flow the test run starts. */
  flow: string | null;
  /** Proposed files are not saved yet, so a run would not have them. */
  unsaved: boolean;
  /** A reply is on its way: another message has to wait. */
  busy: boolean;
  /** Ask the assistant about a failed run. */
  onWhy: (runId: string) => void;
}) {
  const [secrets, setSecrets] = useState<{ name: string; kind?: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/v1/secrets?project=${encodeURIComponent(workspace)}`, { headers: { "x-foldrun-organization": tenant } });
      if (!res.ok) throw new Error();
      setSecrets(((await dashboardJson(res)) as { secrets: { name: string; kind?: string }[] }).secrets);
      setError(null);
    } catch {
      setError($t("components.assistant-setup.couldNotCheck"));
    }
  }, [tenant, workspace]);
  useEffect(() => {
    // After this render: the read sets state, which an effect body must not.
    queueMicrotask(() => void load());
  }, [load]);

  const states = secrets && items.map((i) => valueState(i.name, secrets));
  return (
    <section aria-label={$t("components.assistant-setup.title")} className="space-y-3 border-t border-line pt-3">
      <div>
        <h3 className="text-sm font-medium text-fg">{$t("components.assistant-setup.title")}</h3>
        <p className="text-xs text-fg-muted">{$t("components.assistant-setup.about")}</p>
      </div>
      {error && (
        <Callout size="sm" tone="danger" role="alert" actions={<Button size="xs" onClick={() => void load()}>{$t("components.assistant-setup.tryAgain")}</Button>}>
          {error}
        </Callout>
      )}
      {items.map((item, i) => (
        <Value key={item.name} item={item} state={states?.[i] ?? null} tenant={tenant} workspace={workspace} onSaved={load} />
      ))}
      <TestRun key={flow} tenant={tenant} workspace={workspace} flow={flow} blocked={testBlocked({ flow, unsaved, states })} busy={busy} onWhy={onWhy} />
    </section>
  );
}

function Value({ item, state, tenant, workspace, onSaved }: { item: SetupItem; state: ValueState | null; tenant: string; workspace: string; onSaved: () => Promise<void> }) {
  const maySave = useCan("secrets:write");
  const [value, setValue] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = (state !== null && state !== "set") || replacing;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const refused = await saveValue(tenant, workspace, item.name, value.trim());
    setSaving(false);
    if (refused) return setError(refused.text);
    setValue("");
    setReplacing(false);
    await onSaved();
  };

  return (
    <div className="space-y-2 rounded-lg border border-line px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm font-medium text-fg">{item.label}</span>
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
          {/* Markdown reads "1." as a list and "۱." as more of the same
              paragraph: a blank line keeps those steps apart too. */}
          <Markdown text={item.how.replace(/\n(?=[۰-۹٠-٩]+[.)])/g, "\n\n")} className="text-xs text-fg-secondary" />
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
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** One value into the project's secrets, as a plain value. Null when it is
 *  in, else the refusal. */
export async function saveValue(tenant: string, workspace: string, name: string, value: string, createOnly = false): Promise<(Refusal & { status: number }) | null> {
  let status = 0;
  let text: string | undefined;
  try {
    const res = await fetch("/v1/secrets", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      body: JSON.stringify({ project: workspace, name, value, ...(createOnly ? { create_only: true } : {}) }),
    });
    if (res.ok) return null;
    status = res.status;
    text = ((await res.json().catch(() => ({}))) as { error?: string }).error;
  } catch {
    // status 0: never reached the platform
  }
  return { ...refusalOf({ status, text, tenant }), status };
}

function TestRun({
  tenant,
  workspace,
  flow,
  blocked,
  busy,
  onWhy,
}: {
  tenant: string;
  workspace: string;
  flow: string | null;
  blocked: ReturnType<typeof testBlocked>;
  busy: boolean;
  onWhy: (runId: string) => void;
}) {
  const mayRun = useCan("run:start");
  const supply = useRunSupply();
  const router = useRouter();
  const [last, setLast] = useState<RunState | null>(null);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<Refusal | null>(null);
  // Only a live run is followed; how one ended is in the project's run list.
  const { run } = useRunOverlay(workspace, tenant, last && isLive(last.outcome) ? last.id : null, null);
  const status = run && run.id === last?.id ? run.status : null;

  useEffect(() => {
    if (!flow) return;
    let gone = false;
    fetch(`/v1/projects/${encodeURIComponent(workspace)}/runs?limit=100`, { headers: { "x-foldrun-organization": tenant } })
      .then(async (res) => (res.ok ? latestRun(((await dashboardJson(res)) as { runs: Parameters<typeof latestRun>[0] }).runs, flow) : null))
      // A list read before the run just started was in it must not undo it.
      .then((newest) => !gone && newest && setLast((l) => (l && newest.id !== l.id && isLive(l.outcome) ? l : newest)))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [workspace, tenant, flow, status]);

  const start = async () => {
    if (!flow) return;
    setStarting(true);
    setRefused(null);
    try {
      const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/flows/${encodeURIComponent(flow)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": crypto.randomUUID() },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      // A flow that is already running answers with that run: follow it.
      if (body.runId) setLast({ id: body.runId, outcome: "queued", reason: null });
      else setRefused(refusalOf({ status: res.status, text: body.error, tenant, supply }));
      router.refresh();
    } catch {
      setRefused(refusalOf({ status: 0, tenant, supply }));
    } finally {
      setStarting(false);
    }
  };

  // The stream is ahead of the list while a run moves.
  const state = last ? testState(status && isLive(last.outcome) ? outcomeOf(status, null) : last.outcome) : null;
  const words = {
    running: $t("components.assistant-setup.running"),
    waiting: $t("components.assistant-setup.waiting"),
    done: $t("components.assistant-setup.done"),
    failed: $t("components.assistant-setup.failed"),
    stopped: $t("components.assistant-setup.stopped"),
  };
  const why = blocked && { files: $t("components.assistant-setup.saveFilesFirst"), values: $t("components.assistant-setup.setValuesFirst"), flow: $t("components.assistant-setup.noFlow") }[blocked];
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Tooltip label={mayRun ? undefined : needs("run:start")}>
          <span className="inline-flex shrink-0">
            <Button variant="primary" size="md" disabled={!mayRun || Boolean(blocked) || starting || state === "running" || state === "waiting"} onClick={() => void start()}>
              {$t("components.assistant-setup.testRun")}
            </Button>
          </span>
        </Tooltip>
        <p className="text-xs text-fg-muted">{why ?? $t("components.assistant-setup.testRunHint")}</p>
      </div>
      {refused && (
        <Callout
          size="sm"
          tone="danger"
          role="alert"
          actions={
            refused.fix && (
              <Link href={refused.fix.href} className={buttonVariants({ size: "xs" })}>
                {refused.fix.label}
              </Link>
            )
          }
        >
          {refused.text}
        </Callout>
      )}
      {last && state && (
        <Callout
          size="sm"
          role="status"
          tone={state === "done" ? "success" : state === "failed" ? "danger" : "neutral"}
          title={words[state]}
          actions={
            <>
              {state === "failed" && (
                <Button size="xs" disabled={busy} onClick={() => onWhy(last.id)}>
                  {$t("components.assistant-setup.findOutWhy")}
                </Button>
              )}
              <Link href={`/dashboard/${encodeURIComponent(workspace)}/runs/${last.id}${tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`} className={buttonVariants({ variant: "ghost", size: "xs" })}>
                {$t("components.first-run.openTheRun")}
              </Link>
            </>
          }
        >
          {state === "failed" && last.reason ? <span className="line-clamp-4 break-words">{last.reason}</span> : null}
        </Callout>
      )}
    </div>
  );
}
