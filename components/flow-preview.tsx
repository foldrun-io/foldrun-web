"use client";

// Try a flow from the panel, before and after it is set up.
//
// Preview starts it as a test run (sending is held back: core test-mode.ts) and
// shows the text it wrote, right here. The real run is beside it, once what
// it needs is filled in. Both read the run's own record, so a panel opened
// again finds the run that is still going, whoever started it.

import { $t } from "@/i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Circle, LoaderCircle } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Callout } from "@foldrun/ui/react/page";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { cn } from "@foldrun/ui/react/cn";
import { dashboardJson } from "@/components/dashboard-response";
import { moneyAt } from "@/components/money";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { needs, useCan } from "@/components/role";
import { useRunSupply } from "@/components/run-supply";
import { runFromPublic } from "@/server/public-names";
import { afterRefusedRead, finishedText, firstLine, isStarter, newestOf, phases, previewState, sending, takePreview, type Phase, type PreviewRun, type PreviewState } from "@/components/flow-preview-model";

const LIVE_MS = 2_500;
/** The charge is known a minute or more after the end. */
const SETTLE_MS = 15_000;
const SETTLE_TRIES = 20;

export interface FlowTry {
  run: PreviewRun | null;
  state: PreviewState | null;
  /** Which of the two is being started now. */
  starting: "preview" | "real" | null;
  refused: { of: "preview" | "real"; refusal: Refusal } | null;
  start: (of: "preview" | "real") => Promise<void>;
}

/** The flow's newest run, followed while it goes, and a way to start one. */
export function useFlowTry({ tenant, workspace, flow }: { tenant: string; workspace: string; flow: string | null }): FlowTry {
  const supply = useRunSupply();
  const router = useRouter();
  const [followed, setFollowed] = useState<{ flow: string; id: string; of?: "preview" | "real" } | null>(null);
  const [record, setRecord] = useState<PreviewRun | null>(null);
  const [starting, setStarting] = useState<FlowTry["starting"]>(null);
  const [refused, setRefused] = useState<FlowTry["refused"]>(null);
  const id = followed && followed.flow === flow ? followed.id : null;
  const run = record && record.id === id ? record : null;
  const of = followed?.of ?? "preview";

  const start = useCallback(
    async (of: "preview" | "real") => {
      if (!flow) return;
      setStarting(of);
      setRefused(null);
      try {
        const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/flows/${encodeURIComponent(flow)}/run`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify(of === "preview" ? { test: true } : {}),
        });
        const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
        // A flow that is already running answers with that run: follow it.
        if (body.runId) setFollowed({ flow, id: body.runId, of });
        else setRefused({ of, refusal: refusalOf({ status: res.status, text: body.error, tenant, supply }) });
        router.refresh();
      } catch {
        setRefused({ of, refusal: refusalOf({ status: 0, tenant, supply }) });
      } finally {
        setStarting(null);
      }
    },
    [flow, router, supply, tenant, workspace],
  );

  // Opened: start the preview that was asked for ("Create and preview"),
  // else find the run that is going or was last.
  const latestStart = useRef(start);
  useEffect(() => {
    latestStart.current = start;
  }, [start]);
  useEffect(() => {
    if (!flow) return;
    if (takePreview(tenant, workspace, flow)) {
      // After this render: the start sets state, which an effect body must not.
      queueMicrotask(() => void latestStart.current("preview"));
      return;
    }
    let gone = false;
    fetch(`/v1/projects/${encodeURIComponent(workspace)}/runs?limit=100`, { headers: { "x-foldrun-organization": tenant } })
      .then(async (res) => (res.ok ? newestOf(((await dashboardJson(res)) as { runs: { id: string; flow: string }[] }).runs, flow) : null))
      // A run started meanwhile is newer than this list.
      .then((newest) => !gone && newest && setFollowed((f) => (f?.flow === flow ? f : { flow, id: newest })))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [flow, tenant, workspace]);

  useEffect(() => {
    if (!id) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle = 0;
    let over = false;
    const read = async () => {
      let wait: number | null = LIVE_MS;
      try {
        const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/runs/${encodeURIComponent(id)}`, { headers: { "x-foldrun-organization": tenant } });
        if (gone) return;
        if (res.ok) {
          const next = runFromPublic<PreviewRun>(await res.json());
          if (gone) return;
          setRecord(next);
          const state = previewState(next);
          over = state !== "running" && state !== "waiting";
          if (over) {
            wait = next.chargedUsd == null && next.creditsPerUsd && settle++ < SETTLE_TRIES ? SETTLE_MS : null;
          }
        } else {
          const next = afterRefusedRead(res.status, over);
          if (next === "clear") {
            // Deleted, or no longer theirs to read: it cannot stay "running".
            setFollowed(null);
            setRefused({ of, refusal: res.status === 401 ? refusalOf({ status: 401, tenant }) : { text: $t("first-result.preview.unreadable") } });
          }
          if (next !== "again") return;
        }
      } catch {
        // offline for a moment: the run goes on, and so does the reading
      }
      if (!gone && wait !== null) timer = setTimeout(() => void read(), wait);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [id, of, tenant, workspace]);

  return { run, state: run ? previewState(run) : id ? "running" : null, starting, refused, start };
}

