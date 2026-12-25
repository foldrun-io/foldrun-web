"use client";

// Live run trace. Seeded with the server-rendered run, then updated over SSE
// — so a running flow paints new events as they happen instead of waiting for
// a 2.5s full-page refresh. No spinner, no flicker, no re-render of the page
// around it.
//
// The stream is the source of truth while the run is live, gates included;
// a page refresh only ever brings the rest of the page (the table, the
// stats, the banner) up to the stream's view, never the other way round.
// The rules — what counts as live, which cards open, which record is newer
// — live in components/live-run-model.ts, where tests can reach them.

import { runCostHere, stepCostHere } from "@/components/step-cost";
import { runFromPublic } from "@/server/public-names";
import { FAILURE_KIND_LABEL, LINK_STATE_LABEL, PLACEMENT_WAIT_LABEL, labelOf } from "@/components/value-labels";
import { attemptFailure, stepFailure } from "@/lib/failure";
import { $el, $rich, $t, digits, figure } from "@/i18n";
import { OperatorPanel } from "@/components/operator-panel";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { announceDecision } from "@/components/pending-approvals";
import type { RunRecord } from "@/lib/store";
import { testEffects, testEffectSummary } from "@/components/test-run-model";

// Mirrored from store.ts#runDisplayStatus: this is a client component, and
// the store reads disk. One line; the queue test pins the original.
const runDisplayStatus = (r: Pick<RunRecord, "status" | "stopRequested">) =>
  r.status === "failed" && r.stopRequested ? "stopped" : r.status;
