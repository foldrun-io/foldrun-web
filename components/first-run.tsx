"use client";

// The welcome flow's First run: one big Run it, the run's steps moving
// inline while it goes, and a clear ending — it finished (open the run), it
// waits for you (open it to approve), or it stopped (the reason, the
// Doctor, run it again). The run is followed over the same stream the flow
// canvas reads (use-run-overlay.ts: GET runs/<id>/stream); the reason a run
// failed is the server's (runFailure), handed in after the stream's `done`
// refreshes the page.

import { $t } from "@/i18n";
import Link from "@foldrun/ui/react/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, Hand, Play, RotateCcw, Stethoscope, TriangleAlert, Workflow } from "lucide-react";
import { useRunOverlay } from "@/app/dashboard/[workspace]/flows/use-run-overlay";
import type { RunLite, RunStepLite } from "@/components/flow-canvas-model";
import { outcomeOf, type Outcome } from "@/components/outcome-model";
import { useCan, needs } from "@/components/role";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { useRunSupply } from "@/components/run-supply";
import { openAssistant } from "@/components/assistant";
import { issueDoctor } from "@/lib/issues";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Status, StatusDot } from "@/components/status";
import { cn } from "@foldrun/ui/react/cn";
import { Callout, IconBox } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";

export interface FirstRunTarget {
  workspace: string;
  flow: string;
  /** The flow's steps (agent, parallel group), drawn before any run. */
  steps: { agent: string; group: number }[];
  /** Its newest run, as the server last saw it. */
  latest: { lite: RunLite; outcome: Outcome; failure: { agent: string; reason: string } | null } | null;
}

const STEP_OUTCOME: Record<string, Outcome> = { pending: "queued", skipped: "quiet", completed: "done", expanded: "done" };
const stepOutcome = (status: string): Outcome => STEP_OUTCOME[status] ?? outcomeOf(status, null);