export type Blocked = "files" | "values" | "flow" | null;

/** One of the two ways to run it: its button, and its run when that is the
 *  newest. */
export function RunBlock({ of, tried, tenant, workspace, blocked, busy, onAsk }: { of: "preview" | "real"; tried: FlowTry; tenant: string; workspace: string; blocked: Blocked; busy: boolean; onAsk: (runId: string) => void }) {
  const mayRun = useCan("run:start");
  const { run, state, starting, refused } = tried;
  const preview = of === "preview";
  const live = state === "running" || state === "waiting";
  // A run whose record is not read yet belongs to the one just pressed; the
  // preview has the progress to show until the record says otherwise.
  const mine = run ? Boolean(run.test) === preview : preview && live;
  const why = blocked && { files: $t("first-result.preview.filesFirst"), values: $t("first-result.preview.valuesFirst"), flow: $t("first-result.preview.noFlow") }[blocked];
  const label = preview ? (mine && state && !live ? $t("first-result.preview.again") : $t("first-result.preview.start")) : $t("first-result.preview.real");

  // What was pressed sits above the fold of a long panel, its result below.
  const box = useRef<HTMLDivElement | null>(null);
  const shown = mine ? state : null;
  const before = useRef(shown);
  useEffect(() => {
    if (shown !== before.current) box.current?.scrollIntoView({ block: "nearest" });
    before.current = shown;
  }, [shown]);

  return (
    <div ref={box} data-try={of} data-state={shown ?? undefined} className="scroll-my-3 space-y-2">
      <div className="flex items-center gap-3">
        <Tooltip label={mayRun ? undefined : needs("run:start")}>
          <span className="inline-flex shrink-0">
            <Button variant={preview === !(state === "done") ? "primary" : "secondary"} size="md" disabled={!mayRun || Boolean(blocked) || starting !== null || live} onClick={() => void tried.start(of)}>
              {starting === of ? $t("first-result.preview.starting") : label}
            </Button>
          </span>
        </Tooltip>
        <p className="min-w-0 text-xs text-fg-muted">{why ?? (preview ? $t("first-result.preview.hint") : $t("first-result.preview.realHint"))}</p>
      </div>
      {refused?.of === of && (
        <Callout
          size="sm"
          tone="danger"
          role="alert"
          actions={
            refused.refusal.fix && (
              <Link href={refused.refusal.fix.href} className={buttonVariants({ size: "xs" })}>
                {refused.refusal.fix.label}
              </Link>
            )
          }
        >
          {refused.refusal.text}
        </Callout>
      )}
      {mine && state && <Outcome run={run} state={state} preview={preview} busy={busy} onAsk={onAsk} href={run ? `/dashboard/${encodeURIComponent(workspace)}/runs/${run.id}${tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}` : null} />}
    </div>
  );
}

