"use client";

// One agent's part of a run, opened from its status on the spine:
// "2 · writer — Failed", what it was given and what it answered, and the
// way to the whole trail on Runs. An agent that ran once per item names the
// item before its payload. The record is read when the drawer opens.

import { $t } from "@/i18n";
import { useEffect, useState } from "react";
import { Link } from "@foldrun/ui/react/link";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@foldrun/ui/react/dialog";
import { Segmented } from "@foldrun/ui/react/segmented";
import { labelOf, STEP_STATUS_LABEL } from "@/components/value-labels";
import { fmtDur } from "@/components/run-timeline-model";
import type { StepRunView } from "@/components/flow-canvas-model";

interface Rec {
  agent: string;
  group: number;
  status: string;
  instruction?: string;
  result?: string | null;
  conclusion?: string | null;
  item?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  events?: { type: string; text?: string }[];
}

/** The template a fan-out item belongs to: the nearest record before it of
 *  the same agent and group with no item, else the next one (older records). */
function templateOf(records: Rec[], j: number): number {
  const r = records[j];
  const same = (k: number) => !records[k].item && records[k].agent === r.agent && records[k].group === r.group;
  for (let k = j - 1; k >= 0; k--) if (same(k)) return k;
  for (let k = j + 1; k < records.length; k++) if (same(k)) return k;
  return -1;
}

/** Why it failed: its own error, else the last error its trail recorded. */
function failureOf(r: Rec | null): string | null {
  if (!r || r.status !== "failed") return null;
  if (r.error) return r.error;
  const last = [...(r.events ?? [])].reverse().find((e) => e.type === "error" && e.text);
  return last?.text ?? null;
}

export function RunDrawer({
  open,
  onOpenChange,
  workspace,
  tenant,
  runId,
  title,
  view,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  workspace: string;
  tenant: string;
  runId: string;
  /** "2 · writer — Failed". */
  title: string;
  view: StepRunView;
}) {
  const [records, setRecords] = useState<Rec[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [item, setItem] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    fetch(`/v1/projects/${workspace}/runs/${runId}`, { headers: { "x-foldrun-organization": tenant } })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { steps?: Rec[]; error?: string };
        if (!res.ok) throw new Error(body.error ?? String(res.status));
        if (live) setRecords(body.steps ?? []);
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [open, workspace, tenant, runId]);

  const own = records?.[view.runStep - 1] ?? null;
  // A fan-out: its instances, the records of the same agent and group with an item.
  // Its own, not another `each:` of the same agent in the same group: the
  // runner splices a template's items in right after it (as runStepsToNodes reads them).
  const instances = own && records ? records.filter((r, j) => !!r.item && templateOf(records, j) === view.runStep - 1) : [];
  const shown = instances.length ? instances[Math.min(item, instances.length - 1)] : own;
  const output = shown ? (shown.conclusion ?? shown.result ?? null) : null;
  const span = shown?.startedAt && shown.finishedAt ? Date.parse(shown.finishedAt) - Date.parse(shown.startedAt) : null;
  const q = tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : "";
  const notRecorded = <p className="text-sm text-fg-muted">{$t("workspace.flows-run-drawer.notRecorded")}</p>;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="end" className="w-[min(32rem,100vw)] overflow-y-auto p-6">
        <SheetTitle className="text-base font-semibold">{title}</SheetTitle>
        <SheetDescription>{span != null ? $t("workspace.flows-run-drawer.took", { time: fmtDur(span) }) : $t("workspace.flows-run-drawer.fromRun", { id: runId })}</SheetDescription>
        {error && (
          <p role="alert" className="mt-4 text-sm font-medium text-danger">
            {error}
          </p>
        )}
        {!records && !error && <p className="mt-4 text-sm text-fg-muted">{$t("workspace.flows-run-drawer.loading")}</p>}
        {records && (
          <div className="mt-5 space-y-5">
            {instances.length > 0 && (
              <Segmented
                size="sm"
                label={$t("workspace.flows-run-drawer.item")}
                value={String(Math.min(item, instances.length - 1))}
                onChange={(k) => setItem(Number(k))}
                items={instances.map((r, i) => ({ key: String(i), label: $t("workspace.flows-run-drawer.itemN", { n: i + 1, status: labelOf(STEP_STATUS_LABEL, r.status) }), title: r.item }))}
              />
            )}
            {instances.length > 0 && shown?.item && (
              <p className="text-sm text-fg-secondary">
                {$t("workspace.flows-run-drawer.forItem")} <span className="font-mono" dir="ltr">{shown.item}</span>
              </p>
            )}
            <section>
              <h3 className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-run-drawer.input")}</h3>
              {shown?.instruction ? <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-3 text-sm leading-[21px] text-fg">{shown.instruction}</pre> : notRecorded}
            </section>
            {failureOf(shown) && (
              <section>
                <h3 className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-run-drawer.whyFailed")}</h3>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-danger-line p-3 text-sm leading-[21px] text-danger">{failureOf(shown)}</pre>
              </section>
            )}
            <section>
              <h3 className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-run-drawer.output")}</h3>
              {output ? <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-3 text-sm leading-[21px] text-fg">{output}</pre> : notRecorded}
            </section>
            <Link href={`/dashboard/${workspace}/runs/${runId}${q}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              {$t("workspace.flows-run-drawer.openInRuns")}
            </Link>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