export function FirstRun({ tenant, target, noModel, needsPlan = false, modelHref, onContinue }: { tenant: string; target: FirstRunTarget; noModel: boolean; /** Own keys are off: the account needs a plan, not a key. */ needsPlan?: boolean; modelHref: string | null; onContinue: () => void }) {
  const router = useRouter();
  const mayRun = useCan("run:start");
  const [runId, setRunId] = useState<string | null>(target.latest?.lite.id ?? null);
  const [busy, setBusy] = useState(false);
  const supply = useRunSupply();
  const [refused, setRefused] = useState<Refusal | null>(null);
  const known = target.latest && target.latest.lite.id === runId ? target.latest.lite : null;
  const { run } = useRunOverlay(target.workspace, tenant, runId, known);
  const q = tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : "";
  const runHref = runId ? `/dashboard/${encodeURIComponent(target.workspace)}/runs/${runId}${q}` : null;

  const start = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const res = await fetch(`/v1/workspaces/${encodeURIComponent(target.workspace)}/flows/${encodeURIComponent(target.flow)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-tenant": tenant, "idempotency-key": crypto.randomUUID() },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      // overlap: skip answers 409 with the live run's id — follow that one.
      if (body.runId) setRunId(body.runId);
      else setRefused(refusalOf({ status: res.status, text: body.error, tenant, supply }));
      router.refresh();
    } catch (err) {
      setRefused(refusalOf({ status: 0, tenant, supply }));
    } finally {
      setBusy(false);
    }
  };

  const status = run?.status ?? null;
  const outcome: Outcome | null = status ? (status === "completed" && known ? target.latest!.outcome : outcomeOf(status, null)) : null;
  const finished = status === "completed" || status === "failed";
  const failed = status === "failed";
  const failure = failed && known ? target.latest!.failure : null;
  const steps: RunStepLite[] = run?.steps ?? target.steps.map((s) => ({ ...s, status: "pending", costUsd: null }));
  const at = steps.findIndex((s) => s.status === "running" || s.status === "awaiting-approval");
  const doctor = runId ? issueDoctor({ kind: "failed", runs: [{ workspace: target.workspace, id: runId, at: "" }] }) : null;

  return (
    <div className="space-y-5">
      {noModel && !finished && (
        <Callout
          tone="warning"
          icon={<TriangleAlert />}
          actions={
            modelHref && (
              <Link href={modelHref} className="font-medium underline underline-offset-2">
                {needsPlan ? $t("components.first-run.getAPlan") : $t("components.first-run.addAKey")}
              </Link>
            )
          }
        >
          {needsPlan ? $t("components.first-run.thisAccountHasNoPlan") : $t("components.first-run.thisAccountHasNoModelKey")}
        </Callout>
      )}

      <section className="overflow-hidden rounded-lg border border-line bg-surface" aria-label={$t("components.first-run.firstRun")}>
        <div className="flex flex-wrap items-center gap-3 p-5">
          <IconBox>
            <Workflow />
          </IconBox>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-fg">{target.flow}</p>
            <p className="truncate text-sm text-fg-muted">
              {$t("components.first-run.step", { workspace: target.workspace, length: steps.length })}
            </p>
          </div>
          {outcome && <Status outcome={outcome} />}
          {!run && (
            <Tooltip label={mayRun ? undefined : needs("run:start")}>
              <span className="inline-flex max-sm:w-full">
                <Button variant="primary" size="lg" disabled={!mayRun || busy} onClick={() => void start()} className="max-sm:w-full">
                  <Play aria-hidden />
                  {busy ? $t("components.first-run.starting") : $t("components.first-run.runIt")}
                </Button>
              </span>
            </Tooltip>
          )}
        </div>

        <ol className="border-t border-line">
          {steps.map((s, i) => (
            <li key={`${i}-${s.agent}-${s.item ?? ""}`} className={cn("flex min-w-0 items-center gap-3 px-5 py-2.5 text-sm", i % 2 === 1 && "bg-sunken/60")}>
              <span className="w-5 shrink-0 text-end text-xs tabular-nums text-fg-subtle">{s.group}</span>
              <StatusDot outcome={stepOutcome(s.status)} label={s.status} />
              <span className={cn("min-w-0 flex-1 truncate", i === at ? "font-medium text-fg" : "text-fg-secondary")}>{s.agent}</span>
              <span className="shrink-0 text-xs text-fg-muted">{run ? s.status.replace("awaiting-approval", $t("components.first-run.waitingForYou")) : ""}</span>
            </li>
          ))}
        </ol>

      </section>

      {refused && (
        <Callout
          tone="danger"
          icon={<TriangleAlert />}
          actions={
            <>
              {refused.fix && (
                <Link href={refused.fix.href} className={buttonVariants({ size: "sm" })}>
                  {refused.fix.label}
                </Link>
              )}
              <Button size="sm" onClick={() => setRefused(null)}>
                {$t("components.first-run.dismiss")}
              </Button>
            </>
          }
        >
          {refused.text}
        </Callout>
      )}

      {status === "awaiting-approval" && runHref && (
        <Callout
          size="lg"
          tone="neutral"
          icon={<Hand />}
          title={$t("components.first-run.itIsWaitingForYou")}
          actions={
            <Link href={runHref} className={buttonVariants({ variant: "primary", size: "md" })}>
              {$t("components.first-run.openTheRun")}
            </Link>
          }
        >
          {$t("components.first-run.theFlowStopsAtAnApproval")}
        </Callout>
      )}

      {status === "completed" && runHref && (
        <Callout
          size="lg"
          tone="success"
          icon={<CircleCheck />}
          title={$t("components.first-run.yourFirstRunFinished")}
          actions={
            <>
              <Link href={runHref} className={buttonVariants({ variant: "primary", size: "md" })}>
                {$t("components.first-run.openTheRun")}
              </Link>
              <Button size="md" onClick={onContinue}>
                {$t("components.first-run.whatNext")}
              </Button>
            </>
          }
        >
          {$t("components.first-run.everyStepRanEndToEnd")}
        </Callout>
      )}

      {failed && runHref && (
        <Callout
          size="lg"
          tone="danger"
          icon={<TriangleAlert />}
          title={$t("components.first-run.theRunStopped")}
          actions={
            <>
              {noModel && modelHref && (
                <Link href={modelHref} className={buttonVariants({ variant: "primary", size: "md" })}>
                  {needsPlan ? $t("components.first-run.getAPlan") : $t("components.first-run.addAModelKey")}
                </Link>
              )}
              {doctor && (
                <Button variant={noModel && modelHref ? "secondary" : "primary"} size="md" onClick={() => openAssistant(doctor.prompt, doctor.workspace)}>
                  <Stethoscope aria-hidden />
                  {$t("components.first-run.askTheDoctor")}
                </Button>
              )}
              <Link href={runHref} className={buttonVariants({ size: "md" })}>
                {$t("components.first-run.openTheRun")}
              </Link>
              <Button size="md" variant="ghost" disabled={!mayRun || busy} onClick={() => void start()}>
                <RotateCcw aria-hidden />
                {$t("components.first-run.runAgain")}
              </Button>
            </>
          }
        >
          {failure ? (
            <>
              <span className="font-medium text-fg">{failure.agent}</span>: {failure.reason}
            </>
          ) : (
            $t("components.first-run.aStepFailedTheRunPage")
          )}
        </Callout>
      )}
    </div>
  );
}