function Outcome({ run, state, preview, busy, onAsk, href }: { run: PreviewRun | null; state: PreviewState; preview: boolean; busy: boolean; onAsk: (runId: string) => void; href: string | null }) {
  const text = run ? finishedText(run) : null;
  const title = {
    running: preview ? $t("first-result.preview.running") : $t("first-result.preview.runningReal"),
    waiting: $t("first-result.preview.waiting"),
    done: preview ? $t("first-result.preview.done") : $t("first-result.preview.doneReal"),
    failed: preview ? $t("first-result.preview.failed") : $t("first-result.preview.failedReal"),
    stopped: $t("first-result.preview.stopped"),
  }[state];
  const over = state !== "running" && state !== "waiting";
  const sent = run && over ? sending(run) : null;
  const words: ReactNode[] = [];
  if (state === "running") words.push($t("first-result.preview.minutes"));
  if (over && preview && run) words.push(isStarter(run) ? $t("first-result.preview.nothingSent") : $t("first-result.preview.heldBack"));
  if (sent) words.push({ all: $t("first-result.preview.sent"), part: $t("first-result.preview.partSent"), none: $t("first-result.preview.notSent") }[sent]);
  if (state === "done" && !text) words.push($t("first-result.preview.noText"));
  // Only what the ledger charged: an estimate is not a cost.
  if (over && run?.chargedUsd && run.creditsPerUsd) words.push($t("first-result.preview.cost", { amount: moneyAt(run.chargedUsd, run.creditsPerUsd, { tenths: true }) }));

  return (
    <div className="space-y-2">
      <Callout
        size="sm"
        role="status"
        tone={state === "done" ? "success" : state === "failed" ? "danger" : "neutral"}
        title={title}
      >
        {state === "failed" && <Why run={run} />}
        {words.length > 0 && <p>{words.map((w, i) => <span key={i}>{i > 0 && " "}{w}</span>)}</p>}
        {state === "running" && <Progress run={run} />}
        {/* Under the words, not beside them: the panel is narrow. */}
        {href && state !== "running" && (
          <div className={cn("mt-2 flex flex-wrap items-center gap-1", state !== "failed" && "-ms-2.5")}>
            {state === "failed" && run && (
              <Button size="xs" disabled={busy} onClick={() => onAsk(run.id)}>
                {$t("first-result.preview.ask")}
              </Button>
            )}
            <Link href={href} className={buttonVariants({ variant: "ghost", size: "xs" })}>
              {$t("first-result.preview.details")}
            </Link>
          </div>
        )}
      </Callout>
      {text && (
        <figure className="overflow-hidden rounded-lg border border-line">
          <figcaption className="border-b border-line-faint bg-sunken px-3 py-1.5 text-xs font-medium text-fg-secondary">{$t("first-result.preview.text")}</figcaption>
          {/* The text's own direction, line by line: a Persian digest in an
              English page, and its links. */}
          <p dir="auto" tabIndex={0} className="max-h-96 overflow-y-auto whitespace-pre-wrap px-3 py-2.5 text-sm leading-relaxed text-fg [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
            {text}
          </p>
        </figure>
      )}
    </div>
  );
}

function Why({ run }: { run: PreviewRun | null }) {
  const kind = run?.failure?.kind ?? "other";
  const known: Record<string, string> = {
    timeout: $t("first-result.why.timeout"),
    network: $t("first-result.why.network"),
    budget: $t("first-result.why.budget"),
    model: $t("first-result.why.model"),
    credential: $t("first-result.why.credential"),
    platform: $t("first-result.why.platform"),
    memory: $t("first-result.why.memory"),
    check: $t("first-result.why.check"),
  };
  // A program's own words are the reason when it is the one that stopped.
  const said = firstLine(run?.failure?.reason);
  if (known[kind]) return <p>{known[kind]}</p>;
  return said ? <p dir="auto" className="[overflow-wrap:anywhere]">{said}</p> : <p>{$t("first-result.why.other")}</p>;
}

function Progress({ run }: { run: PreviewRun | null }) {
  const rows = run ? phases(run) : [];
  const words: Record<Phase, string> = {
    read: $t("first-result.preview.read"),
    write: $t("first-result.preview.write"),
    send: run?.test ? $t("first-result.preview.check") : $t("first-result.preview.send"),
  };
  const ready = rows.some((r) => r.state !== "todo");
  const list: { key: string; label: string; state: "done" | "current" | "todo" }[] = [
    { key: "ready", label: $t("first-result.preview.ready"), state: ready ? "done" : "current" },
    ...rows.map((r) => ({ key: r.phase, label: words[r.phase], state: r.state })),
  ];
  return (
    <ol className="mt-2 space-y-1.5">
      {list.map(({ key, label, state }) => (
        <li key={key} aria-current={state === "current" ? "step" : undefined} className={cn("flex items-center gap-2", state === "current" ? "font-medium text-fg" : state === "todo" ? "text-fg-subtle" : "text-fg-secondary")}>
          {state === "done" ? <Check className="size-3.5 text-success" aria-hidden /> : state === "current" ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Circle className="size-3.5" aria-hidden />}
          <span>{label}</span>
          {state === "done" && <span className="sr-only">{$t("first-result.preview.phaseDone")}</span>}
        </li>
      ))}
    </ol>
  );
}
