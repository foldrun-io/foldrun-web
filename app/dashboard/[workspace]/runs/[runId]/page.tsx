import { freshenDashboardProject } from "@/server/fresh";
// One run, on a page of its own. Everything about it, in the order a person
// asks: what was this and how did it end; if it went wrong, where and what to
// do next (rerun, approve, answer, the doctor); how this flow has been doing;
// then the run itself — timeline, trace, steps, the browser. Older and newer
// runs are an arrow key away.
//
// UI refactor (Nov 2026): the header, the callout and the facts are drawn by
// LiveRun from the stream, so the outcome and the actions change the moment
// the run does; this page hands it what only the server knows.

import { $el, $rich, $t, digits } from "@/i18n";
import { runFor } from "@/server/run-links";
import Link from "@foldrun/ui/react/link";
import fs from "node:fs";
import { notFound } from "next/navigation";
import { workspaceDir, listRuns, readRun, runCost, runTokens, measuredHitRate, runDisplayStatus, runFailure, runVerdict } from "@/lib/store";
import { LiveRun } from "../../live-run";
import { listRunOutputs } from "@/lib/run-outputs";
import { opsError } from "@/lib/ops-log";
import { OUTCOME, outcomeOf, tally } from "@/components/outcome-model";
import { Status } from "@/components/status";
import { runHref } from "@/components/run-href";
import { runLite } from "@/server/run-lite";
import { runCharges, runCharge, runSettled } from "@/server/run-charges";
import { moneyAt, costAt } from "@/components/money";
import { creditsRate } from "@/lib/run-budget";
import { RunPageKeys } from "@/components/run-page-nav";
import { LocalTime } from "@/components/local-time";
import { fmtSpan } from "@/components/mission-model";
import { fmtTokenDetail, fmtTokenLine } from "@/components/step-io-model";
import { Page, IconBox, Fact, Tag, Panel } from "@foldrun/ui/react/page";
import { buttonVariants } from "@foldrun/ui/react/button";
import { cn } from "@foldrun/ui/react/cn";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Bot, ChevronLeft, ChevronRight, FlaskConical, Workflow } from "lucide-react";
import { gradesOfRun } from "@/lib/grades";
import { WithEmails } from "@/components/email";
import { anchorId } from "@/components/collapse-model";
import { listApiKeys } from "@/server/auth";
import { a2aKeyLabels, a2aRunLabel } from "@/components/a2a-model";
import { conversationNote } from "@/components/conversation-model";
import { fileSize } from "@/components/run-inputs-model";
import { RUN_INPUTS_PREFIX } from "@/lib/storage";

import { requestLocale } from "@/server/locale";
import { can } from "@/platform/permissions";
import { viewerEmail, viewerRole } from "@/server/users";
export const dynamic = "force-dynamic";