import { Markdown } from "@/components/markdown";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { useCan } from "@/components/role";
import { useHydrated } from "@/components/browser-value";
import { SmartTextarea } from "@/components/smart-textarea";
import { RunTimeline, traceEvents, stepSpan, fmtDur } from "@/components/run-timeline";
import { stepInputs, stepOutputs, fmtTokens, fmtBytes, fmtCached, fmtTokenDetail, fmtTokenLine, promptCacheNote, type StepRef, deniedPaths } from "@/components/step-io-model";
import { GateActions } from "@/components/gate-actions";
import { isRunTerminal, defaultUnfolded, activeStep, newer, tabTitle, stepWaitsFor, heldByHooks, gateAsks } from "@/components/live-run-model";
import type { RunOutputFile } from "@/lib/store";
import { refusalText } from "@/lib/run-output-refusal";
import { BrowserTheater } from "@/components/run-browser";
import { stepImage, stepHeld, stepCredential, stepStartup, browserPodPanel, stepRefused } from "@/components/step-image-model";
import { RunTree } from "@/components/run-tree";
import { RunCompare } from "@/components/run-compare";
import { TraceView, CloudMarker } from "@/components/trace-view";
import { EventWaitBox } from "@/components/event-wait-box";
import { LocalTime } from "@/components/local-time";
import { AskAiButton } from "@/components/assistant";
import { outcomeOf, type Outcome } from "@/components/outcome-model";
import { PageHeader, SummaryCard, SectionTitle, Tag, EmptyState, Callout } from "@foldrun/ui/react/page";
import { Status, StatusDot } from "@/components/status";
import { Button } from "@foldrun/ui/react/button";
import { Menu, MenuTrigger, MenuContent, MenuItem, MenuSeparator } from "@foldrun/ui/react/menu";
import { Input, Textarea, inputBase } from "@foldrun/ui/react/input";
import { cn } from "@foldrun/ui/react/cn";
import { AlertTriangle, ChevronRight, CircleHelp, Code2, Ellipsis, FlaskConical, Hand, Pencil, RotateCcw, Square, Trash2, Webhook, XCircle } from "lucide-react";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { EstimatedCost, estimatedCostHelp } from "@/components/estimated-cost";
import { moneyAt, costAt } from "@/components/money";
import { creditsRateOf, creditsToUsd } from "@/lib/credits";
import { sendWrite } from "@/components/send-write";
import { Toast } from "@foldrun/ui/react/toast";
import type { StepMoney } from "@/server/run-charges";
const testRunHint = () => $t("workspace.live-run.aTestRunEveryStepRan");
// Mirrored from store.ts#runVerdict, for the same reason.
const runVerdict = (r: Pick<RunRecord, "verdict" | "summary">) => {
  if (r.verdict !== undefined) return r.verdict;
  const m = /^(GOOD|BAD|QUIET|BLOCKED)(?![A-Za-z0-9_])/.exec((r.summary ?? "").replace(/^[\s#>*_`\-]+/, ""));
  return m ? m[1] : null;
};


/** A time the run's own record fixes — its latest event, else its start:
 *  what clock-drawn figures use until the page is hydrated. */
function runClock(run: RunRecord): number {
  let t = new Date(run.startedAt).getTime();
  for (const st of run.steps) for (const e of st.events) {
    const x = Date.parse(e.t);
    if (x > t) t = x;
  }
  return t;
}

function elapsed(run: RunRecord, now: number) {
  const end = run.finishedAt ? new Date(run.finishedAt).getTime() : now;
  return (end - new Date(run.startedAt).getTime()) / 1000;
}

/** What the run's own page hands the panel to draw around the live run: the
 *  header's fixed parts, the facts only the server knows (the charge, the
 *  tokens), why it failed (core failure.ts) and the graders' and history's
 *  lines. The outcome, the actions and the callout are drawn here, from the
 *  stream, so they change the moment the run does. */
export interface RunPageHead {
  back: { href: string; label: string };
  icon: React.ReactNode;
  title: React.ReactNode;
  /** Beside the outcome: an A2A key's label. */
  tags?: React.ReactNode;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  /** Older / newer. */
  nav?: React.ReactNode;
  facts: { label: React.ReactNode; value: React.ReactNode }[];
  failure: { agent: string; message: string; fix?: string | null; reason: string } | null;
  /** The graders' lines and this flow's recent runs. */
  extra?: React.ReactNode;
}

// A step's status, drawn with the outcome dot that means the same.
const STEP_OUTCOME: Record<string, Outcome> = {
  completed: "done",
  failed: "failed",
  "awaiting-approval": "waiting",
  running: "running",
  skipped: "quiet",
  pending: "queued",
  stopped: "stopped",
  "waiting for room": "queued",
};

export function LiveRun({
  workspace,
  tenant,
  initial,
  outputs = [],
  compactHeader = false,
  page,
  stepMoney,
  creditsPerUsd = null,
  startedByViewer = false,
}: {
  /** The person reading the page started this run: its approvals are someone
   *  else's to give, its questions still theirs to answer. */
  startedByViewer?: boolean;
  /** On the run's own page: draw the header, the callout and the facts. */
  page?: RunPageHead;
  /** On the run's own page the answer is already above: keep only the live
   *  signal and the actions here. */
  compactHeader?: boolean;
  workspace: string;
  tenant: string;
  initial: RunRecord;
  /** Each step's money as the page was drawn (FOL-658): its estimate, and
   *  its charge once the run settled. Index-aligned with the record's steps;
   *  dropped once the live record's steps no longer line up. */
  stepMoney?: StepMoney[];
  /** The console's credits per dollar (`billing.credits_per_usd`): step
   *  money shows in credits at it; null shows dollars. */
  creditsPerUsd?: number | null;
  /** What the run archived from its agents' outputs/ — listed on the server,
   *  because the archive is written when the run finishes and the page is
   *  refreshed once at that moment. */
  outputs?: RunOutputFile[];
}) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [run, setRun] = useState<RunRecord>(initial);
  const [now, setNow] = useState(() => Date.now());
  // A live figure read off the clock is shown once hydrated: the server's
  // clock and the browser's differ by the time the page took, and the text
  // must match (a run waiting for room is live for a long time — 27 Oct 2026).
  const hydrated = useHydrated();
  // Until then, every figure drawn from the clock (the timeline, the trace
  // tree, a live step's span) is drawn at a time the run itself fixes — its
  // last event — so the server and the browser draw the same thing.
  const clock = hydrated || run.finishedAt ? now : runClock(run);
  const [busy, setBusy] = useState(false);
  // Erasing a run's record is project:manage (an admin), as the API asks.
  const mayControl = useCan("run:start");
  const mayErase = useCan("project:manage");
  // What the approver wants to say on the way through — guidance on approve,
  // reason on reject. Keyed by step so parallel gates don't share a box.
  const [notes, setNotes] = useState<Record<number, string>>({});
  // Which Out details are unfolded — the full answer, the whole JSON —
  // keyed "<step>:<what>" so parallel steps do not share a toggle.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));
  // Which step cards are unfolded. A long flow is a column of cards, and
  // the one a reader wants is the one that is happening: so by default only
  // the active step (running, or parked at a gate) is open, a finished step
  // folds to its header and headline, and the next step opens as it starts
  // (defaultUnfolded). A click pins a step either way — until its status
  // changes, which is when the default is worth more than the click:
  // "collapse all" on a live run still opens the next step as it starts.
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const foldKey = (i: number, status: string) => `${i}:${status}`;
  const isUnfolded = (i: number): boolean => {
    const pinned = folded[foldKey(i, run.steps[i].status)];
    return pinned !== undefined ? !pinned : defaultUnfolded(run, i);
  };
  const toggleFold = (i: number) => {
    const key = foldKey(i, run.steps[i].status);
    const openNow = isUnfolded(i);
    setFolded((f) => ({ ...f, [key]: openNow }));
  };
  const foldAll = (fold: boolean) =>
    setFolded((f) => {
      const next = { ...f };
      run.steps.forEach((st, i) => { next[foldKey(i, st.status)] = fold; });
      return next;
    });
  // A card that just folded keeps its body mounted for the length of the
  // fold animation, then drops it. A folded card renders nothing heavy —
  // a fan-out run has a hundred cards and a hundred markdown traces is
  // not a page — but a body that vanished on the same frame the card
  // began to shrink was a jump, not a fold.
  const [closing, setClosing] = useState<Set<number>>(() => new Set());
  const wasUnfolded = useRef<boolean[]>([]);
  // Where "Save as eval" put the case — shown as a line under the header,
  // because a file path is a thing to read, not a thing to dismiss.
  const [promoted, setPromoted] = useState<{ file: string; created: boolean } | { error: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // The socket to the run, as the reader sees it: a dot beside the status.
  // "The page is stuck" has two causes that look the same — the stream
  // dropped, or the worker did — and the dot tells them apart.
  const [link, setLink] = useState<"connecting" | "live" | "reconnecting" | "closed">(
    isRunTerminal(initial.status) ? "closed" : "connecting",
  );
  // Whether the reader is at the foot of the page. Measured from the window
  // on every scroll — a person scrolling up anywhere on the page, table
  // included, has said "stop following" — and never assumed. It starts false:
  // opening a run must not throw the page to its bottom.
  const atPageBottom = useRef(false);
  // A step's trace box scrolls on its own inside the card. Each one follows
  // its tail while the reader leaves it at the bottom, and stops the moment
  // they scroll up inside it; boxes start stuck because they open at the tail.
  const boxRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const boxStuck = useRef<Map<number, boolean>>(new Map());
  const lastHeight = useRef(0);

  // A page refresh hands us the server's snapshot. Take it only if it is
  // at least as far along as what the stream has shown: the snapshot was
  // read a moment before it arrived, and while a run is moving that
  // moment is enough for it to be behind. (The key remounts this
  // component when the run itself changes.)
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    // Adjusting state to a changed prop, during render, as React asks.
    setSeen(initial);
    setRun((held) => newer(held, initial));
  }

  // Subscribe while the run is live — queued included, so the panel opened
  // right after "Run" shows the pickup instead of a frozen "queued"; gates
  // included, so approving a step paints the resume without a reload. One
  // socket for the run's whole life: the server ends it with `done` when
  // the run is over, and any other close (its 30-minute cap, a proxy, a
  // laptop lid) is the browser's cue to reconnect on its own.
  const subscribe = !isRunTerminal(initial.status);

  // Each step's money (FOL-658): the page's, then read again from the run's
  // detail while the live record moves (a retry's calls end mid-attempt
  // with nothing else on the step changing — Codex r4): one read at a
  // time, at most every 5 s, a trailing read for what changed meanwhile,
  // nothing applied after unmount. A finished run's page already holds
  // its final money and reads nothing (Codex r5).
  type Money = { steps: StepMoney[]; meters: (string | undefined)[] };
  const drawnMoney = (): Money | undefined => (stepMoney ? { steps: stepMoney, meters: initial.steps.map((s) => s.meterId) } : undefined);
  const [money, setMoney] = useState<Money | undefined>(drawnMoney);
  const [seenMoney, setSeenMoney] = useState(stepMoney);
  if (stepMoney !== seenMoney) {
    setSeenMoney(stepMoney);
    setMoney(drawnMoney());
  }
  const moneyKey = `${run.status}|${run.steps.map((s) => `${s.meterId}:${s.status}:${s.attempts ?? 0}:${s.events?.length ?? 0}`).join(",")}`;
  const moneyOn = !!stepMoney && subscribe;
  const moneyRead = useRef<{ key: string; timer: ReturnType<typeof setTimeout> | null; busy: boolean; again: boolean; abort: AbortController | null; alive: boolean; gen: number; on: boolean }>({ key: moneyKey, timer: null, busy: false, again: false, abort: null, alive: true, gen: 0, on: moneyOn });
  // A new page snapshot outranks any read started or queued before it, and
  // a run whose reads have turned off reads nothing more (Codex r6, r7):
  // in the commit itself (a layout effect), so no older answer slips in.
  // One read of the run's detail, for the generation it started in; a
  // superseded one changes nothing when it ends (Codex r8).
  const readMoney = async () => {
    const m = moneyRead.current;
    m.timer = null;
    if (!m.on || !m.alive) return;
    const gen = m.gen;
    const abort = new AbortController();
    m.busy = true;
    m.again = false;
    m.abort = abort;
    try {
      const res = await fetch(`/v1/projects/${workspace}/runs/${initial.id}`, { signal: abort.signal });
      if (!res.ok) return;
      const fresh = runFromPublic<{ steps: { meterId?: string; estimatedUsd?: number; chargedUsd?: number | null }[] }>(await res.json());
      if (!m.alive || gen !== m.gen || !fresh.steps.every((s) => typeof s.estimatedUsd === "number")) return;
      setMoney({ steps: fresh.steps.map((s) => ({ estimatedUsd: s.estimatedUsd ?? 0, chargedUsd: s.chargedUsd ?? null })), meters: fresh.steps.map((s) => s.meterId) });
    } catch {
      // aborted, or a missed read: the money shown stays; the next change reads again
    } finally {
      if (gen === m.gen) {
        m.busy = false;
        m.abort = null;
        if (m.alive && m.on && m.again && !m.timer) m.timer = setTimeout(readMoney, 5000);
      }
    }
  };
  // A new page snapshot, or reads turning on or off, starts a new
  // generation in the commit itself (a layout effect, Codex r7): any read
  // in flight is aborted and its answer dropped, nothing queued survives,
  // and while the run is live one fresh read is queued — the snapshot may
  // be a step behind the stream (Codex r8).
  useLayoutEffect(() => {
    const m = moneyRead.current;
    m.gen += 1;
    m.on = moneyOn;
    m.abort?.abort();
    m.abort = null;
    m.busy = false;
    m.again = false;
    if (m.timer) clearTimeout(m.timer);
    m.timer = moneyOn ? setTimeout(readMoney, 5000) : null;
    // readMoney reads only refs and stable values; the run's id and
    // workspace do not change under one LiveRun.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepMoney, moneyOn]);
  useEffect(() => {
    const m = moneyRead.current;
    m.alive = true;
    return () => {
      m.alive = false;
      m.gen += 1;
      if (m.timer) clearTimeout(m.timer);
      m.timer = null;
      m.abort?.abort();
      m.abort = null;
      m.busy = false;
    };
  }, []);
  useEffect(() => {
    const m = moneyRead.current;
    if (!moneyOn || m.key === moneyKey) return;
    m.key = moneyKey;
    if (m.busy) m.again = true;
    else if (!m.timer) m.timer = setTimeout(readMoney, 5000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moneyKey, moneyOn]);
  /** A step's money: by its meter id when that names one step on both
   *  sides, else by position only while the two layouts are the same. */
  const moneyOf = (i: number): StepMoney | undefined => {
    if (!money) return undefined;
    const id = run.steps[i]?.meterId;
    if (id) {
      const at = money.meters.indexOf(id);
      if (at >= 0 && money.meters.lastIndexOf(id) === at && run.steps.filter((s) => s.meterId === id).length === 1) return money.steps[at];
    }
    const same = money.meters.length === run.steps.length && run.steps.every((s, k) => s.meterId === money.meters[k]);
    return same && !id ? money.steps[i] : undefined;
  };

  useEffect(() => {
    if (!subscribe) return;
    const source = new EventSource(
      `/v1/projects/${workspace}/runs/${initial.id}/stream`,
    );
    source.onopen = () => setLink("live");
    source.addEventListener("run", (e) => {
      try {
        const next = runFromPublic<RunRecord>(JSON.parse((e as MessageEvent).data));
        setRun((held) => newer(held, next));
      } catch {
        // ignore a partial frame; the next one supersedes it
      }
    });
    source.addEventListener("done", () => {
      source.close();
      setLink("closed");
    });
    // Not closed: EventSource retries by itself, and a healthy retry is
    // the difference between "the page is stuck" and a blip nobody saw.
    source.onerror = () => setLink(source.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
    return () => source.close();
  }, [workspace, initial.id, subscribe]);

  // Every status the stream sees is a refresh for the rest of the page —
  // the row in the table, the stats, the approvals banner, and at the end
  // the archived outputs, all server-rendered. Once per transition, so a
  // quiet minute of tool calls costs the server nothing.
  const lastStatus = useRef(run.status);
  useEffect(() => {
    if (run.status === lastStatus.current) return;
    lastStatus.current = run.status;
    router.refresh();
  }, [run.status, router]);

  // The tab says where the run is, for whoever switched away to wait. The
  // framework owns <title> and writes the page's own back after every
  // refresh — and a refresh follows every transition — so this watches the
  // head and restores its line whenever that happens. The page's title
  // comes back when the panel goes.
  const pageTitle = useRef<string | null>(null);
  const wanted = tabTitle(run);
  useEffect(() => {
    if (pageTitle.current === null) pageTitle.current = document.title;
    const apply = () => { if (document.title !== wanted) document.title = wanted; };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [wanted]);
  useEffect(() => () => { if (pageTitle.current !== null) document.title = pageTitle.current; }, []);

  // Keep a card's body through its fold animation, then let it go.
  useEffect(() => {
    const now = run.steps.map((_, i) => isUnfolded(i));
    const justFolded = now.map((open, i) => !open && wasUnfolded.current[i] === true).flatMap((v, i) => (v ? [i] : []));
    wasUnfolded.current = now;
    if (justFolded.length === 0) return;
    setClosing((c) => new Set([...c, ...justFolded]));
    const t = setTimeout(() => setClosing((c) => {
      const n = new Set(c);
      for (const i of justFolded) n.delete(i);
      return n;
    }), 250);
    return () => clearTimeout(t);
    // Re-run whenever a fold could have changed: a click, or a status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folded, run]);

  // A ticking duration while live, so the trace and the timeline move
  // without touching the server. Waiting counts as live: the hatched bar at
  // a gate grows while a person decides, which is what waiting looks like.
  useEffect(() => {
    if (run.status !== "running" && run.status !== "awaiting-approval" && run.status !== "queued") return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [run.status]);

  // A bar in the timeline is a link to its step's card.
  const showStep = (i: number) => {
    atPageBottom.current = false;
    setFolded((f) => ({ ...f, [foldKey(i, run.steps[i].status)]: false }));
    if (run.steps[i].questions?.some(q => q.browser && Date.parse(q.browser.deadlineAt) > clock && !q.unanswered && q.answer === undefined)) {
      requestAnimationFrame(() => {
        const browser = document.getElementById(`browser-${run.id}-${i}`);
        browser?.focus({ preventScroll: true });
        browser?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    document.getElementById($t("workspace.live-run.step", { id: String(run.id), i: i }))?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  // #step-3 in the address opens and shows that step — what a link from a
  // failure, an alert or a colleague's message points at.
  const showStepRef = useRef(showStep);
  useEffect(() => { showStepRef.current = showStep; });
  useEffect(() => {
    const open = () => {
      const m = window.location.hash.match(/^#step-(\d+)$/);
      const i = m ? Number(m[1]) - 1 : -1;
      if (i >= 0 && i < run.steps.length) setTimeout(() => showStepRef.current(i), 50);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per run
  }, [run.id]);

  useEffect(() => {
    const measure = () => {
      const doc = document.documentElement;
      atPageBottom.current = doc.scrollHeight - (window.scrollY + window.innerHeight) < 48;
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    return () => window.removeEventListener("scroll", measure);
  }, []);

  // Selecting a run from the table lands its panel below the fold. Bring
  // its top into view once, on open — and only if it is actually out of
  // sight, so re-opening a run already on screen moves nothing.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (top > window.innerHeight - 120 || top < 0) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // Once per run: the key remounts this component when the run changes.
  }, []);

  // Follow the tail — but only when there is a tail to follow. Three things
  // have to be true: the run is still producing, the page actually grew (an
  // identical frame, or a tick of the clock, moves nothing), and the reader
  // was already at the bottom. Anyone who has scrolled up stays put.
  const live = !isRunTerminal(run.status);
  useEffect(() => {
    for (const [i, el] of boxRefs.current) {
      if (boxStuck.current.get(i) ?? true) el.scrollTop = el.scrollHeight;
    }
    const height = document.documentElement.scrollHeight;
    const grew = height > lastHeight.current;
    lastHeight.current = height;
    if (live && grew && atPageBottom.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [run, live]);

  const totalCost = runCostHere(run);
  const totalEstimated = run.steps.some((s) => s.costEstimated);
  // Which step's "edit & re-run" box is open, and its draft.
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");

  // Re-run the flow from one step, as a new run — the fix for "one step
  // failed, the rest was fine". The panel swaps to the new run when it lands.
  // `instruction`: what that step is told this once (FOL-72 step 6) — try a
  // fix on the real input before writing it into the flow.
  const rerun = async (step: number, instruction?: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/v1/projects/${workspace}/runs/${run.id}/rerun`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ at: step + 1, step: step + 1, ...(instruction !== undefined ? { instruction } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { runId?: string };
      if (res.ok && data.runId) {
        router.push(
          `/dashboard/${workspace}/runs/${data.runId}${tenant !== "default" ? `?tenant=${tenant}` : ""}`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const finished = run.status === "completed" || run.status === "failed";
  // Failed, BLOCKED or BAD: its own answer is not the one to keep.
  const wentWrong = run.status === "failed" || (run.status === "completed" && ["BAD", "BLOCKED"].includes(runVerdict(run) ?? ""));
  const [shouldOpen, setShouldOpen] = useState(false);
  const [should, setShould] = useState("");

  // A run that worked is the best test of what did it: its task and its
  // conclusion become a case in evals/<target>-regressions.md, so the next
  // edit that changes the answer fails a test instead of a customer.
  // `should`: for a run that went wrong, what it should have done — the
  // judge's claim for the case (FOL-72 step 10).
  const promote = async (should?: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/v1/projects/${workspace}/runs/${run.id}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify(should ? { should } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as { file?: string; created?: boolean; error?: string };
      if (res.ok && data.file) {
        setPromoted({ file: data.file, created: Boolean(data.created) });
        router.refresh();
      } else {
        setPromoted({ error: data.error ?? $t("workspace.live-run.couldNotSave", { status: String(res.status) }) });
      }
    } finally {
      setBusy(false);
    }
  };

  // Stop what is running; erase what is finished. Deliberately one slot that
  // changes meaning with the run's state rather than two buttons that are
  // wrong half the time — you cannot stop a finished run, and deleting a
  // live one would strand its sandbox.
  const [actionError, setActionError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    try {
      const failed = await sendWrite(`/v1/projects/${workspace}/runs/${run.id}/stop`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
      });
      setActionError(failed && $t("workspace.live-run.couldNotStop", { reason: failed }));
      // A stopped run is no longer waiting on anyone either.
      if (!failed) announceDecision(run.id);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({
      title: $t("workspace.live-run.deleteRun", { id: String(run.id) }),
      body: $t("workspace.live-run.itsTraceAndArchivedOutputsAre"),
      confirmLabel: $t("workspace.live-run.delete"),
    }))) return;
    setBusy(true);
    try {
      const failed = await sendWrite(`/v1/projects/${workspace}/runs/${run.id}`, {
        method: "DELETE",
        headers: { "x-foldrun-organization": tenant },
      });
      setActionError(failed && $t("workspace.live-run.couldNotDelete", { reason: failed }));
      if (!failed) {
        router.push(
          `/dashboard/${workspace}/runs${tenant !== "default" ? `?tenant=${tenant}` : ""}`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  // FOL-669: a budget gate is answered by naming it — continue once, with
  // more (raise, USD), or stop. One answer for every step the gate holds.
  const [raises, setRaises] = useState<Record<string, string>>({});
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const decideBudget = async (decision: "approve" | "reject", gate: string, step: number, raise?: number) => {
    setBusy(true);
    setBudgetError(null);
    try {
      const res = await fetch(`/v1/projects/${workspace}/runs/${run.id}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ decision, gate, ...(raise !== undefined ? { raise } : {}) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setBudgetError(typeof body?.error === "string" ? body.error : $t("workspace.live-run.budgetNotSent"));
        return;
      }
      announceDecision(run.id, step);
    } finally {
      setBusy(false);
    }
  };

  // FOL-793: a decision the platform refused (the gate was answered, or the
  // agent stopped there again since) is said, never announced as made.
  const [gateError, setGateError] = useState<Record<number, { gate: string | null; text: string }>>({});
  const decide = async (decision: "approve" | "reject", step: number) => {
    setBusy(true);
    setGateError(({ [step]: _gone, ...rest }) => rest);
    try {
      const note = (notes[step] ?? "").trim();
      // FOL-793: the opening on screen, by its id — a click never decides a
      // gate that opened at the same agent since the page was drawn.
      const open = run.steps[step]?.gate;
      const res = await fetch(`/v1/projects/${workspace}/runs/${run.id}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({
          decision,
          at: step,
          ...(open && !open.answer ? { gate: open.id } : { step }),
          // The same words serve both verbs: guidance if the step proceeds,
          // the reason on the record if it doesn't.
          ...(note ? (decision === "approve" ? { note } : { reason: note }) : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const reason = typeof body?.error === "string" ? body.error : typeof body?.error?.message === "string" ? body.error.message : String(res.status);
        setGateError((e) => ({ ...e, [step]: { gate: open?.id ?? null, text: $t("workspace.live-run.gateNotDecided", { reason }) } }));
        return;
      }
      // The stream stays open through a gate and paints the resume itself;
      // a refresh here would only hand the panel a snapshot from before the
      // worker moved. The banner is a separate poll and would otherwise
      // keep asking for 20 more seconds.
      announceDecision(run.id, step);
    } finally {
      setBusy(false);
    }
  };

  // The run as its outcome says it — the same word as the list's row.
  const outcome = outcomeOf(runDisplayStatus(run), run.status === "completed" ? runVerdict(run) : null);
  const failedAt = run.steps.findIndex((st) => st.status === "failed");
  // What waits on a person right now: a gate, an event, a question.
  // A budget gate (FOL-669) is one callout for the group it holds.
  const gates = run.steps.flatMap((st, i) =>
    st.status === "awaiting-approval" && !(st.budgetGate && !st.budgetGate.answeredAt && run.steps.findIndex((o) => o.status === "awaiting-approval" && o.budgetGate?.id === st.budgetGate!.id) !== i) ? [{ st, i }] : [],
  );
  const asks = run.steps.flatMap((st, i) =>
    st.status === "running" ? (st.questions ?? []).filter((q) => q.answer === undefined && !q.unanswered && (!q.browser || Date.parse(q.browser.deadlineAt) > clock)).map((q) => ({ q, i, agent: st.agent })) : [],
  );
  const wentWrongOutcome = outcome === "failed" || outcome === "blocked" || outcome === "bad";
  const doctor = wentWrongOutcome ? (
    <AskAiButton
      label={$t("workspace.live-run.doctor")}
      title={$t("workspace.live-run.theRunDoctorOpenAskAi")}
      prompt={$t("workspace.live-run.doctorWhyDidRunAndHow", { id: String(run.id), failed: page?.failure || outcome === "failed" ? "yes" : "no", verdict: String(runVerdict(run)) })}
    />
  ) : null;
  const liveDot = live ? (
    <Tooltip
      label={
        link === "live" ? $t("workspace.live-run.liveUpdatesArriveAsTheRun")
        : link === "reconnecting" ? $t("workspace.live-run.streamDroppedReconnectingTheRunIs")
        : link === "connecting" ? $t("workspace.live-run.connectingToTheRun")
        : $t("workspace.live-run.streamClosed")
      }
    >
    <button
      type="button"
      onClick={() => { const i = activeStep(run); if (i >= 0) showStep(i); }}
      className="inline-flex items-center gap-1.5 rounded text-[13px] text-fg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span
        className={cn(
          "inline-block size-2 rounded-full",
          link === "live" ? "animate-pulse bg-success" : link === "reconnecting" ? "bg-warning" : link === "connecting" ? "animate-pulse bg-muted-strong" : "bg-muted-strong",
        )}
      />
      {labelOf(LINK_STATE_LABEL, link === "live" || link === "reconnecting" || link === "connecting" ? link : "closed")}
    </button>
    </Tooltip>
  ) : null;
  const elapsedText = run.finishedAt || hydrated ? fmtDur(elapsed(run, clock) * 1000) : "…";
  const doneSteps = run.steps.filter((st) => st.status === "completed" || st.status === "skipped").length;
  const editHref = (rel: string) => `/dashboard/${workspace}/edit?path=${encodeURIComponent(rel)}${tenant !== "default" ? `&tenant=${tenant}` : ""}`;

  // The actions, by what the run is now: stop what runs; for what is over,
  // rerun (from the step that failed, when one did), keep it as a test, and
  // the rest in the menu.
  const actions = (
    <>
      {actionError && <Toast ms={8000} onDone={() => setActionError(null)}>{actionError}</Toast>}
      {page?.nav}
      {!finished && (
        <Button size="md" variant="danger-outline" onClick={() => void stop()} disabled={busy}>
          <Square aria-hidden />
          {$t("workspace.live-run.stopRun")}
        </Button>
      )}
      {run.status === "completed" && !wentWrong && (
        <Tooltip label={$t("workspace.live-run.writeThisRunSTaskAnd")}>
          <Button size="md" onClick={() => void promote()} disabled={busy}>
            <FlaskConical aria-hidden />
            {$t("workspace.live-run.saveAsEval")}
          </Button>
        </Tooltip>
      )}
      {finished && wentWrong && (
        <Tooltip label={$t("workspace.live-run.writeThisRunSTaskInto")}>
          <Button
            size="md"
            onClick={() => setShouldOpen((v) => !v)}
            disabled={busy}
            aria-expanded={shouldOpen}
          >
            <FlaskConical aria-hidden />
            {$t("workspace.live-run.turnIntoATest")}
          </Button>
        </Tooltip>
      )}
      {finished && run.steps.length > 0 && (
        <Tooltip label={failedAt > 0 ? $t("workspace.live-run.startANewRunTheSteps") : $t("workspace.live-run.startThisRunAgainAsA")}>
          <Button
            size="md"
            variant="primary"
            onClick={() => void rerun(failedAt > 0 ? failedAt : 0)}
            disabled={busy}
          >
            <RotateCcw aria-hidden />
            {failedAt > 0 ? $t("workspace.live-run.rerunFromStep", { v0: `${failedAt + 1} · ${run.steps[failedAt]?.agent ?? ""}` }) : $t("workspace.live-run.rerun")}
          </Button>
        </Tooltip>
      )}
      <Menu>
        <MenuTrigger asChild>
          <Button size="icon" variant="secondary" aria-label={$t("workspace.live-run.moreActions")}>
            <Ellipsis aria-hidden />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <Tooltip label={$t("workspace.live-run.theRunRecordAsTheRunner")} side="left">
            <MenuItem asChild>
              <a href={`/v1/projects/${encodeURIComponent(workspace)}/runs/${run.id}`} target="_blank" rel="noreferrer">
                <Code2 aria-hidden />
                {$t("workspace.live-run.runRecordJson")}
              </a>
            </MenuItem>
          </Tooltip>
          {finished && mayErase && (
            <>
              <MenuSeparator />
              <MenuItem tone="danger" disabled={busy} onSelect={() => void remove()}>
                <Trash2 aria-hidden />
                {$t("workspace.live-run.deleteRun2")}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
    </>
  );

  return (
    <div ref={rootRef} className={cn("scroll-mt-4", page ? "space-y-8" : "space-y-3")}>
      {confirmDialog}
      {page ? (
        <div className="space-y-4">
          <PageHeader
            className="mb-6"
            back={page.back}
            icon={page.icon}
            title={page.title}
            badge={
              <>
                <Status outcome={outcome} className="text-sm" />
                {run.test && (
                  <Tag hint={testRunHint()}>{$t("workspace.live-run.test")}</Tag>
                )}
                {page.tags}
                {liveDot}
              </>
            }
            description={page.description}
            meta={page.meta}
            actions={actions}
          />

          {/* The answer first: if it went wrong, where and why, and what to
              do about it; if it waits on a person, who and for what. */}
          {page.failure && run.status === "failed" ? (
            <Callout size="lg" role="alert"
              tone="danger"
              icon={<XCircle />}
              title={failedAt >= 0 ? $t("workspace.live-run.stepFailed", { v0: failedAt + 1, agent: String(page.failure.agent) }) : `${page.failure.agent} failed`}
              actions={
                <>
                  {failedAt >= 0 && (
                    <Button size="sm" onClick={() => showStep(failedAt)}>
                      {$t("workspace.live-run.goToStep")}
                    </Button>
                  )}
                  {doctor}
                </>
              }
            >
              {/* Why, for the customer (core failure.ts, FOL-124): the same
                  sentence and fix the API and `foldrun report` give. The
                  step's own words stay below when they say something else. */}
              <p className="break-words text-fg">{page.failure.message}</p>
              {page.failure.fix && <p className="mt-1 break-words text-fg-secondary">{page.failure.fix}</p>}
              {page.failure.reason !== page.failure.message && <p className="mt-1.5 break-words font-mono text-xs text-fg-muted">{page.failure.reason}</p>}
            </Callout>
          ) : outcome === "failed" ? (
            // A run can fail with no failed step (a budget hit between
            // groups), and that one needs the doctor too.
            <Callout size="lg" role="alert" tone="danger" icon={<XCircle />} title={$t("workspace.live-run.theRunFailed")} actions={doctor}>
              <p className="text-fg-secondary">{$t("workspace.live-run.noStepFailedOnItsOwn")}</p>
            </Callout>
          ) : outcome === "blocked" || outcome === "bad" ? (
            <Callout size="lg" role="alert" tone="warning" icon={<AlertTriangle />} title={$t("workspace.live-run.theRunCompletedAndTheAgent", { v0: String(runVerdict(run)) })} actions={doctor}>
              {run.summary?.trim() ? <p className="line-clamp-4 break-words text-fg-secondary">{run.summary.trim()}</p> : <p className="text-fg-secondary">{$t("workspace.live-run.theLastStepSaysWhyBelow")}</p>}
            </Callout>
          ) : null}
          {gates.map(({ st, i }) =>
            st.budgetGate && !st.budgetGate.answeredAt ? (
              <Callout size="lg" role="alert" key={`g${i}`} tone="warning" icon={<Hand />} title={$t("workspace.live-run.budgetGateTitle", { spent: moneyAt(st.budgetGate.spentUsd, st.budgetGate.creditsPerUsd), budget: moneyAt(st.budgetGate.ceilingUsd, st.budgetGate.creditsPerUsd) })} actions={<Button size="sm" variant="primary" onClick={() => showStep(i)}>{$t("workspace.live-run.reviewAndDecide")}</Button>}>
                <p className="text-fg-secondary">{$t("workspace.live-run.budgetGateBody", { steps: st.budgetGate.steps })}</p>
              </Callout>
            ) : st.waitFor === "event" && !heldByHooks(st) ? (
              <Callout size="lg" role="status" key={`g${i}`} tone="info" icon={<Webhook />} title={$t("workspace.live-run.stepIsWaitingForAnExternal", { v0: i + 1, agent: String(st.agent) })} actions={<Button size="sm" variant="primary" onClick={() => showStep(i)}>{$t("workspace.live-run.releaseOrReject")}</Button>}>
                <p className="text-fg-secondary">{$t("workspace.live-run.whateverPostsItsEventUrlReleases")}</p>
              </Callout>
            ) : (
              <Callout size="lg" role="alert"
                key={`g${i}`}
                tone="warning"
                icon={<Hand />}
                title={startedByViewer && gateAsks(st) === "approval" ? $t("workspace.live-run.stepWaitsForSomeoneElse", { n: i + 1, agent: String(st.agent) }) : $t("workspace.live-run.stepIsWaitingForYou", { v0: i + 1, agent: String(st.agent) })}
                actions={<Button size="sm" variant="primary" onClick={() => showStep(i)}>{gateAsks(st) === "answer" ? $t("workspace.live-run.answer") : startedByViewer ? $t("workspace.live-run.review") : $t("workspace.live-run.reviewAndDecide")}</Button>}
              >
                <p className="break-words text-fg-secondary">{heldByHooks(st) ? $t("workspace.live-run.hooksHoldStart", { why: heldByHooks(st)!.map((a) => `${a.hook}: ${a.reason}`).join("; ") }) : st.ask ? $t("workspace.live-run.itAsks", { ask: String(st.ask) }) : startedByViewer ? $t("workspace.live-run.someoneElseMustApprove") : $t("workspace.live-run.approveItToRunOrReject")}</p>
              </Callout>
            ),
          )}
          {asks.map(({ q, i, agent }) => (
            <Callout size="lg" role="status" key={q.id} tone="info" icon={<CircleHelp />} title={q.browser ? $t("workspace.live-run.browserNeedsYou", { n: i + 1, agent }) : $t("workspace.live-run.stepIsAskingYou", { v0: i + 1, agent: String(agent) })} actions={<Button size="sm" variant="primary" onClick={() => showStep(i)}>{q.browser ? $t("workspace.live-run.showBrowser") : $t("workspace.live-run.answer")}</Button>}>
              <p className="break-words text-fg-secondary">{q.question}</p>
            </Callout>
          ))}

          <SummaryCard
            items={[
              { label: live ? $t("workspace.live-run.runningFor") : $t("workspace.live-run.took"), value: <span className="tabular-nums">{elapsedText}</span> },
              { label: $t("workspace.live-run.steps"), value: <span className="tabular-nums">{$t("workspace.live-run.of", { doneSteps: doneSteps, length: run.steps.length })}</span> },
              ...page.facts,
            ]}
          />
          {page.extra}
        </div>
      ) : (
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        {!compactHeader && (<>
          <span className="font-mono">{run.id}</span>
          <span className="text-fg-subtle">·</span>
          <span className="font-medium text-fg-secondary">{run.flow}</span>
          <Status outcome={outcome} />
        </>)}
        {run.test && <Tag hint={testRunHint()}>{$t("workspace.live-run.test")}</Tag>}
        {liveDot}
        {(!compactHeader || live) && <span className="tabular-nums">{run.finishedAt || hydrated ? figure(`${elapsed(run, clock).toFixed(1)}s`) : "…"}</span>}
        {!compactHeader && totalCost > 0 && <span className="tabular-nums">{costAt(totalCost, creditsPerUsd)}<EstimatedCost when={totalEstimated} /></span>}
        <span className="ms-auto flex items-center gap-2">{actions}</span>
      </div>
      )}
      {shouldOpen && wentWrong && (
        <div className="rounded-lg border border-line bg-surface p-4">
          <label htmlFor="should" className="block text-sm font-medium text-fg">
            {$t("workspace.live-run.whatShouldItHaveDone")}
          </label>
          <p className="mt-0.5 text-[13px] text-fg-muted">{$t("workspace.live-run.aJudgeHoldsTheNextRun")}</p>
          <Textarea id="should" value={should} onChange={(e) => setShould(e.target.value)} rows={3} placeholder={$t("workspace.live-run.eGFindsTheTwoNewest")} className="mt-3" />
          <div className="mt-3 flex items-center justify-end gap-2">
            <Button onClick={() => setShouldOpen(false)} variant="ghost">{$t("workspace.live-run.cancel")}</Button>
            <Button onClick={() => void promote(should.trim())} disabled={busy || !should.trim()} variant="primary">
              {$t("workspace.live-run.saveTheTest")}
            </Button>
          </div>
        </div>
      )}
      {run.test && (() => {
        // The receipts: what this run would have done. Read off the events
        // that carry an effect, so the panel is the record and not a second
        // account of it. Nothing here is live until the run is re-run
        // without the checkbox.
        const effects = testEffects(run);
        return (
          <Callout tone="info" className="px-4 py-3 text-[13px] text-fg-secondary">
            <p>
              {run.finishedAt ? $rich("workspace.live-run.testRunEveryStepRanAgainst", { effects: testEffectSummary(effects), span: (chunks) => <span className="font-medium text-info">{chunks}</span> }) : $rich("workspace.live-run.testRunGoing", { effects: testEffectSummary(effects), span: (chunks) => <span className="font-medium text-info">{chunks}</span> })}
            </p>
            {effects.length > 0 && (
              <ul className="mt-2 space-y-0.5 font-mono text-xs">
                {effects.map((e, i) => (
                  <li key={i}>
                    <span className="text-info">{$t("workspace.live-run.step2", { step: e.step, agent: e.agent, kind: e.kind })}</span>{" "}
                    {e.method && e.host ? `${e.method} ${e.host}${e.path ?? ""} — ` : ""}
                    {e.summary}
                  </li>
                ))}
              </ul>
            )}
          </Callout>
        );
      })()}
      {/* Outputs the install did not keep (over its size limits, FOL-126
          phase 5): named, with the limit, so a missing file is never a mystery. */}
      {run.outputsRefused && run.outputsRefused.length > 0 && (
        <Callout tone="warning" icon={<AlertTriangle />} title={$t("workspace.live-run.outputNotKept", { v0: run.outputsRefusedCount ?? run.outputsRefused.length, v1: String((run.outputsRefusedCount ?? run.outputsRefused.length) === 1 ? $t("workspace.live-run.fileWas") : $t("workspace.live-run.filesWere")) })} className="px-4 py-3 text-[13px] text-fg-secondary">
          <ul className="space-y-0.5 break-words">
            {run.outputsRefused.slice(0, 10).map((r) => (
              <li key={`${r.agent}/${r.path}`}>{refusalText(r)}</li>
            ))}
            {run.outputsRefused.length > 10 && <li>{$t("workspace.live-run.andMore", { outputsRefusedCount: (run.outputsRefusedCount ?? run.outputsRefused.length) - 10 })}</li>}
          </ul>
        </Callout>
      )}
      {run.memoryWrites && run.memoryWrites.length > 0 && (
        <p className="text-[13px] text-fg-muted">
          {$t("workspace.live-run.remembered")}{" "}
          {run.memoryWrites.map((rel, i) => (
            <span key={rel}>
              {i > 0 && ", "}
              <a href={editHref(rel)} className="font-mono text-fg-secondary hover:underline">
                {rel}
              </a>
            </span>
          ))}
        </p>
      )}
      {promoted && (
        <p className={cn("text-[13px]", "error" in promoted ? "text-danger" : "text-fg-muted")}>
          {"error" in promoted ? (
            promoted.error
          ) : (
            <>
              {promoted.created ? $t("workspace.live-run.created") : $t("workspace.live-run.addedACaseTo")}
              <a href={editHref(promoted.file)} className="font-mono text-fg-secondary hover:underline">
                {promoted.file}
              </a>
            </>
          )}
        </p>
      )}

      {run.steps.length > 0 && (
        <section>
          <SectionTitle title={$t("workspace.live-run.timeline")} description={$t("workspace.live-run.dragAcrossItToZoomClick")} />
          <RunTimeline run={run} now={clock} onSelect={showStep} costs={run.steps.map((s, i) => { const m = moneyOf(i); return m ? (m.chargedUsd ?? m.estimatedUsd) : stepCostHere(s, run.id); })} rate={creditsPerUsd} />
        </section>
      )}

      {run.steps.length > 0 && (
        <section>
          <SectionTitle
            title={$t("workspace.live-run.trace")}
            description={$t("workspace.live-run.runStepModelCallToolCall")}
          />
          <RunTree run={run} workspace={workspace} tenant={tenant} now={clock} />
          {finished && (
            <div className="mt-3">
              <RunCompare workspace={workspace} runId={run.id} tenant={tenant} />
            </div>
          )}
        </section>
      )}

      <section className="space-y-3">
      {run.steps.length > 0 && (
        <SectionTitle
          className="mb-0"
          title={$t("workspace.live-run.steps")}
          description={$t("workspace.live-run.stepCount", { n: run.steps.length, live: live ? "yes" : "no" })}
          actions={
            run.steps.length > 1 ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => foldAll(false)}>{$t("workspace.live-run.expandAll")}</Button>
                <Button size="sm" variant="ghost" onClick={() => foldAll(true)}>{$t("workspace.live-run.collapseAll")}</Button>
              </>
            ) : undefined
          }
        />
      )}

      {run.steps.map((step, i) => {
        const help = asks.find(item => item.i === i && item.q.browser)?.q;
        const unfolded = isUnfolded(i);
        const foldedHeadline = unfolded ? null : stepOutputs(step).headline ?? null;
        const span = stepSpan(step, clock);
        const tokens = step.tokens ? step.tokens.input + step.tokens.output : 0;
        const waitsFor = step.skipReason === "run stopped" ? null : stepWaitsFor(step, run.status);
        const shownStatus = step.skipReason === "run stopped" ? "stopped" : waitsFor === "room" ? $t("workspace.live-run.waitingForRoom") : waitsFor === "machine" ? $t("workspace.live-run.waitingForAMachine") : step.status;
        // Drawn from the state, not the label: the label is in the reader's language.
        const shownOutcome: Outcome = waitsFor ? "queued" : STEP_OUTCOME[shownStatus] ?? "quiet";
        const chip = (c: { label: string; title: string } | null | undefined) =>
          c ? (
            <Tooltip label={c.title}>
              <span className="shrink-0">
                <Tag className="h-5 tabular-nums">{c.label}</Tag>
              </span>
            </Tooltip>
          ) : null;
        return (
        <div
          key={i}
          id={`step-${run.id}-${i}`}
          className={cn(
            "scroll-mt-20 rounded-lg border bg-surface",
            step.status === "failed" ? "border-danger-line" : step.status === "awaiting-approval" ? "border-warning-line" : "border-line",
          )}
        >
          <div className="flex items-center gap-2 px-3 py-2.5 sm:px-4">
            <button
              type="button"
              onClick={() => toggleFold(i)}
              aria-expanded={unfolded}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded text-start text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <ChevronRight className={cn("size-4 shrink-0 text-fg-muted transition-transform", unfolded && "rotate-90")} aria-hidden />
              <StatusDot outcome={shownOutcome} label={shownStatus} />
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="shrink-0 text-fg-muted">{$t("workspace.live-run.step3", { i: i + 1 })}</span>
                <span className="shrink-0 font-medium text-fg">{step.agent}</span>
                <CloudMarker />
                {help && <Tag>{$t("workspace.live-run.needsYou")}</Tag>}
                {/* sandbox: own — a job another step handed this agent; it ran
                    in its own sandbox and only its reply went back. */}
                {step.subagentOf && (
                  <Tooltip label={$t("workspace.live-run.aSubAgentWithSandboxOwn")}>
                    <span className="text-xs text-fg-muted">
                      {$t("workspace.live-run.jobFromOwnSandbox", { subagentOf: step.subagentOf })}
                    </span>
                  </Tooltip>
                )}
                {step.optional && !step.subagentOf && <span className="text-xs text-fg-muted">{$t("workspace.live-run.optional")}</span>}
                {step.delegations?.length ? (
                  <Tooltip label={$t("workspace.live-run.jobsThisStepHandedToSub")}>
                    <span className="text-xs text-fg-muted">
                      {$t("workspace.live-run.handed")}{" "}
                      {step.delegations
                        .map((d) => {
                          const at = run.steps.findIndex((s) => s.delegation === d.id);
                          return `${d.agent} (${at >= 0 ? $t("workspace.live-run.step4", { v0: at + 1 }) : ""}${d.status})`;
                        })
                        .join(", ")}
                    </span>
                  </Tooltip>
                ) : null}
                {step.approve && <span className="text-xs text-warning">{$t("workspace.live-run.needsApproval")}</span>}
                {(step.attempts ?? 0) > 1 && <span className="text-xs text-fg-muted">{$t("workspace.live-run.attempt", { attempts: String(step.attempts ?? "") })}</span>}
                {/* Why it failed, and why each failed try did, in the run's fixed kinds (FOL-657). */}
                {(() => {
                  const f = stepFailure(step);
                  const failed = (step.tries ?? []).flatMap((_, i) => {
                    const t = attemptFailure(step, i);
                    return t ? [{ kind: t.kind, line: $t("workspace.live-run.tryFailedBecause", { n: i + 1, kind: labelOf(FAILURE_KIND_LABEL, t.kind) }) }] : [];
                  });
                  if (!f && !failed.length) return null;
                  // A lone failed try is said only when it adds something: no
                  // step failure, or a different kind (a model error, then a
                  // retry refused for budget).
                  const showTries = failed.length > 1 || (failed.length === 1 && (!f || failed[0].kind !== f.kind));
                  const tries = failed.map((t) => t.line);
                  return (
                    <Tag className="h-5 border-danger-line text-danger" hint={[f?.message, showTries ? tries.join(" · ") : null].filter(Boolean).join(" — ")}>
                      {f ? $t("workspace.live-run.failedBecause", { kind: labelOf(FAILURE_KIND_LABEL, f.kind) }) : tries.at(-1)}
                    </Tag>
                  );
                })()}
                {/* Which runner image the step ran on — "slim · browser pod"
                    when it browsed through the account's pod from slim — how
                    long it was held, how long it took to start, and which
                    credential it used. */}
                {chip(stepImage(step))}
                {chip(stepHeld(step))}
                {chip(stepStartup(step))}
                {chip(stepCredential(step))}
                {foldedHeadline && <span className="min-w-0 basis-full truncate text-[13px] text-fg-muted sm:basis-auto sm:flex-1">{foldedHeadline}</span>}
              </span>
            </button>
            <span className="flex shrink-0 items-center gap-3">
              {/* The header is the summary: how long, how many tokens, how
                  much — so a folded column still answers "where did the
                  time and the money go" without opening a card. */}
              <span className="hidden items-center gap-3 text-xs tabular-nums text-fg-muted md:flex">
                {span && (
                  <Tooltip label={span.live ? $t("workspace.live-run.runningFor2") : "took"}><span>{span.live && !hydrated ? "…" : fmtDur(span.end - span.start)}</span></Tooltip>
                )}
                {tokens > 0 && (
                  <Tooltip label={fmtTokenDetail(step.tokens)}>
                    <span>
                      {$t("workspace.live-run.tok", { tokens: fmtTokens(tokens) })}{fmtCached(step.tokens) ? ` · ${fmtCached(step.tokens)}` : ""}
                    </span>
                  </Tooltip>
                )}
                <StepMoneyChip money={moneyOf(i)} costUsd={step.costUsd ?? null} estimated={step.costEstimated} perUsd={creditsPerUsd} />
              </span>
              <Status outcome={shownOutcome} label={shownStatus} className="max-sm:hidden" />
              {/* Steps before this one are carried with their results; this
                  one and everything after runs again — later steps consumed
                  the earlier results, so a partial re-run would ship stale
                  work. Only on a finished run: a live one is still deciding. */}
              {finished && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="icon-xs" variant="ghost" aria-label={$t("workspace.live-run.stepActions", { v0: `${i + 1} · ${step.agent}` })} disabled={busy}>
                      <Ellipsis aria-hidden />
                    </Button>
                  </MenuTrigger>
                  <MenuContent>
                    <Tooltip label={$t("workspace.live-run.startANewRunEarlierSteps")} side="left">
                      <MenuItem onSelect={() => void rerun(i)}>
                        <RotateCcw aria-hidden />
                        {$t("workspace.live-run.reRunFromHere")}
                      </MenuItem>
                    </Tooltip>
                    <Tooltip label={$t("workspace.live-run.reRunFromHereWithA")} side="left">
                      <MenuItem
                        onSelect={() => {
                          setDraft(step.instruction ?? "");
                          setEditing(editing === i ? null : i);
                        }}
                      >
                        <Pencil aria-hidden />
                        {$t("workspace.live-run.editReRun")}
                      </MenuItem>
                    </Tooltip>
                  </MenuContent>
                </Menu>
              )}
            </span>
          </div>

          {editing === i && (
            <div className="mx-3 mb-3 rounded-lg border border-line bg-sunken p-3 sm:mx-4">
              <label className="block text-[13px] text-fg-muted" htmlFor={`edit-${i}`}>
                {$t("workspace.live-run.thisStepSInstructionForOne")}
              </label>
              <Textarea id={`edit-${i}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={5} className="mt-2 font-mono text-xs" />
              <div className="mt-2 flex items-center justify-end gap-2">
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  {$t("workspace.live-run.cancel")}
                </Button>
                <Button variant="primary" onClick={() => void rerun(i, draft)} disabled={busy || !draft.trim()}>
                  {$t("workspace.live-run.reRunWithThis")}
                </Button>
              </div>
            </div>
          )}

          {/* The body folds by animating the grid row it sits in from its
              full height to nothing — the one height animation CSS can do
              without knowing the height. */}
          <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${unfolded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
          <div className="min-h-0 overflow-hidden">
          {(unfolded || closing.has(i)) && (<div className="border-t border-line px-3 pb-4 pt-4 sm:px-4">
          <OperatorPanel now={clock} workspace={workspace} tenant={tenant} runId={run.id} step={step} stepIndex={i} />
          {/* The account's browser pod under a slim step: its reconnects,
              and — when it was lost — the re-run on full or why not. */}
          {(() => {
            // The slim go the pod was lost under is a try of its own:
            // slim (lost), then full, each with what it cost. The tries show
            // even when the last attempt left no pod note (a retry on full).
            const pod = browserPodPanel(step);
            if (!pod) return null;
            const tone = pod.tone === "bad" ? "border-danger-line bg-danger-soft text-fg" : pod.tone === "warn" ? "border-warning-line bg-warning-soft text-fg" : "border-line bg-sunken text-fg-secondary";
            return (
              <p className={`mb-3 rounded-md border px-3 py-2 text-[13px] ${tone}`}>
                {pod.line && (
                  <span className="block">
                    <span className="font-medium">{$t("workspace.live-run.browserPod")}</span> {pod.line}
                  </span>
                )}
                {pod.tries && (
                  <span className={pod.line ? "mt-0.5 block" : "block"}>
                    <span className="font-medium">{$t("workspace.live-run.tries")}</span> {pod.tries.split(" → ").map((line, n) => <Fragment key={n}>{n > 0 && " → "}{line}<EstimatedCost when={step.tries?.[n]?.costEstimated} /></Fragment>)}
                  </span>
                )}
              </p>
            );
          })()}
          {/* Configuration or code the step changed and the copy-back
              refused (FOL-96): named, so nobody wonders where the edit went. */}
          {(() => {
            const refused = stepRefused(step);
            if (!refused) return null;
            return (
              <Callout tone="warning" className="mb-3 px-3 py-2 text-[13px] text-fg">
                <span className="block"><span className="font-medium">{$t("workspace.live-run.notKept")}</span> {refused.line}</span>
                <span className="mt-0.5 block font-mono">{refused.paths.join(", ")}</span>
              </Callout>
            );
          })()}
          {/* Waiting for room to start (27 Oct 2026): no time limit, its
              place in line kept, nothing charged meanwhile. */}
          {waitsFor === "room" && step.roomWait && (
            <Callout tone="info" className="mb-3 px-3 py-2.5 text-[13px] text-fg-secondary">
              <span className="block font-medium text-info">
                {$t("workspace.live-run.waitingForRoomToStart")}{run.status === "queued" ? $t("workspace.live-run.theRunWaitsInTheQueue") : ""}{$rich("workspace.live-run.since", { localTime: $el(<LocalTime iso={step.roomWait.since} />) })}
              </span>
              <span className="block">
                {$t("workspace.live-run.startsInTurnWhenThereIs2", { part: $t("workspace.live-run.itNeedsVcpuGib", { why: step.roomWait.why, cpus: step.roomWait.cpus, memGiB: step.roomWait.memGiB }), part2: step.roomWait.diskGiB ? $t("workspace.live-run.gibDisk", { diskGiB: step.roomWait.diskGiB }) : "" })}
              </span>
            </Callout>
          )}
          {/* Its sandbox waits for a machine (9 Dec 2026): said the moment
              the cluster says so, refined when a machine is starting or the
              shared machines are full, gone once it is placed. */}
          {waitsFor === "machine" && step.placementWait && (
            <Callout tone="info" className="mb-3 px-3 py-2.5 text-[13px] text-fg-secondary">
              <span className="block font-medium text-info">{labelOf(PLACEMENT_WAIT_LABEL, step.placementWait.kind)}</span>
              <span className="block">{$rich("workspace.live-run.waitingForAMachineSince", { localTime: $el(<LocalTime iso={step.placementWait.since} />) })}</span>
            </Callout>
          )}
          {/* A `wait: event` step waits on the outside world, not a person:
              its own box, with the URL that releases it and a payload. */}
          {step.status === "awaiting-approval" && step.waitFor === "event" && !heldByHooks(step) && !(step.budgetGate && !step.budgetGate.answeredAt) && (
            <EventWaitBox workspace={workspace} tenant={tenant} runId={run.id} index={i} step={step} />
          )}
          {step.status === "awaiting-approval" && step.budgetGate && !step.budgetGate.answeredAt && (() => {
            const g = step.budgetGate;
            const typed = raises[g.id] ?? "";
            // Typed in credits at the gate's rate (USD with none); the API takes USD.
            const rate = creditsRateOf(g.creditsPerUsd);
            const typedNumber = Number(typed);
            const amount = rate !== null ? creditsToUsd(typedNumber, rate) : typedNumber;
            const valid = typed.trim() !== "" && Number.isFinite(amount) && amount >= 0.01;
            const next = valid ? Math.round((Math.max(g.spentUsd, g.ceilingUsd) + amount) * 100) / 100 : null;
            return (
              <Callout tone="warning" className="mb-4 p-3 sm:p-4" bodyClassName="space-y-3">
                <span className="flex items-center gap-2 text-sm font-medium text-fg">
                  <Hand className="size-4 shrink-0 text-warning" aria-hidden />
                  {$t("workspace.live-run.budgetGateTitle", { spent: moneyAt(g.spentUsd, g.creditsPerUsd), budget: moneyAt(g.ceilingUsd, g.creditsPerUsd) })}
                </span>
                <span className="block text-[13px] text-fg-secondary">{$t("workspace.live-run.budgetGateExplain", { steps: g.steps })}</span>
                <label className="flex flex-wrap items-center gap-2 text-[13px] text-fg-secondary">
                  {rate !== null ? $t("workspace.live-run.budgetRaiseLabelCredits") : $t("workspace.live-run.budgetRaiseLabel")}
                  <Input
                    type="number"
                    min={rate !== null ? "1" : "0.01"}
                    step={rate !== null ? "1" : "0.01"}
                    inputMode="decimal"
                    value={typed}
                    onChange={(e) => setRaises((r) => ({ ...r, [g.id]: e.target.value }))}
                    className="w-28"
                    aria-label={rate !== null ? $t("workspace.live-run.budgetRaiseLabelCredits") : $t("workspace.live-run.budgetRaiseLabel")}
                  />
                  {next !== null && <span className="text-fg-muted">{$t("workspace.live-run.budgetRaiseResult", { budget: moneyAt(next, g.creditsPerUsd) })}</span>}
                </label>
                {budgetError && <span className="block text-[13px] text-danger" role="alert">{budgetError}</span>}
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <Button size="md" variant="danger-outline" onClick={() => decideBudget("reject", g.id, i)} disabled={busy}>
                    {$t("workspace.live-run.budgetStop")}
                  </Button>
                  <Button size="md" variant="secondary" onClick={() => decideBudget("approve", g.id, i)} disabled={busy}>
                    {$t("workspace.live-run.budgetContinueOnce")}
                  </Button>
                  <Button size="md" variant="primary" onClick={() => decideBudget("approve", g.id, i, amount)} disabled={busy || !valid}>
                    {$t("workspace.live-run.budgetContinueWithMore")}
                  </Button>
                </span>
              </Callout>
            );
          })()}
          {step.status === "awaiting-approval" && (step.waitFor !== "event" || heldByHooks(step)) && !(step.budgetGate && !step.budgetGate.answeredAt) && (
            <Callout tone="warning" className="mb-4 p-3 sm:p-4" bodyClassName="space-y-3">
              <span className="flex items-center gap-2 text-sm font-medium text-fg">
                <Hand className="size-4 shrink-0 text-warning" aria-hidden />
                {heldByHooks(step) ? $t("workspace.live-run.hooksAskBeforeStart") : step.ask ? $t("workspace.live-run.thisStepAsksYou", { ask: String(step.ask) }) : startedByViewer ? $t("workspace.live-run.waitingForApprovalBeforeThisStep") : $t("workspace.live-run.waitingForYouBeforeThisStep")}
              </span>
              {/* FOL-794: which hooks hold it, and why, in their own words. */}
              {heldByHooks(step)?.map((a) => (
                <span key={a.hook} className="block break-words text-[13px] text-fg-secondary">
                  <span className="font-mono text-fg">{a.hook}</span>: {a.reason}
                </span>
              ))}
              {run.test && (
                <span className="block text-[13px] text-fg-secondary">
                  {$t("workspace.live-run.thisIsATestRunApproving")}
                </span>
              )}
              {/* What is being approved, in full, where the decision is made.
                  A gate that showed only its question sent the approver
                  scrolling through earlier steps' traces to find the post,
                  the email, the commit — and a run's first approval was
                  given without reading it. The material is the results the
                  step will receive (the nearest earlier group's replies) and
                  its instruction; rendered, not linked. */}
              {(() => {
                const gate = stepInputs(run.steps, i);
                const material = gate.results
                  ? gate.results.from
                      .map((ref) => ({ ref, text: run.steps[ref.index]?.result ?? "" }))
                      .filter((m) => m.text.trim())
                  : [];
                // Files the gate's question or its material name under
                // storage/ — a thumbnail a step is about to publish, or the
                // proposal a step is about to apply — are shown, not linked:
                // "the brief is at storage/proposal.md, reply GO" used to
                // send the approver to another page to read what they were
                // approving. Pictures render as pictures, text files as
                // markdown, from the store, which serves both inline.
                // Declared first (`preview:` on the step, resolved when the run
                // parked), then whatever the question or the material names.
                const named = `${step.ask ?? ""}\n${material.map((m) => m.text).join("\n")}`;
                const declared = step.previewFiles ?? [];
                const isImage = (p: string) => /\.(?:jpe?g|png|webp|gif)$/i.test(p);
                const isDoc = (p: string) => /\.(?:mdx?|txt|csv|json)$/i.test(p);
                const images = Array.from(new Set([
                  ...declared.filter(isImage),
                  ...Array.from(named.matchAll(/(?:\.\.\/\.\.\/)?storage\/([\w./-]+?\.(?:jpe?g|png|webp|gif))\b/gi), (m) => m[1]),
                ])).slice(0, 6);
                const docs = Array.from(new Set([
                  ...declared.filter(isDoc),
                  ...Array.from(named.matchAll(/(?:\.\.\/\.\.\/)?storage\/([\w./-]+?\.(?:mdx?|txt|csv|json))\b/gi), (m) => m[1]),
                ])).slice(0, 4);
                const imageSrc = (rel: string) =>
                  `/v1/projects/${encodeURIComponent(workspace)}/storage/download?path=${encodeURIComponent(rel)}&inline=1`;
                return (
                  <div className="rounded-md border border-line bg-surface p-3">
                    <div className="mb-1.5 text-[13px] font-medium text-fg">{$t("workspace.live-run.whatThisStepWillActOn")}</div>
                    {gate.instruction && (
                      <p className="mb-2 text-[13px] italic text-fg-tertiary">{gate.instruction}</p>
                    )}
                    {images.length > 0 && (
                      <div className="mb-3 flex flex-wrap gap-3">
                        {images.map((rel) => (
                          <figure key={rel} className="max-w-xs">
                            {/* eslint-disable-next-line @next/next/no-img-element -- a workspace file, not a static asset */}
                            <img src={imageSrc(rel)} alt={rel} className="rounded-md border border-line" />
                            <figcaption className="mt-1 font-mono text-xs text-fg-muted">{rel}</figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                    {docs.map((rel) => (
                      <GateDocument key={rel} workspace={workspace} tenant={tenant} rel={rel} src={imageSrc(rel)} />
                    ))}
                    {material.length === 0 ? (
                      <p className="text-[13px] text-fg-muted">{$t("workspace.live-run.noEarlierResultReachesThisStep")}</p>
                    ) : (
                      <div className="space-y-3">
                        {material.map(({ ref, text }) => (
                          <div key={ref.index}>
                            <div className="mb-1 text-xs text-fg-muted">
                              {$t("workspace.live-run.step5", { index: ref.index + 1, agent: ref.agent })}
                              {ref.item && <span className="text-fg-subtle"> ({ref.item.slice(0, 60)})</span>}
                            </div>
                            <div className="max-h-[32rem] overflow-y-auto rounded-md border border-line bg-sunken px-3 py-2">
                              <Markdown text={text} className="text-sm text-fg" />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
              {/* The gate is also where you steer: anything typed here reaches
                  the step as operator guidance if approved, or lands on the
                  record as the reason if rejected.

                  A SmartTextarea, because what is typed here is expanded the
                  same way a step's instruction is — [[dead-ends]] becomes a
                  path before the model sees it. Offering the completions is
                  what makes that discoverable; without them the one syntax
                  the workspace teaches was missing at the one moment a person
                  is actually writing an instruction by hand. `path` is a flow
                  so the vocabulary is a flow's. */}
              <SmartTextarea
                workspace={workspace}
                tenant={tenant}
                path={$t("workspace.live-run.flowsMd", { v0: String(run.flow ?? "flow") })}
                label={gateAsks(step) === "answer" ? $t("workspace.live-run.yourAnswerItReachesTheStep") : startedByViewer ? $t("workspace.live-run.whyYouReject") : $t("workspace.live-run.optionalGuidanceForThisStepIf")}
                value={notes[i] ?? ""}
                onChange={(next) => setNotes((n) => ({ ...n, [i]: next }))}
                placeholder={gateAsks(step) === "answer" ? $t("workspace.live-run.yourAnswerItReachesTheStep") : startedByViewer ? $t("workspace.live-run.whyYouReject") : $t("workspace.live-run.optionalGuidanceForThisStepIf")}
                rows={2}
                className={cn(inputBase, "py-2 text-[13px]")}
              />
              <GateActions
                asks={gateAsks(step)}
                startedByViewer={startedByViewer}
                answered={(notes[i] ?? "").trim() !== ""}
                busy={busy}
                onDecide={(decision) => void decide(decision, i)}
              />
            </Callout>
          )}
          {/* A refused decision stays said after its gate closed, beside the
              opening it was for — never beside one that opened since. */}
          {gateError[i] && (step.status !== "awaiting-approval" || (step.gate?.id ?? null) === gateError[i].gate) && (
            <span className="block text-[13px] text-danger" role="alert">{gateError[i].text}</span>
          )}

          {/* What went in and what came out, as facts beside each other —
              the trace below is the working, this is the answer to "what
              did this step do" without reading it. Both columns come from
              the record (step-io-model.ts); the files come from the archive
              the run wrote when it finished. */}
          {(() => {
            const io = stepInputs(run.steps, i);
            const out = stepOutputs(step);
            const files = outputs.filter((f) => f.agent === step.agent);
            const span = stepSpan(step, clock);
            const durationMs = span ? span.end - span.start : null;
            const stepLive = step.status === "running";
            const notYet = step.status === "pending" || step.status === "awaiting-approval";
            const jsonText = out.data !== undefined ? JSON.stringify(out.data, null, 2) : null;
            const jsonLines = jsonText ? jsonText.split("\n") : [];
            const jsonOpen = open[`${i}:data`] ?? false;
            const answerOpen = open[`${i}:answer`] ?? false;
            const stepLink = (ref: StepRef, j: number) => (
              <span key={ref.index}>
                {j > 0 && ", "}
                <button
                  type="button"
                  onClick={() => showStep(ref.index)}
                  className="font-medium text-fg-secondary underline-offset-2 hover:underline"
                >
                  {$t("workspace.live-run.step6", { index: ref.index + 1, agent: ref.agent })}
                </button>
                {ref.item && <span className="text-fg-subtle"> ({ref.item.slice(0, 40)})</span>}
              </span>
            );
            // Path refusals are shown as a number because each one is a
            // wasted turn: an agent that reaches outside its workspace fifteen
            // times is one that does not know where it is, and the fix is a
            // path in its prompt, not a bigger model.
            const denied = deniedPaths(step);
            const cost = step.costUsd != null ? costAt(step.costUsd, creditsPerUsd) : null;
            const usage = [
              fmtTokenLine(step.tokens),
              typeof step.turns === "number" ? $t("workspace.live-run.nTurns", { n: step.turns }) : null,
              durationMs != null && durationMs > 0 ? fmtDur(durationMs) : null,
              denied ? $t("workspace.live-run.pathRefused", { denied: denied, v1: denied }) : null,
            ].filter(Boolean);
            // A step that wrote much of its input to the prompt cache says
            // which layer of its prompt changed since the agent's last step
            // — "memory changed" — instead of leaving a person to guess.
            const cacheNote = promptCacheNote(run.steps, i);
            return (
              <div>
                <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                <IoPanel label={$t("workspace.live-run.in")}>
                  <IoRow k="instruction">
                    {io.instruction ? (
                      <span className="italic text-fg-tertiary">{io.instruction}</span>
                    ) : (
                      <span className="text-fg-subtle">{$t("workspace.live-run.noneTheAgentRunsOnIts")}</span>
                    )}
                  </IoRow>
                  {io.item && <IoRow k="item">{io.item}</IoRow>}
                  <IoRow k={$t("workspace.live-run.resultsOf")}>
                    {io.results ? (
                      io.results.from.map(stepLink)
                    ) : (
                      <span className="text-fg-subtle">{io.first ? $t("workspace.live-run.nothingFirstGroup") : $t("workspace.live-run.nothingNoEarlierStepProducedA")}</span>
                    )}
                  </IoRow>
                  {io.data && <IoRow k={$t("workspace.live-run.dataFrom")}>{io.data.from.map(stepLink)}</IoRow>}
                  {io.event && (
                    <IoRow k="event">
                      <Tooltip label={io.event.length > 200 ? io.event : undefined}>
                        <span className="break-all font-mono text-[11px]">
                          {io.event.length > 200 ? `${io.event.slice(0, 199)}…` : io.event}
                        </span>
                      </Tooltip>
                    </IoRow>
                  )}
                  {io.note && (
                    <IoRow k={io.ask ? "answer" : "guidance"}>
                      {io.ask && <span className="text-fg-subtle">{$t("workspace.live-run.to", { ask: io.ask })}{" "}</span>}
                      {io.note}
                    </IoRow>
                  )}
                  {io.carriedFrom && (
                    <IoRow k="carried">
                      <span className="text-fg-subtle">{$t("workspace.live-run.fromRun")}{" "}</span>
                      <span className="font-mono">{io.carriedFrom}</span>
                      <span className="text-fg-subtle">{" "}{$t("workspace.live-run.notRunAgain")}</span>
                    </IoRow>
                  )}
                  {io.reusedFrom && (
                    <IoRow k="reused">
                      <span className="text-fg-subtle">{$t("workspace.live-run.reusedAnswer", { run: io.reusedFrom.run, step: io.reusedFrom.step })}</span>
                    </IoRow>
                  )}
                </IoPanel>
                <IoPanel label={$t("workspace.live-run.out")}>
                  {out.skipReason && <IoRow k="skipped">{out.skipReason}</IoRow>}
                  {stepLive && (
                    <IoRow k="headline">
                      <span className="text-info">{$t("workspace.live-run.working")}</span>
                    </IoRow>
                  )}
                  {notYet && !out.skipReason && (
                    <IoRow k="headline">
                      <span className="text-fg-subtle">{$t("workspace.live-run.notYetRun")}</span>
                    </IoRow>
                  )}
                  {out.headline && !stepLive && (
                    <IoRow k="headline">
                      <span className="text-fg">{out.headline}</span>
                      {out.answer && (
                        <button
                          type="button"
                          onClick={() => toggle(`${i}:answer`)}
                          className="ms-2 text-[11px] font-medium text-fg-muted underline-offset-2 hover:underline"
                        >
                          {answerOpen ? $t("workspace.live-run.hideFullAnswer") : $t("workspace.live-run.fullAnswer")}
                        </button>
                      )}
                      {out.answer && answerOpen && (
                        <div className="mt-1.5 max-h-72 overflow-auto rounded-md border border-line bg-surface px-2 py-1.5">
                          <Markdown text={out.answer} className="text-fg" />
                        </div>
                      )}
                    </IoRow>
                  )}
                  {jsonText && (
                    <IoRow k="data">
                      <pre className="max-h-72 overflow-auto rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-[11px] leading-snug text-fg">
                        {jsonOpen || jsonLines.length <= 12 ? jsonText : jsonLines.slice(0, 12).join("\n")}
                      </pre>
                      {jsonLines.length > 12 && (
                        <button
                          type="button"
                          onClick={() => toggle(`${i}:data`)}
                          className="mt-1 text-[11px] font-medium text-fg-muted underline-offset-2 hover:underline"
                        >
                          {jsonOpen ? $t("workspace.live-run.showLess") : $t("workspace.live-run.showAllLines", { length: jsonLines.length })}
                        </button>
                      )}
                    </IoRow>
                  )}
                  {files.length > 0 && (
                    <IoRow k="files">
                      <ul className="space-y-0.5">
                        {files.map((f) => (
                          <li key={f.path} className="truncate">
                            <a
                              href={`/v1/projects/${workspace}/runs/${run.id}/archive?agent=${encodeURIComponent(f.agent)}&path=${encodeURIComponent(f.path)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-mono text-[11px] text-fg-secondary underline-offset-2 hover:underline"
                            >
                              {f.path}
                            </a>
                            <span className="ms-1.5 text-xs tabular-nums text-fg-muted">{fmtBytes(f.bytes)}</span>
                          </li>
                        ))}
                      </ul>
                    </IoRow>
                  )}
                  {out.error && (
                    <IoRow k="error">
                      <span className="text-danger">{out.error}</span>
                    </IoRow>
                  )}
                  {(cost || usage.length > 0) && (
                    <IoRow k="usage">
                      <span className="tabular-nums text-fg-muted">{cost}{cost && <EstimatedCost when={step.costEstimated} />}{cost && usage.length > 0 && " · "}{usage.join(" · ")}</span>
                    </IoRow>
                  )}
                  {cacheNote && (
                    <IoRow k={$t("workspace.live-run.promptCache")}>
                      <span className="text-fg-muted">{cacheNote}</span>
                    </IoRow>
                  )}
                  {(step.calls?.length ?? 0) > 0 && (
                    <IoRow k={$t("workspace.live-run.modelCalls")}>
                      <Disclosure summaryClassName="text-fg-muted hover:text-fg" summary={<>{$t("workspace.live-run.callsSlowestLargest", { n: step.calls!.length, slowest: fmtDur(Math.max(...step.calls!.map((c) => c.ms))), largest: fmtCount(Math.max(...step.calls!.map((c) => c.tokens.input))) })}</>}>
                        <ol className="mt-1 space-y-0.5 font-mono text-[11px] tabular-nums text-fg-muted">
                          {step.calls!.map((c) => (
                            <Tooltip key={c.id} label={c.id}>
                            <li>
                              {digits(c.n)}. {c.model ?? $t("workspace.live-run.model")}
                              {c.subagent ? ` ↳ ${c.subagent}` : ""}{" "}{$t("workspace.live-run.in2", { fmtDur: fmtDur(c.ms), fmtCount: fmtCount(c.tokens.input) })}
                              {c.tokens.input > 0 && c.tokens.cacheRead > 0 ? $t("workspace.live-run.cached", { v0: Math.round((100 * c.tokens.cacheRead) / c.tokens.input) }) : ""}{" "}{$t("workspace.live-run.out2", { fmtCount: fmtCount(c.tokens.output) })}
                              {c.stop ? ` · ${c.stop}` : ""}
                              {c.tools ? $t("workspace.live-run.tool", { tools: c.tools, v1: c.tools }) : ""}
                            </li>
                            </Tooltip>
                          ))}
                        </ol>
                      </Disclosure>
                    </IoRow>
                  )}
                </IoPanel>
                </div>
                {/* The step's browser: live while it runs (web browse
                    streams it), then its recording and screenshots. */}
                <div id={`browser-${run.id}-${i}`} tabIndex={-1} className="scroll-mt-20">
                <BrowserTheater
                  needsYou={help?.browser ? { question: help.id, ...help.browser } : undefined}
                  workspace={workspace}
                  runId={run.id}
                  agent={step.agent}
                  key={step.attemptId ?? i}
                  active={stepLive}
                  mayControl={mayControl && run.status === "running"}
                  step={step}
                  now={clock}
                  files={files}
                  hrefOf={(f) => `/v1/projects/${workspace}/runs/${run.id}/archive?agent=${encodeURIComponent(f.agent)}&path=${encodeURIComponent(f.path)}`}
                />
                </div>
              </div>
            );
          })()}

          <TraceView
            events={traceEvents(step)}
            running={step.status === "running"}
            tenant={tenant}
            callRun={{ workspace, runId: run.id }}
            boxRef={(el) => {
              if (el) boxRefs.current.set(i, el);
              else boxRefs.current.delete(i);
            }}
            onScroll={(e) => {
              const el = e.currentTarget;
              boxStuck.current.set(i, el.scrollHeight - el.scrollTop - el.clientHeight < 40);
            }}
          />
          </div>)}
          </div>
          </div>
        </div>
        );
      })}

      {run.steps.length === 0 && <EmptyState compact title={$t("workspace.live-run.noSteps")} description={$t("workspace.live-run.thisRunHasNoStepsOn")} />}
      </section>
      <div ref={bottomRef} />
    </div>
  );
}

// The two columns on a step card. A panel is a labelled box; a row is one
// fact in it, the name in the margin and the value beside it, so five facts
// read as a list and not as a paragraph.
function IoPanel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-sunken px-3 py-2.5">
      <div className="mb-1.5 text-[13px] font-medium text-fg-secondary">{label}</div>
      <dl className="space-y-1">{children}</dl>
    </div>
  );
}

/** "12.3k", "840" — a token count at a glance. */
function fmtCount(n: number): string {
  return figure(n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));
}

function IoRow({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2 text-xs leading-relaxed">
      <dt className="truncate text-fg-muted">{k}</dt>
      <dd className="min-w-0 break-words text-fg-secondary">{children}</dd>
    </div>
  );
}


/**
 * A storage/ text file a gate names, fetched and rendered where the decision
 * is made. Markdown renders; anything else is shown as it is. A file the
 * store does not have yet (a run that parked before this platform stored
 * files at a park) says so rather than showing nothing.
 */
function GateDocument({ workspace, tenant, rel, src }: { workspace: string; tenant: string; rel: string; src: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let live = true;
    fetch(src, { headers: { "x-foldrun-organization": tenant } })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? $t("workspace.live-run.notInTheFileStoreYet") : `HTTP ${res.status}`);
        return res.text();
      })
      .then((t) => { if (live) setText(t); })
      .catch((err) => { if (live) setFailed(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [src, tenant, workspace]);
  const isMarkdown = /\.mdx?$/i.test(rel);
  return (
    <div className="mb-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="mb-1 inline-flex items-center gap-1 font-mono text-xs text-fg-muted hover:text-fg">
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} aria-hidden /> {rel}
        {failed && <span className="ms-2 text-warning">({failed})</span>}
      </button>
      {open && text !== null && (
        <div className="max-h-[32rem] overflow-y-auto rounded-md border border-line bg-sunken px-3 py-2">
          {isMarkdown
            ? <Markdown text={text} className="text-sm text-fg" />
            : <pre className="whitespace-pre-wrap break-words text-xs text-fg">{text}</pre>}
        </div>
      )}
    </div>
  );
}

/** A step's money in its header (FOL-658): what it was charged once the run
 *  settled, else its estimate so far; the providers' price of its tokens in
 *  the tooltip, with why when that price is an estimate. Without money from the page (an older record), the token
 *  price as before. */
function StepMoneyChip({ money, costUsd, estimated, perUsd }: { money?: StepMoney; costUsd: number | null; estimated?: boolean; perUsd: number | null }) {
  if (!money) return costUsd != null ? <span>{costAt(costUsd, perUsd)}<EstimatedCost when={estimated} /></span> : null;
  const cost = costUsd != null ? costAt(costUsd, perUsd) : "—";
  const why = estimated && costUsd != null ? <span className="mt-1 block">{estimatedCostHelp()}</span> : null;
  if (money.chargedUsd !== null) {
    return (
      <Tooltip label={<>{$t("workspace.live-run.stepChargedHelp", { cost })}{why}</>}>
        <span>{$t("workspace.live-run.stepCharged", { amount: moneyAt(money.chargedUsd, perUsd, { dp: 4, tenths: true }) })}</span>
      </Tooltip>
    );
  }
  if (!(money.estimatedUsd > 0) && costUsd == null) return null;
  return (
    <Tooltip label={<>{$t("workspace.live-run.stepEstimatedHelp", { cost })}{why}</>}>
      <span>{$t("workspace.live-run.stepEstimated", { amount: moneyAt(money.estimatedUsd, perUsd, { dp: 4, tenths: true }) })}</span>
    </Tooltip>
  );
}
