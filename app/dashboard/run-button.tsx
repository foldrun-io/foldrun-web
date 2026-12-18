"use client";

import { $el, $rich, $t } from "@/i18n";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Input } from "@foldrun/ui/react/input";
import { useCan } from "@/components/role";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { useRunSupply } from "@/components/run-supply";
import { Checkbox } from "@foldrun/ui/react/choice";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Textarea } from "@foldrun/ui/react/input";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@foldrun/ui/react/dialog";
import { runBodyOf, runPageOf, sameHosts } from "@/components/run-button-model";

// Run trigger with an optional task prompt — click Run to reveal the task
// input, submit to start. `withTask={false}` keeps the old one-click behavior.
// `dialog` asks for the task in a dialog instead of inline (an agent's row has
// no room for a field). A started run opens its page, so the click is seen.
export function RunButton({
  endpoint,
  tenant,
  label = $t("dashboard.run-button.run"),
  withTask = true,
  dialog = false,
}: {
  endpoint: string;
  tenant: string;
  label?: string;
  withTask?: boolean;
  dialog?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState("");
  // A test run: every step runs, nothing outward happens, state/ is left
  // alone. Off by default and reset after each start, so a live run is
  // always a deliberate choice of the moment, never a remembered one.
  const [testRun, setTestRun] = useState(false);
  // FOL-703: in the dialog (an agent's run), hold the run to these hosts.
  // On with an empty box: no host. Reset after each start, as the test box is.
  const [holdHosts, setHoldHosts] = useState(false);
  const [hosts, setHosts] = useState("");
  // The run just started, until its page opens: the button stays down, so a
  // second click cannot start a second run.
  const [started, setStarted] = useState<string | null>(null);
  // A viewer sees the button and cannot press it, with the reason on hover —
  // hiding it would make the page look like running is not a thing here.
  const mayRun = useCan("run:start");

  // A refusal, said where the click happened. The button used to ignore the
  // response entirely, so a run refused for an empty balance, a monthly cap,
  // a suspended account or a quarantined flow looked exactly like a run
  // that started — the page refreshed and nothing appeared. Money refusals
  // carry the one link that fixes them.
  const supply = useRunSupply();
  const [refused, setRefused] = useState<Refusal | null>(null);

  const start = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify(runBodyOf(task, testRun, dialog && holdHosts ? hosts : undefined)),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setRefused(refusalOf({ status: res.status, text: body.error, tenant, supply }));
        return;
      }
      const answer = (await res.json().catch(() => ({}))) as { runId?: string; allowedHosts?: unknown };
      // FOL-703: a held start must come back held. An older copy of the API
      // in a rollout may take it and ignore the list: that run is stopped,
      // and a stop that is not confirmed says so with the run to open.
      if (dialog && holdHosts) {
        if (!answer.runId) {
          setRefused({ text: $t("dashboard.run-button.heldRunUnconfirmed") });
          return;
        }
        if (!sameHosts(answer.allowedHosts, runBodyOf(task, testRun, hosts).allowedHosts ?? [])) {
          const stopped = await fetch(`${endpoint.replace(/\/agents\/[^/]+\/run$/, "")}/runs/${encodeURIComponent(answer.runId)}/stop`, { method: "POST", headers: { "x-foldrun-organization": tenant } })
            .then((r) => r.ok)
            .catch(() => false);
          const page = runPageOf(endpoint, answer.runId, tenant);
          setRefused(stopped ? { text: $t("dashboard.run-button.heldRunUnheld") } : { text: $t("dashboard.run-button.heldRunNotStopped"), ...(page ? { fix: { label: $t("dashboard.run-button.openRun"), href: page } } : {}) });
          return;
        }
      }
      setOpen(false);
      setTask("");
      setTestRun(false);
      setHoldHosts(false);
      setHosts("");
      const page = runPageOf(endpoint, answer.runId, tenant);
      if (page) {
        setStarted(answer.runId as string);
        router.push(page);
        return;
      }
      router.refresh();
    } catch {
      setRefused(refusalOf({ status: 0, tenant, supply }));
    } finally {
      setBusy(false);
    }
  };

  const refusal = refused && (
    <span role="alert" className="ms-2 inline-flex flex-wrap items-center gap-2 text-xs text-red-600">
      <span>{refused.text}</span>
      {refused.fix && (
        <a href={refused.fix.href} className="rounded border border-red-200 bg-red-50 px-2 py-0.5 font-medium hover:bg-red-100">
          {refused.fix.label}
        </a>
      )}
      <button type="button" onClick={() => setRefused(null)} aria-label={$t("dashboard.run-button.dismiss")} className="opacity-60 hover:opacity-100">
        ✕
      </button>
    </span>
  );

  if (withTask && dialog) {
    return (
      <span className="inline-flex flex-wrap items-center">
        <Tooltip label={mayRun ? undefined : $t("dashboard.run-button.yourRoleIsViewerRunningNeeds")}>
          <span className="inline-flex">
            <button disabled={!mayRun || busy || started !== null} onClick={() => setOpen(true)} className={buttonVariants({ variant: "secondary", size: "md" })}>
              {started ? $t("dashboard.run-button.runStarted") : label}
            </button>
          </span>
        </Tooltip>
        <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
          <DialogContent size="md">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void start();
              }}
            >
              <DialogHeader>
                <DialogTitle>{$t("dashboard.run-button.runWith")}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                <Textarea autoFocus rows={4} value={task} onChange={(e) => setTask(e.target.value)} placeholder={$t("dashboard.run-button.taskForThisRunOptional")} />
                <Tooltip label={$t("dashboard.run-button.everyStepRunsSendsAreRefused")}>
                  <label className="mt-3 flex items-center gap-1.5 text-xs text-fg-tertiary">
                    {$rich("dashboard.run-button.testRun", { checkbox: $el(<Checkbox checked={testRun} onCheckedChange={(checked: boolean) => setTestRun(checked)} />) })}
                  </label>
                </Tooltip>
                <label className="mt-3 flex items-center gap-1.5 text-xs text-fg-tertiary">
                  <Checkbox checked={holdHosts} onCheckedChange={(c: boolean) => setHoldHosts(c === true)} />
                  {$t("components.flow-run-with.holdToHosts")}
                </label>
                {holdHosts && (
                  <>
                    <Input
                      value={hosts}
                      onChange={(e) => setHosts(e.target.value)}
                      placeholder={$t("components.flow-run-with.hostsPlaceholder")}
                      aria-label={$t("components.flow-run-with.allowedHosts")}
                      className="mt-1 w-full font-mono text-xs"
                    />
                    <p className="mt-1 text-[11px] text-fg-subtle">{$t("components.flow-run-with.holdToHostsHelp")}</p>
                  </>
                )}
                {refusal && <div className="mt-3">{refusal}</div>}
              </DialogBody>
              <DialogFooter>
                <button type="button" disabled={busy} onClick={() => setOpen(false)} className={buttonVariants({ variant: "ghost", size: "md" })}>
                  {$t("dashboard.run-button.cancel")}
                </button>
                <button disabled={busy} className={buttonVariants({ variant: "primary", size: "md" })}>
                  {busy ? $t("dashboard.run-button.starting") : testRun ? $t("dashboard.run-button.startTest") : $t("dashboard.run-button.start")}
                </button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </span>
    );
  }

  if (withTask && open) {
    return (
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <Input
          autoFocus
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder={$t("dashboard.run-button.taskForThisRunOptional")}
          className="w-56"
        />
        <Tooltip label={$t("dashboard.run-button.everyStepRunsSendsAreRefused")}>
          <label className="flex items-center gap-1.5 text-xs text-fg-tertiary">
            {$rich("dashboard.run-button.testRun", { checkbox: $el(<Checkbox checked={testRun} onCheckedChange={(checked: boolean) => setTestRun(checked)} />) })}
          </label>
        </Tooltip>
        <button disabled={busy} className={buttonVariants({ variant: "primary", size: "md" })}>
          {busy ? $t("dashboard.run-button.starting") : testRun ? $t("dashboard.run-button.startTest") : $t("dashboard.run-button.start")}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={buttonVariants({ variant: "ghost", size: "md" })}>
          {$t("dashboard.run-button.cancel")}
        </button>
        {refusal}
      </form>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center">
      <Tooltip label={mayRun ? undefined : $t("dashboard.run-button.yourRoleIsViewerRunningNeeds")}>
        <span className="inline-flex">
          <button
            disabled={!mayRun || busy || started !== null}
            onClick={() => (withTask ? setOpen(true) : void start())}
            className={buttonVariants({ variant: "secondary", size: "md" })}
          >
            {busy ? $t("dashboard.run-button.starting") : started ? $t("dashboard.run-button.runStarted") : label}
          </button>
        </span>
      </Tooltip>
      {refusal}
    </span>
  );
}

export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}