export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspace: string; runId: string }>;
  searchParams: Promise<{ tenant?: string }>;
}) {
  await requestLocale();
  const { workspace, runId } = await params;
  const { tenant: requestedTenant } = await searchParams;
  const tenant = await freshenDashboardProject(workspace, requestedTenant);
  if (!fs.existsSync(workspaceDir(tenant, workspace))) notFound();
  const stored = readRun(tenant, workspace, runId);
  if (!stored) notFound();
  const role = await viewerRole();
  const viewer = await viewerEmail();
  const run = runFor(stored, { role: role ?? (process.env.FOLDRUN_DEV_NO_AUTH === "1" ? "owner" : "viewer") });
  // A shared-agent turn's trail is an admin's (FOL-550): every member reads its prompt and answer on the Runs page.
  if (run.context?.shared === true) {
    if (!role || !can(role, "project:manage")) notFound();
  }

  const qs = tenant !== "default" ? `?tenant=${tenant}` : "";
  const all = listRuns(tenant, workspace); // newest first
  const at = all.findIndex((r) => r.id === run.id);
  const newer = at > 0 ? all[at - 1] : null;
  const older = at >= 0 && at < all.length - 1 ? all[at + 1] : null;
  // With this run's own calls at the door (FOL-660): its estimate counts every
  // call as it ends; the history strip's summaries stay on their own figures.
  const charges = await runCharges(stored.billingOrigin ?? tenant, { calls: [run] });
  const same = all.filter((r) => r.flow === run.flow).slice(0, 40).reverse().map((r) => runLite({ ...r, workspace }, charges));

  // A run an outside agent started: "A2A · <key label>" (1 Nov 2026).
  const a2aLabel = run.a2a || run.trigger === "a2a" ? a2aRunLabel(run, a2aKeyLabels(await listApiKeys(tenant))) : null;
  const status = runDisplayStatus(run);
  const verdict = run.status === "completed" ? runVerdict(run) : null;
  const outcome = outcomeOf(status, verdict);
  const failure = runFailure(run);
  const cost = runCost(run);
  const tokens = runTokens(run);
  const what = run.flow.startsWith("adhoc:") ? run.flow.slice(6) : run.flow.startsWith("eval:") ? run.flow.slice(5) : run.flow;
  const kind = run.flow.startsWith("adhoc:") ? "agent" : run.flow.startsWith("eval:") ? "eval" : "flow";
  const listHref = `/dashboard/${workspace}/runs${qs}`;
  const olderHref = older ? runHref(workspace, older.id, tenant) : null;
  const newerHref = newer ? runHref(workspace, newer.id, tenant) : null;
  const headline = run.summary?.trim() || null;
  // What the graders (evals with trigger: runs) said about this run.
  let grades: ReturnType<typeof gradesOfRun> = [];
  try {
    grades = gradesOfRun(tenant, workspace, run.id);
  } catch {
    /* a grader that cannot be read grades nothing here */
  }

  const Kind = kind === "agent" ? Bot : kind === "eval" ? FlaskConical : Workflow;
  const charged = runSettled(run, charges);
  const planPaid = charged ? charges.covered.get(run.id) ?? 0 : 0;
  const tokenLine = fmtTokenLine(tokens, measuredHitRate(run.steps.map((s) => s.tokens)));
  const navButton = (href: string | null, label: string, Icon: typeof ChevronLeft, keyHint: string) =>
    href ? (
      <Tooltip label={`${label} (${keyHint})`}>
        <Link href={href} aria-label={label} className={buttonVariants({ variant: "secondary", size: "icon" })}>
          <Icon aria-hidden />
        </Link>
      </Tooltip>
    ) : (
      <span aria-hidden className={cn(buttonVariants({ variant: "secondary", size: "icon" }), "pointer-events-none opacity-40")}>
        <Icon />
      </span>
    );

  // How this flow has been doing: its recent runs, this one ringed — a fact
  // beside the others, not a section of its own.
  const history =
    same.length > 1 ? (
      <span className="flex flex-wrap items-center gap-[3px] py-0.5">
        {same.map((r) => (
          <Tooltip
            key={r.id}
            label={
              <>
                {$t("workspace.runs-runId-page.utc", { hint: OUTCOME[r.outcome].hint, replace: r.startedAt.slice(0, 16).replace("T", " ") })}
                {r.headline ? <><br />{r.headline}</> : null}
              </>
            }
          >
            <Link
              href={runHref(workspace, r.id, tenant)}
              aria-label={$t("workspace.runs-runId-page.utc2", { hint: String(OUTCOME[r.outcome].hint), v1: String(r.startedAt.slice(0, 16).replace("T", " ")) })}
              className={cn(
                "h-4 w-2.5 rounded-[2px] transition-transform",
                OUTCOME[r.outcome].cell,
                r.id === run.id ? "ring-2 ring-fg ring-offset-1 ring-offset-surface" : "hover:scale-y-125",
              )}
            />
          </Tooltip>
        ))}
      </span>
    ) : null;
  // The shared completion rate (core outcome.ts).
  const sameTally = tally(same.map((r) => r.outcome));

  // What the graders (evals with trigger: runs) said about this run: one
  // line per grader, the first check that did not pass when one did not.
  // FOL-163: the files the run was handed, each linked to the copy held for
  // it — what it read, whatever the storage file is now.
  const inputsPanel = run.inputs?.length ? (
    <Panel title={$t("workspace.runs-runId-page.inputs", { length: run.inputs.length })} flush>
      <ul className="divide-y divide-line">
        {run.inputs.map((f) => (
          <li key={f.path} className="flex items-baseline gap-2 px-4 py-2 text-[13px]">
            <Link
              href={`/v1/projects/${encodeURIComponent(workspace)}/storage/download?path=${encodeURIComponent(`${RUN_INPUTS_PREFIX}${run.id}/${f.path}`)}${tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}`}
              className="min-w-0 flex-1 truncate font-mono text-fg hover:underline"
            >
              {f.path}
            </Link>
            <span className="shrink-0 text-xs text-fg-subtle">{f.mime}</span>
            <span className="shrink-0 tabular-nums text-xs text-fg-subtle">{fileSize(f.size)}</span>
          </li>
        ))}
      </ul>
      <p className="px-4 pb-3 text-[11px] text-fg-subtle">{$t("workspace.runs-runId-page.asTheyWereWhenTheRun")}</p>
    </Panel>
  ) : null;
  const gradesPanel =
    grades.length > 0 ? (
      <Panel title={$t("workspace.runs-runId-page.graded")} flush>
        <ul className="divide-y divide-line">
          {grades.map((g) => {
            const miss = g.checks.find((c) => !c.passed);
            const why = miss ? (miss.error ?? miss.assertions.find((a) => !a.passed)?.detail ?? "") : "";
            return (
              <li key={g.eval} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 py-3 text-[13px]">
                <Status outcome={g.status === "pass" ? "good" : g.status === "fail" ? "failed" : "queued"} label={g.status === "pass" ? "pass" : g.status === "fail" ? "fail" : $t("workspace.runs-runId-page.notDecided")} />
                <Link href={`/dashboard/${workspace}/evals${qs}#${anchorId("eval", g.eval)}`} className="font-medium text-fg hover:underline">
                  {g.eval}
                </Link>
                {miss && (
                  <span className="text-fg-secondary">
                    <WithEmails text={`${miss.name}: ${why}`} />
                  </span>
                )}
                <span className="basis-full text-xs text-fg-muted">
                  {g.by === "sample" ? $t("workspace.runs-runId-page.sampled") : <>{$rich("workspace.runs-runId-page.askedBy", { withEmails: $el(<WithEmails text={g.by} />) })}</>}{" "}{$t("workspace.runs-runId-page.utc3", { replace: g.at.slice(0, 16).replace("T", " ") })}
                </span>
              </li>
            );
          })}
        </ul>
      </Panel>
    ) : null;

  return (
    <Page width="wide" className="pb-12">
      <RunPageKeys older={olderHref} newer={newerHref} list={listHref} />
      <LiveRun
        key={run.id}
        compactHeader
        workspace={workspace}
        tenant={tenant}
        initial={run}
        stepMoney={charges.stepsOf(run)}
        creditsPerUsd={creditsRate()}
        startedByViewer={!!run.startedBy && run.startedBy === viewer}
        outputs={await listRunOutputs(tenant, workspace, run.id).catch((err) => {
          // Storage that cannot be read must not take the run page with it: the trace is still here.
          opsError("run_outputs.list_failed", err, { tenant, workspace, run: run.id });
          return [];
        })}
        page={{
          back: { href: listHref, label: $t("workspace.runs-runId-page.runs") },
          icon: (
            <IconBox className="size-10">
              <Kind />
            </IconBox>
          ),
          title: what,
          tags: a2aLabel ? (
            <Tooltip label={$t("workspace.runs-runId-page.startedByAnOutsideAgentOver")}>
              <span>
                <Tag>{a2aLabel}</Tag>
              </span>
            </Tooltip>
          ) : undefined,
          // What it concluded, when the callout below does not already say.
          description: headline && !failure && outcome !== "blocked" && outcome !== "bad" ? <span className="line-clamp-3 break-words">{headline}</span> : undefined,
          meta: (
            <>
              <Fact label={kind === "agent" ? $t("workspace.runs-runId-page.agentRun") : kind === "eval" ? $t("workspace.runs-runId-page.evalRun") : $t("workspace.runs-runId-page.flowRun")}>
                <span className="font-mono">{run.id}</span>
              </Fact>
              {run.revision && (
                <Tooltip label={$t("workspace.runs-runId-page.deployedCommitTheFilesThisRun", { revision: String(run.revision) })}>
                  <span>
                    <Fact label={$t("workspace.runs-runId-page.ranOn")}>
                      <span className="font-mono">{run.revision.slice(0, 7)}</span>
                    </Fact>
                  </span>
                </Tooltip>
              )}
              {run.context && (
                <Tooltip label={conversationNote(run)}>
                  <span>
                    <Fact label={$t("workspace.runs-runId-page.conversation")}>
                      <Link href={`/dashboard/${encodeURIComponent(workspace)}/runs?tenant=${encodeURIComponent(tenant)}&context=${encodeURIComponent(run.context.id)}`} className="font-mono">
                        {run.context.id.length > 32 ? `${run.context.id.slice(0, 31)}…` : run.context.id}
                      </Link>
                    </Fact>
                  </span>
                </Tooltip>
              )}
              {run.sessionMessages && run.sessionMessages.length > 0 && (
                <Tooltip
                  label={
                    <WithEmails
                      text={$t("workspace.runs-runId-page.sessionMessagesNote", {
                        list: run.sessionMessages.map((m) => `${m.from}: ${m.text.length > 120 ? `${m.text.slice(0, 119)}…` : m.text}`).join(" · "),
                      })}
                    />
                  }
                >
                  {/* Focusable: the messages are only in the tooltip, so a keyboard must reach it. */}
                  <span tabIndex={0} className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                    <Fact label={$t("workspace.runs-runId-page.sessionMessages")}>{digits(run.sessionMessages.length)}</Fact>
                  </span>
                </Tooltip>
              )}
              {run.customer && (
                <Tooltip label={$t("workspace.runs-runId-page.whichOfYourOwnUsersThis")}>
                  <span>
                    <Fact label={$t("workspace.runs-runId-page.customer")}>
                      <Link href={`/dashboard/${encodeURIComponent(workspace)}/runs?tenant=${encodeURIComponent(tenant)}&customer=${encodeURIComponent(run.customer)}`} className="font-mono">
                        <WithEmails text={run.customer.length > 32 ? `${run.customer.slice(0, 31)}…` : run.customer} />
                      </Link>
                    </Fact>
                  </span>
                </Tooltip>
              )}
              {run.allowedHosts && (
                <Tooltip label={$t("workspace.runs-runId-page.allowedHostsHelp")}>
                  <span>
                    <Fact label={$t("workspace.runs-runId-page.allowedHosts")}>
                      <span className="font-mono">{run.allowedHosts.length ? run.allowedHosts.join(", ") : $t("workspace.runs-runId-page.noHosts")}</span>
                    </Fact>
                  </span>
                </Tooltip>
              )}
              {run.drivenAt && (
                <Tooltip label={$t("workspace.runs-runId-page.fromTheRunBeingCreatedTo")}>
                  <span>
                    <Fact label={$t("workspace.runs-runId-page.queued")}>{fmtSpan(Math.max(0, Date.parse(run.drivenAt) - Date.parse(run.startedAt)))}</Fact>
                  </span>
                </Tooltip>
              )}
              <span className="hidden text-xs text-fg-subtle lg:inline">
                {$rich("workspace.runs-runId-page.olderAndNewerRunsUThe", { kbd: (chunks) => <kbd className="rounded border border-line px-1 font-mono">{chunks}</kbd> })}
              </span>
            </>
          ),
          nav: (
            <span className="flex items-center gap-1">
              {navButton(olderHref, $t("workspace.runs-runId-page.olderRun"), ChevronLeft, "←")}
              {navButton(newerHref, $t("workspace.runs-runId-page.newerRun"), ChevronRight, "→")}
            </span>
          ),
          facts: [
            { label: $t("workspace.runs-runId-page.started"), // Never cut: the year only when it is not this one, and a narrow column wraps it.
              value: <LocalTime iso={run.startedAt} className="whitespace-normal" options={{ day: "numeric", month: "short", ...(run.startedAt.slice(0, 4) === new Date().toISOString().slice(0, 4) ? {} : { year: "numeric" as const }), hour: "2-digit", minute: "2-digit" }} /> },
            {
              label: charged ? $t("workspace.runs-runId-page.charged") : $t("workspace.runs-runId-page.estCharge"),
              value: (
                <Tooltip label={`${charged ? $t("workspace.runs-runId-page.whatTheLedgerCharged") : $t("workspace.runs-runId-page.listPriceTheRunIsNot")}${planPaid > 0 ? $t("workspace.runs-runId-page.planPaid", { v0: moneyAt(planPaid, creditsRate()) }) : ""}${cost ? $t("workspace.runs-runId-page.tokenCost", { v0: costAt(cost, creditsRate()) }) : ""}`}>
                  <span className="tabular-nums">
                    {runCharge(run, charges) ? moneyAt(runCharge(run, charges), creditsRate()) : "—"}
                  </span>
                </Tooltip>
              ),
            },
            { label: $t("workspace.runs-runId-page.tokens"), value: <Tooltip label={fmtTokenDetail(tokens)}><span className="tabular-nums">{tokenLine ?? "—"}</span></Tooltip> },
            ...(history
              ? [{ label: <>{$t("workspace.runs-runId-page.lastRuns", { length: same.length })}{sameTally.completedPct === null ? "" : $t("workspace.runs-runId-page.completed", { completedPct: sameTally.completedPct })}</>, value: history }]
              : []),
          ],
          failure: failure ? { agent: failure.agent, message: failure.message, fix: failure.fix ?? null, reason: failure.reason } : null,
          extra: inputsPanel || gradesPanel ? (
            <>
              {inputsPanel}
              {gradesPanel}
            </>
          ) : null,
        }}
      />
    </Page>
  );
}
