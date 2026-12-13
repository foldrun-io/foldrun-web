"use client";

import { graphAriaLabels } from "@/components/graph-aria";
import { labelOf, RUN_STATUS_LABEL } from "@/components/value-labels";

// The flow canvas: the same flow the list board shows, drawn left to right —
// the trigger, then one column per group, parallel steps stacked, each step
// with its agent's team hung beneath it.
//
// The layout is derived from the markdown on every render
// (components/flow-canvas-model.ts). Nothing about positions is saved: a
// dragged node snaps to a valid place and the MARKDOWN is written, or the
// drop is refused with a reason and the node goes back. Every write is a
// small request whose edit is core's (flow-patterns.ts) — a pattern into the
// flow file, a team change into an agent file — then the page re-renders
// from the file.
//
// Over that drawing: the run (a live one followed over its stream, or one
// picked from the run strip) coloured onto each step, the newest finished
// run's status/time/cost on idle nodes, a menu per step (run from here, test
// alone, pause before, duplicate, copy, delete), undo/redo of every flow
// edit made here, multi-select, a command palette (Cmd+K) with keyboard
// shortcuts, a minimap, and parallel groups folded into one summary node.
// Every one of those either writes the markdown or is a view choice that is
// never saved; none keeps positions or a side file.

import { $rich, $t, localized, localizedList } from "@/i18n";
import "@xyflow/react/dist/style.css";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  ReactFlow,
  ReactFlowProvider,
  Handle,
  Position,
  BaseEdge,
  EdgeLabelRenderer,
  Controls,
  ControlButton,
  MiniMap,
  ViewportPortal,
  MarkerType,
  useReactFlow,
  type Node,
  type Edge,
  type EdgeProps,
  type NodeProps,
  type NodeChangeset,
} from "@xyflow/react";
import type { FlowStep } from "@/lib/store";
import { Chip as KitChip, Tag } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { humanSchedule } from "@/components/schedule-human";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Clock, Command as CommandIcon, Hand, HelpCircle, Map as MapIcon, MessageCircleQuestion, Redo2, ShieldAlert, Undo2 } from "lucide-react";
import {
  buildCanvas,
  dropTarget,
  describeDrop,
  planMove,
  planMoveMany,
  runStepsToNodes,
  pickRuns,
  stepElapsed,
  humanSecs,
  stepsMarkdown,
  looksLikeSteps,
  recordEdit,
  planUndo,
  planRedo,
  emptyHistory,
  fitViewport,
  placeLabel,
  COL_GAP,
  NODE_W,
  type AgentTeam,
  type CanvasWarning,
  type CanvasNode,
  type CanvasEdge,
  type DropTarget,
  type StepNodeData,
  type SummaryNodeData,
  type StepRunView,
  type StepRunStatus,
  type RunLite,
  type History,
  type Chip,
  type Gate,
} from "@/components/flow-canvas-model";
import { useRunOverlay } from "./use-run-overlay";
import { FIND_EVENT } from "@/components/find";
import { AgentRules } from "./agent-rules";
import { LINE_PATTERNS, type LinePattern } from "@/components/agent-rules-model";
import { staleFlow } from "@/components/flow-write";
import { removalImpact } from "@/lib/step-removal";
import { TriggerEditor } from "./trigger-editor";
import { usePrompt, type PromptField } from "@foldrun/ui/react/prompt";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@foldrun/ui/react/dialog";
import { Kbd } from "@foldrun/ui/react/input";
import { usdDp } from "@/components/money";

// ---------- palette ----------

type Pattern =
  | "chain" | "parallel" | "router" | "fanout" | "loop" | "approve" | "ask" | "wait" | "rescue" | "command" | "workers" | "consult" | "subflow";

type Payload = { kind: "agent"; name: string } | { kind: "pattern"; pattern: Pattern };

/** Where a palette block goes: between two agents (its own place), beside
 *  one (the same place, side by side), on one (a rule of that line, opened in
 *  the rules panel), or on its team (its own file's subagents:/agents:). */
type Where = "between" | "beside" | "on" | "team";

const PALETTE: { where: Where; title: string; help: string; items: { pattern: Pattern; label: string; hint: string }[] }[] = localizedList(() => [
  {
    where: "between",
    title: $t("workspace.flows-flow-canvas.paletteBetween"),
    help: $t("workspace.flows-flow-canvas.paletteBetweenHelp"),
    items: [
      { pattern: "chain", label: $t("workspace.flows-flow-canvas.patternChain"), hint: $t("workspace.flows-flow-canvas.patternChainHint") },
      { pattern: "router", label: $t("workspace.flows-flow-canvas.patternRouter"), hint: $t("workspace.flows-flow-canvas.patternRouterHint") },
      { pattern: "subflow", label: $t("workspace.flows-flow-canvas.patternSubflow"), hint: $t("workspace.flows-flow-canvas.patternSubflowHint") },
    ],
  },
  {
    where: "beside",
    title: $t("workspace.flows-flow-canvas.paletteBeside"),
    help: $t("workspace.flows-flow-canvas.paletteBesideHelp"),
    items: [{ pattern: "parallel", label: $t("workspace.flows-flow-canvas.patternParallel"), hint: $t("workspace.flows-flow-canvas.patternParallelHint") }],
  },
  {
    where: "on",
    title: $t("workspace.flows-flow-canvas.paletteOn"),
    help: $t("workspace.flows-flow-canvas.paletteOnHelp"),
    items: [
      { pattern: "fanout", label: $t("workspace.flows-flow-canvas.patternFanout"), hint: $t("workspace.flows-flow-canvas.patternFanoutHint") },
      { pattern: "loop", label: $t("workspace.flows-flow-canvas.patternLoop"), hint: $t("workspace.flows-flow-canvas.patternLoopHint") },
      { pattern: "rescue", label: $t("workspace.flows-flow-canvas.patternRescue"), hint: $t("workspace.flows-flow-canvas.patternRescueHint") },
      { pattern: "approve", label: $t("workspace.flows-flow-canvas.patternApprove"), hint: $t("workspace.flows-flow-canvas.patternApproveHint") },
      { pattern: "ask", label: $t("workspace.flows-flow-canvas.patternAsk"), hint: $t("workspace.flows-flow-canvas.patternAskHint") },
      { pattern: "wait", label: $t("workspace.flows-flow-canvas.patternWait"), hint: $t("workspace.flows-flow-canvas.patternWaitHint") },
      { pattern: "command", label: $t("workspace.flows-flow-canvas.patternCommand"), hint: $t("workspace.flows-flow-canvas.patternCommandHint") },
    ],
  },
  {
    where: "team",
    title: $t("workspace.flows-flow-canvas.paletteTeam"),
    help: $t("workspace.flows-flow-canvas.paletteTeamHelp"),
    items: [
      { pattern: "workers", label: $t("workspace.flows-flow-canvas.patternWorkers"), hint: $t("workspace.flows-flow-canvas.patternWorkersHint") },
      { pattern: "consult", label: $t("workspace.flows-flow-canvas.patternConsult"), hint: $t("workspace.flows-flow-canvas.patternConsultHint") },
    ],
  },
]);
const patternLabel = (p: Pattern) => PALETTE.flatMap((g) => g.items).find((x) => x.pattern === p)?.label ?? p;
const isLinePattern = (p: Pattern): p is LinePattern => (LINE_PATTERNS as readonly string[]).includes(p);

// ---------- node components ----------

interface Ctx {
  payload: () => Payload | null;
  dropOnStep: (index: number, zone: "body" | "sub" | "consult") => void;
  hover: (id: string | null) => void;
  hovered: string | null;
  openRules: (index: number) => void;
  removeStep: (index: number) => void;
  openTrigger: () => void;
  openMenu: (index: number, at: { x: number; y: number }) => void;
  unfold: (group: number) => void;
}
const CanvasCtx = createContext<Ctx | null>(null);
const useCtx = () => useContext(CanvasCtx)!;

// The margin around a fitted flow. React Flow 13 reads a bare number as
// pixels; the 0.06 used before (12.x units: the flow drawn at 1/1.06 of the
// pane) is 0.06 / (2 × 1.06) ≈ 2.83% on each side.
const FIT_PADDING = "2.83%";

const HIDDEN_HANDLE = { opacity: 0, width: 6, height: 6, minWidth: 0, minHeight: 0, border: 0, pointerEvents: "none" as const };

const CHIP_TONE: Record<Chip["tone"], string> = {
  default: "bg-muted text-fg-secondary",
  warning: "bg-orange-100 text-orange-800",
  info: "bg-blue-50 text-blue-800",
  success: "bg-green-100 text-green-800",
  error: "bg-red-100 text-red-800",
};

// ---------- run status, drawn ----------

type RunMode = "watch" | "last";

const STATUS_WORD: Record<StepRunStatus, string> = localized(() => ({
  pending: "pending",
  running: "running",
  completed: "done",
  failed: "failed",
  skipped: "skipped",
  "awaiting-approval": $t("workspace.flows-flow-canvas.waitingForYou"),
}));
const STATUS_DOT: Record<StepRunStatus, string> = {
  pending: "bg-gray-300",
  running: "bg-sky-500 animate-pulse",
  completed: "bg-emerald-500",
  failed: "bg-red-500",
  skipped: "bg-gray-300",
  "awaiting-approval": "bg-amber-500",
};
/** A watched run paints the node; the last run only labels it. */
const STATUS_NODE: Record<StepRunStatus, string> = {
  pending: "opacity-75",
  running: "!border-sky-500 ring-2 ring-sky-200",
  completed: "!border-emerald-500 bg-emerald-50/50",
  failed: "!border-red-500 bg-red-50/60",
  skipped: "border-dashed opacity-60",
  "awaiting-approval": "!border-amber-500 ring-2 ring-amber-200 bg-amber-50/60",
};
const STATUS_HEX: Record<StepRunStatus, string> = {
  pending: "var(--color-gray-300)",
  running: "var(--color-sky-500)",
  completed: "var(--color-emerald-500)",
  failed: "var(--color-red-500)",
  skipped: "var(--color-gray-200)",
  "awaiting-approval": "var(--color-amber-500)",
};

const money = (n: number) => (n < 0.01 && n > 0 ? "<$0.01" : usdDp(n, 2));

/** The strip above a step: its status in the run, how long, what it cost. */
function RunStrip({ v, mode, now }: { v: StepRunView; mode: RunMode; now: number }) {
  const secs = stepElapsed(v, now);
  const tip = [
    `${mode === "watch" ? $t("workspace.flows-flow-canvas.thisRun") : $t("workspace.flows-flow-canvas.lastRun")}: ${STATUS_WORD[v.status]}`,
    v.carried ? $t("workspace.flows-flow-canvas.carriedFromAnEarlierRun") : null,
    v.skipReason ?? null,
    v.extras.length ? $t("workspace.flows-flow-canvas.alsoRan", { v0: String(v.extras.join(", ")) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const chip = `inline-flex h-4 items-center gap-1 rounded px-1 text-[10px] font-medium leading-none ${
    mode === "watch" ? "bg-surface text-fg-secondary shadow-sm ring-1 ring-line" : "bg-muted/90 text-fg-muted"
  }`;
  return (
    <Tooltip label={tip}>
    <div className="pointer-events-auto absolute bottom-full start-0 mb-1 flex max-w-full items-center gap-1" data-run-strip={v.status}>
      <span className={chip}>
        <span aria-hidden className={`inline-block h-1.5 w-1.5 rounded-full ${STATUS_DOT[v.status]}`} />
        {mode === "last" ? `last: ${STATUS_WORD[v.status]}` : STATUS_WORD[v.status]}
      </span>
      {secs != null && <span className={`${chip} tabular-nums`}>{humanSecs(secs)}</span>}
      {v.costUsd != null && v.costUsd > 0 && <span className={`${chip} tabular-nums`}>{money(v.costUsd)}</span>}
      {v.instances && (
        <Tooltip label={$t("workspace.flows-flow-canvas.ofItemsDone", { done: String(v.instances.done), total: String(v.instances.total), v2: String(v.instances.failed ? $t("workspace.flows-flow-canvas.failed", { failed: String(v.instances.failed) }) : "") })}>
          <span className={chip}>
            {v.instances.done}/{v.instances.total}
          </span>
        </Tooltip>
      )}
      {v.extras.length > 0 && <span className={chip}>+{v.extras.length}</span>}
    </div>
    </Tooltip>
  );
}

type RunData = { run: StepRunView | null; runMode: RunMode | null; now: number };
type StepRF = Node<StepNodeData & { h: number } & RunData, "step">;
type SummaryRF = Node<SummaryNodeData & { h: number; runs: (StepRunView | null)[]; runMode: RunMode | null }, "summary">;
type ChildRF = Node<{ name: string; parent: number; owner: string; missing: boolean; problem: string | null; kind: "sub" | "consult" | "rescuer" }, "child">;
type TriggerRF = Node<{ trigger: string; schedule: string | null }, "trigger">;

function acceptDrag(e: DragEvent, ok: boolean) {
  if (!ok) return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = "copy";
}

const GATE_ICON: Record<Gate["kind"], typeof Hand> = { approve: Hand, ask: MessageCircleQuestion, wait: Clock, hook: ShieldAlert };

function StepNode({ id, data, selected }: NodeProps<StepRF>) {
  const ctx = useCtx();
  const s = data.step;
  const name = s.subflow ? `flow: ${s.subflow}` : s.agent;
  const errors = data.problems.filter((p) => p.level === "error").length;
  // One drop zone, the card: an agent goes beside it, a line pattern opens
  // its rules, Workers / Consult open the rules panel's Team group.
  const zone = {
    onDragOver: (e: DragEvent) => {
      const p = ctx.payload();
      const ok = !!p && (p.kind === "agent" || (p.kind === "pattern" && ["fanout", "loop", "approve", "ask", "wait", "rescue", "command", "parallel", "workers", "consult"].includes(p.pattern)));
      acceptDrag(e, ok);
      if (ok) ctx.hover(`${id}:body`);
    },
    onDragLeave: () => ctx.hover(null),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      ctx.hover(null);
      ctx.dropOnStep(data.index, "body");
    },
  };
  const lit = ctx.hovered === `${id}:body`;
  const paint = data.run && data.runMode === "watch" ? STATUS_NODE[data.run.status] : "";
  const [number] = data.label.split(" · ");
  const worst = data.problems[0];
  const action = `nodrag shrink-0 rounded px-1.5 text-base leading-none text-fg-subtle focus-visible:opacity-100 focus-visible:outline-2 group-hover/step:opacity-100 group-focus-within/step:opacity-100 ${selected ? "opacity-100" : "opacity-0"}`;
  return (
    <div
      {...zone}
      style={{ width: NODE_W, height: data.h }}
      data-step={data.index}
      data-run-status={data.run?.status ?? undefined}
      className={`group/step relative flex flex-col rounded-xl border bg-surface px-3.5 py-2 text-start shadow-sm transition-shadow ${
        s.subflow ? "border-dashed border-emerald-500" : errors ? "border-red-400" : "border-line-strong"
      } ${paint} ${selected ? "!ring-2 !ring-gray-900" : ""} ${lit ? "ring-2 ring-sky-500" : ""}`}
    >
      {data.run && data.runMode && <RunStrip v={data.run} mode={data.runMode} now={data.now} />}
      {/* Fan-out: the agent runs once per item, so it is drawn as a stack. */}
      {data.fanOut && (
        <>
          <span aria-hidden className="absolute inset-0 -z-10 translate-x-1.5 translate-y-1.5 rounded-xl border border-line-strong bg-surface" />
          <span aria-hidden className="absolute inset-0 -z-20 translate-x-3 translate-y-3 rounded-xl border border-line bg-surface" />
        </>
      )}
      <Handle type="target" position={Position.Left} id="in" style={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Right} id="out" style={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Top} id="loop-out" style={{ ...HIDDEN_HANDLE, left: "70%" }} />
      <Handle type="target" position={Position.Top} id="loop-in" style={{ ...HIDDEN_HANDLE, left: "30%" }} />
      <Handle type="source" position={Position.Bottom} id="team" style={{ ...HIDDEN_HANDLE, left: 24 }} />

      {/* The gates: what stands before this agent runs, where the run reaches it. */}
      {data.gates.length > 0 && (
        <div className="-mx-1 mb-1.5 flex h-6 items-center gap-1 overflow-hidden" data-gates>
          {data.gates.map((g, i) => {
            const Icon = GATE_ICON[g.kind];
            return (
              <KitChip key={i} tone="warn" hint={g.title ?? g.label} className="min-w-0 shrink">
                <Icon aria-hidden />
                <span className="truncate">{g.label}</span>
              </KitChip>
            );
          })}
        </div>
      )}
      <div className="flex h-7 items-center gap-1">
        <Tooltip label={data.label}>
          <span className={`min-w-0 truncate text-[15px] font-semibold ${s.subflow ? "text-emerald-700" : "text-fg"}`}>
            <span className="font-mono text-[13px] font-normal text-fg-subtle">{number} · </span>
            {name}
          </span>
        </Tooltip>
        {data.missing && <KitChip tone="bad" className="h-5 px-1.5 text-[11px]">{$t("workspace.flows-flow-canvas.notFound")}</KitChip>}
        {/* Its menu and delete: on hover, on keyboard focus, always on the
            selected card — right-click and Delete do the same. */}
        <Tooltip label={$t("workspace.flows-flow-canvas.runFromHereTestAlonePause")}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              ctx.openMenu(data.index, { x: r.right, y: r.bottom + 2 });
            }}
            aria-label={$t("workspace.flows-flow-canvas.actionsFor", { label: data.label })}
            aria-haspopup="menu"
            className={`${action} ms-auto hover:bg-muted hover:text-fg focus-visible:outline-gray-500`}
          >
            ⋯
          </button>
        </Tooltip>
        <Tooltip label={$t("workspace.flows-flow-canvas.deleteThisAgent", { subflow: s.subflow ? "yes" : "no", agent: s.agent ?? "" })}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              ctx.removeStep(data.index);
            }}
            aria-label={$t("workspace.flows-flow-canvas.removeLabel", { label: data.label })}
            className={`${action} hover:bg-red-50 hover:text-red-700 focus-visible:outline-red-500`}
          >
            ×
          </button>
        </Tooltip>
      </div>
      {s.instruction && (
        <Tooltip label={s.instruction}>
          <p className="line-clamp-2 h-10 text-[13px] leading-5 text-fg-muted">{s.instruction}</p>
        </Tooltip>
      )}
      {data.chips.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" data-badges>
          {data.chips.map((c) => (
            <Tooltip key={c.label} label={c.title ?? c.label}>
              <span className={`inline-flex h-5 max-w-full items-center truncate rounded-md px-2 text-xs font-medium ${CHIP_TONE[c.tone]}`}>
                {c.label}
              </span>
            </Tooltip>
          ))}
        </div>
      )}
      {worst && (
        <Tooltip label={data.problems.map((p) => p.message).join("\n")}>
          <button
            type="button"
            onClick={() => ctx.openRules(data.index)}
            className={`nodrag mt-auto flex h-5 w-full min-w-0 items-center gap-1.5 text-start text-xs font-medium ${worst.level === "error" ? "text-red-700" : "text-amber-700"}`}
          >
            <span aria-hidden className={`inline-block size-1.5 shrink-0 rounded-full ${worst.level === "error" ? "bg-red-500" : "bg-amber-500"}`} />
            <span className="truncate">{worst.message}</span>
            {data.problems.length > 1 && <span className="ms-auto shrink-0 text-fg-subtle">{$t("workspace.flows-flow-canvas.moreProblems", { n: data.problems.length - 1 })}</span>}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** The worst of several steps' states: what a folded group says. */
function worst(views: (StepRunView | null)[]): StepRunStatus | null {
  const order: StepRunStatus[] = ["failed", "awaiting-approval", "running", "pending", "completed", "skipped"];
  const have = views.filter((v): v is StepRunView => !!v).map((v) => v.status);
  return order.find((s) => have.includes(s)) ?? null;
}

/** A parallel group folded shut — a view choice, nothing written. */
function SummaryNode({ data, selected }: NodeProps<SummaryRF>) {
  const ctx = useCtx();
  const status = worst(data.runs);
  const cost = data.runs.reduce((n, v) => n + (v?.costUsd ?? 0), 0);
  return (
    <div
      style={{ width: NODE_W, height: data.h }}
      data-summary={data.group}
      className={`relative flex flex-col rounded-lg border-2 border-double bg-surface px-2.5 py-1.5 text-start shadow-sm ${
        data.errors ? "border-red-400" : "border-gray-400"
      } ${status && data.runMode === "watch" ? STATUS_NODE[status] : ""} ${selected ? "ring-2 ring-gray-900" : ""}`}
    >
      {status && data.runMode && (
        <div className="absolute bottom-full start-0 mb-1 flex gap-1">
          <Tag className="h-4 bg-surface px-1 text-[10px] font-medium shadow-sm">
            <span aria-hidden className={`inline-block h-1.5 w-1.5 rounded-full ${STATUS_DOT[status]}`} />
            {data.runMode === "last" ? `last: ${STATUS_WORD[status]}` : STATUS_WORD[status]}
          </Tag>
          {cost > 0 && <Tag className="h-4 bg-surface px-1 text-[10px] font-medium tabular-nums shadow-sm">{money(cost)}</Tag>}
        </div>
      )}
      <Handle type="target" position={Position.Left} id="in" style={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Right} id="out" style={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Top} id="loop-out" style={{ ...HIDDEN_HANDLE, left: "70%" }} />
      <Handle type="target" position={Position.Top} id="loop-in" style={{ ...HIDDEN_HANDLE, left: "30%" }} />
      <div className="flex h-6 items-center gap-1.5">
        <span className="font-mono text-[10px] text-fg-subtle">{data.column + 1}</span>
        <span className="text-sm font-medium text-fg">{$t("workspace.flows-flow-canvas.agentsInParallel", { length: String(data.steps.length) })}</span>
        <Tooltip label={$t("workspace.flows-flow-canvas.showEveryAgentOfThisGroup")}>
          <button
            type="button"
            onClick={() => ctx.unfold(data.group)}
            className="nodrag ms-auto rounded border border-line-strong px-1.5 text-[10.5px] text-fg-tertiary hover:bg-sunken hover:text-fg"
          >
            {$t("workspace.flows-flow-canvas.unfold")}
          </button>
        </Tooltip>
      </div>
      <Tooltip label={data.names.join(", ")}>
        <p className="line-clamp-2 text-[11px] leading-4 text-fg-muted">
          {data.names.join(" · ")}
        </p>
      </Tooltip>
      {data.errors > 0 && <p className="mt-auto text-[10.5px] font-medium text-red-700">{$t("workspace.flows-flow-canvas.problemInsideUnfoldToSee", { errors: data.errors })}</p>}
    </div>
  );
}

/** The rescue agent: a dashed branch below the card it takes over from. */
function ChildNode({ data, width, height }: NodeProps<ChildRF>) {
  return (
    <Tooltip label={$t("workspace.flows-flow-canvas.takesOverWhenTheAgentFails")}>
      <div
        style={{ width, height }}
        className={`flex items-center gap-1.5 rounded-lg border border-dashed bg-surface px-2.5 text-[13px] shadow-sm ${data.missing ? "border-red-500 text-red-800" : "border-red-400 text-fg"}`}
      >
        <Handle type="target" position={Position.Left} id="in" style={HIDDEN_HANDLE} />
        <span className="shrink-0 text-xs text-red-700">{$t("workspace.flows-flow-canvas.rescueBy")}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{data.name}</span>
      </div>
    </Tooltip>
  );
}

function TriggerNode({ data, selected }: NodeProps<TriggerRF>) {
  const ctx = useCtx();
  const human = data.schedule ? (humanSchedule(data.schedule) ?? data.schedule) : null;
  return (
    <Tooltip label={$t("workspace.flows-flow-canvas.changeHowThisFlowStarts")}>
    <button
      type="button"
      onClick={ctx.openTrigger}
      style={{ width: 150, height: 56 }}
      className={`nodrag flex flex-col items-start justify-center rounded-full border border-line-strong bg-sunken px-4 text-start shadow-sm hover:border-gray-500 ${selected ? "ring-2 ring-gray-900" : ""}`}
    >
      <Handle type="source" position={Position.Right} id="out" style={HIDDEN_HANDLE} />
      <span className="text-[10px] uppercase tracking-wide text-fg-subtle">{$t("workspace.flows-flow-canvas.starts")}</span>
      <span className="truncate text-sm font-medium text-fg">{data.trigger}</span>
      {human && <span className="w-full truncate text-[10px] text-fg-muted">{human}</span>}
    </button>
    </Tooltip>
  );
}

/** The evaluator loop: an arc over the top, back to the previous group. */
function LoopEdge({ id, sourceX, sourceY, targetX, targetY, label, style, markerEnd }: EdgeProps) {
  const lift = 30 + Math.min(16, Math.abs(sourceX - targetX) * 0.04);
  const top = Math.min(sourceY, targetY) - lift;
  const path =
    Math.abs(sourceX - targetX) < 1
      ? `M ${sourceX} ${sourceY} C ${sourceX + 40} ${top}, ${targetX - 40} ${top}, ${targetX} ${targetY}`
      : `M ${sourceX} ${sourceY} C ${sourceX} ${top}, ${targetX} ${top}, ${targetX} ${targetY}`;
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div
            style={{ transform: $t("workspace.flows-flow-canvas.translate5050TranslatePxPx", { v0: String((sourceX + targetX) / 2), v1: String(top + lift * 0.22) }) }}
            className="nodrag nopan pointer-events-none absolute rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-900 ring-1 ring-amber-200"
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { step: StepNode, summary: SummaryNode, child: ChildNode, trigger: TriggerNode };
const edgeTypes = { loop: LoopEdge };

// The graph page's vocabulary: a delegate is a solid, heavier agent-colour
// line; a consult is dotted. Sequence is the flow's green.
const AGENT = "var(--color-gray-900)";
const FLOWC = "var(--color-emerald-600)";
function edgeStyle(e: CanvasEdge): Partial<Edge> {
  const label = e.label;
  const labelProps = label
    ? { label, labelStyle: { fontSize: 12, fontWeight: 500 }, labelBgPadding: [6, 3] as [number, number], labelBgBorderRadius: 6 }
    : {};
  switch (e.kind) {
    case "seq":
      return { type: "default", style: { stroke: FLOWC, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: FLOWC, width: 16, height: 16 } };
    case "case":
    case "else":
      return {
        type: "default",
        ...labelProps,
        labelBgStyle: { fill: "var(--color-blue-50)" },
        style: { stroke: "var(--color-blue-600)", strokeWidth: 1.6 },
        markerEnd: { type: MarkerType.ArrowClosed, color: "var(--color-blue-600)", width: 16, height: 16 },
      };
    case "loop":
      return { type: "loop", label, style: { stroke: "var(--color-amber-600)", strokeWidth: 1.8 }, markerEnd: { type: MarkerType.ArrowClosed, color: "var(--color-amber-600)", width: 16, height: 16 } };
    case "onfail":
      return { type: "smoothstep", style: { stroke: "var(--color-red-600)", strokeWidth: 1.6, strokeDasharray: "6 4" }, markerEnd: { type: MarkerType.ArrowClosed, color: "var(--color-red-600)", width: 14, height: 14 } };
    // Down the spine, then right into the child. The edge's label ("sub-agent",
    // "consults", "on fail") is drawn where the line lands, at the start of
    // the child — on a shared spine a mid-edge label would sit on its sibling.
    case "delegate":
      return { type: "smoothstep", style: { stroke: AGENT, strokeWidth: 2 } };
    case "consult":
      return { type: "smoothstep", style: { stroke: AGENT, strokeWidth: 1.4, strokeDasharray: "1 3" } };
  }
}

function toRF(n: CanvasNode): Node {
  if (n.kind === "trigger") return { id: n.id, type: "trigger", position: { x: n.x, y: n.y }, data: n.data, draggable: false, width: n.w, height: n.h };
  if (n.kind === "summary")
    return {
      id: n.id,
      type: "summary",
      position: { x: n.x, y: n.y },
      data: { ...n.data, h: n.h, runs: [], runMode: null },
      draggable: false,
      width: n.w,
      height: n.h,
      ariaLabel: $t("workspace.flows-flow-canvas.agentAgentsInParallelFolded", { v0: String(n.data.column + 1), length: String(n.data.steps.length) }),
    };
  if (n.kind === "step")
    return {
      id: n.id,
      type: "step",
      position: { x: n.x, y: n.y },
      data: { ...n.data, h: n.h, run: null, runMode: null, now: 0 },
      draggable: true,
      width: n.w,
      height: n.h,
      ariaLabel: $t("workspace.flows-flow-canvas.agentEnterToSelect", { label: n.data.label }),
    };
  return { id: n.id, type: "child", position: { x: n.x, y: n.y }, data: { ...n.data, kind: n.kind }, draggable: false, width: n.w, height: n.h, selectable: false };
}

function toRFEdge(e: CanvasEdge): Edge {
  const handles =
    e.kind === "loop"
      ? { sourceHandle: "loop-out", targetHandle: "loop-in" }
      : e.kind === "delegate" || e.kind === "consult" || e.kind === "onfail"
        ? { sourceHandle: "team", targetHandle: "in" }
        : { sourceHandle: "out", targetHandle: "in" };
  return { id: e.id, source: e.source, target: e.target, ...handles, ...edgeStyle(e), focusable: false, selectable: false };
}

// ---------- keyboard ----------

/** Several canvases share a page (one per flow card): shortcuts go to the
 *  one last touched, never to all of them. */
/** And copied steps, for the menu's Paste — the system clipboard is
 *  written too, but reading it back needs a permission prompt. */
const shared: { active: string | null; copied: string | null } = { active: null, copied: null };
const touch = (id: string) => {
  shared.active = id;
};
const release = (id: string) => {
  if (shared.active === id) shared.active = null;
};
const keep = (text: string) => {
  shared.copied = text;
};

const MINIMAP_KEY = "foldrun.canvas.minimap";
function readMinimap(): boolean {
  try {
    return localStorage.getItem(MINIMAP_KEY) === "1";
  } catch {
    return false;
  }
}
function writeMinimap(on: boolean) {
  try {
    localStorage.setItem(MINIMAP_KEY, on ? "1" : "0");
  } catch {
    // remembered for this page only
  }
}

/** Typing somewhere: an input, a select, a code editor. Shortcuts stand down. */
function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) return true;
  return !!el.closest?.(".cm-editor, [role='dialog']");
}

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

const SHORTCUTS: [string, string][] = localizedList(() => [
  [`${MOD}K`, $t("workspace.flows-flow-canvas.commandPaletteAddAnAgentOr")],
  [`${MOD}Z`, $t("workspace.flows-flow-canvas.undoTheLastEditMadeOn")],
  [`Shift+${MOD}Z`, "redo"],
  [`${MOD}D`, $t("workspace.flows-flow-canvas.duplicateTheSelectedAgent")],
  [`${MOD}C / ${MOD}V`, $t("workspace.flows-flow-canvas.copyTheSelectedAgentsMarkdownPaste")],
  ["Delete", $t("workspace.flows-flow-canvas.deleteTheSelectedAgentsAsksFirst")],
  ["Shift+click, Shift+drag", $t("workspace.flows-flow-canvas.selectSeveralAgentsDragThemTogether")],
  ["M", $t("workspace.flows-flow-canvas.showOrHideTheMinimap")],
  ["Esc", $t("workspace.flows-flow-canvas.clearTheSelectionCloseAMenu")],
  ["?", "this sheet"],
]);

// ---------- the canvas ----------

export interface FlowCanvasProps {
  workspace: string;
  tenant: string;
  flow: string;
  file: string;
  trigger: string;
  schedule: string | null;
  timezone: string | null;
  steps: FlowStep[];
  agents: AgentTeam[];
  knownFlows: string[];
  warnings: CanvasWarning[];
  usedBy: Record<string, string[]>;
  /** The flow file as it reads now — what copy slices and undo starts from. */
  raw?: string;
  /** This flow's recent runs, newest first, cut down (liteRun). */
  runs?: RunLite[];
}

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

type Command = { id: string; label: string; hint?: string; keys?: string; disabled?: string | false; run: () => void };

function Canvas({ workspace, tenant, flow, trigger, schedule, timezone, steps, agents, knownFlows, warnings, usedBy, raw = "", runs = [] }: FlowCanvasProps) {
  const router = useRouter();
  const rf = useReactFlow();
  const me = useId();
  const [confirmRaw, confirmDialog] = useConfirm();
  const [status, setStatus] = useState<{ text: string; tone: "good" | "bad" | "default" } | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [panel, setPanel] = useState<"trigger" | null>(null);
  // A pattern dropped on a card: the rules panel opens with its value in the draft.
  const [preset, setPreset] = useState<{ index: number; pattern: LinePattern | "team"; nonce: number } | null>(null);
  // The rules panel holds edits not saved yet: selecting another card asks first.
  // Unsaved rules: the ref for the selection guard (an effect), the state for drawing.
  const rulesDirty = useRef(false);
  const [rulesUnsaved, setRulesUnsaved] = useState(false);
  const markRulesDirty = (d: boolean) => {
    rulesDirty.current = d;
    setRulesUnsaved(d);
  };
  const presetSeq = useRef(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drag, setDrag] = useState<Record<string, { x: number; y: number }>>({});
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null);
  const [palette, setPalette] = useState<Command[] | null>(null);
  const [sheet, setSheet] = useState(false);
  const [minimap, setMinimap] = useState(false);
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [picked, setPicked] = useState<string | null>(null); // a run id, or "none"
  const [now, setNow] = useState(() => Date.now());
  const [history, setHistoryState] = useState<History>(emptyHistory);
  const historyRef = useRef(history);
  const setHistory = (next: History | ((h: History) => History)) => {
    const v = typeof next === "function" ? next(historyRef.current) : next;
    historyRef.current = v;
    setHistoryState(v);
  };
  const dialogOpen = useRef(false);
  const payloadRef = useRef<Payload | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  // Full screen: the canvas pane fills the screen (browser Fullscreen API)
  // and the drawing is fitted to it; Esc or the button leaves.
  const [full, setFull] = useState(false);
  useEffect(() => {
    const onChange = () => {
      const on = document.fullscreenElement === paneRef.current && paneRef.current !== null;
      setFull(on);
      moved.current = false;
      // Fit after the browser has resized the pane.
      requestAnimationFrame(() => requestAnimationFrame(() => void rf.fitView({ padding: FIT_PADDING, duration: 150 })));
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [rf]);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void paneRef.current?.requestFullscreen?.();
  };
  // The whole flow in view, by width AND height — React Flow's own fit
  // button was clamped by minZoom and fought the width-only first fit, so
  // on a wide flow it appeared to do nothing (owner, 1 Oct).
  const fitAll = () => {
    moved.current = true;
    void rf.fitView({ padding: FIT_PADDING, duration: 200 });
  };
  const [paneW, setPaneW] = useState(0);

  // The minimap choice lives in this browser; read after mount, so the
  // server render and the first client render agree.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a browser-only preference, read once after mount
    setMinimap(readMinimap());
  }, []);

  const confirm: typeof confirmRaw = async (o) => {
    dialogOpen.current = true;
    try {
      return await confirmRaw(o);
    } finally {
      dialogOpen.current = false;
    }
  };

  const teams = useMemo(() => Object.fromEntries(agents.map((a) => [a.name, a])), [agents]);
  const layout = useMemo(
    () => buildCanvas({ trigger, schedule, steps, agents: teams, flows: knownFlows, warnings, collapsed }),
    [trigger, schedule, steps, teams, knownFlows, warnings, collapsed],
  );

  // --- the run drawn over the nodes ---
  const { live, last } = pickRuns(runs);
  const watchId = picked === "none" ? null : (picked ?? live?.id ?? null);
  const known = runs.find((r) => r.id === watchId) ?? null;
  const { run: watched, link } = useRunOverlay(workspace, tenant, watchId, known);
  const shown = watched ?? (watchId ? null : last);
  const runMode: RunMode | null = watched ? "watch" : shown ? "last" : null;
  const views = useMemo(() => (shown ? runStepsToNodes(steps, shown.steps) : null), [shown, steps]);
  const lastViews = useMemo(() => (last ? runStepsToNodes(steps, last.steps) : null), [last, steps]);
  const ticking = !!views?.some((v) => v?.status === "running");
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  const baseNodes = useMemo(() => layout.nodes.map(toRF), [layout]);
  const nodes = useMemo(
    () =>
      baseNodes.map((n) => {
        const out: Node = {
          ...n,
          selected: selection.includes(n.id),
          ...(drag[n.id] ? { position: drag[n.id] } : {}),
        };
        if (n.type === "step") {
          const i = (n.data as StepNodeData).index;
          out.data = { ...n.data, run: views?.[i] ?? null, runMode: views?.[i] ? runMode : null, now };
        } else if (n.type === "summary") {
          const idx = (n.data as SummaryNodeData).steps;
          out.data = { ...n.data, runs: idx.map((i) => views?.[i] ?? null), runMode };
        }
        return out;
      }),
    [baseNodes, selection, drag, views, runMode, now],
  );
  const edges = useMemo(() => layout.edges.map(toRFEdge), [layout]);
  const agentNames = agents.map((a) => a.name);
  const otherFlows = knownFlows.filter((f) => f !== flow);
  // A selected node the drawing no longer has (a group folded or unfolded,
  // a step deleted) is not selected: React Flow never says it went.
  const drawn = new Set(layout.nodes.map((n) => n.id));
  const selectedSteps = selection.filter((id) => id.startsWith("step-") && drawn.has(id)).map((id) => Number(id.slice(5))).filter((i) => steps[i]).sort((a, b) => a - b);
  const selectedStep = selectedSteps.length === 1 ? selectedSteps[0] : null;
  const selectOnly = (ids: string[]) => setSelection(ids);

  // The line the rules panel shows. It follows the selection, except that a
  // panel holding unsaved rules asks before it lets go of them.
  const [inspected, setInspected] = useState<number | null>(null);
  useEffect(() => {
    if (selectedStep === inspected) return;
    if (inspected != null && rulesDirty.current && steps[inspected]) {
      const was = inspected;
      void (async () => {
        const drop = await confirm({
          title: $t("workspace.flows-flow-canvas.discardRulesTitle", { label: placeLabel(steps, was) }),
          body: $t("workspace.flows-flow-canvas.discardRulesBody"),
          confirmLabel: $t("workspace.flows-flow-canvas.discardRules"),
          cancelLabel: $t("workspace.flows-flow-canvas.keepEditing"),
        });
        if (drop) {
          markRulesDirty(false);
          setInspected(selectedStep);
        } else {
          // Kept editing: a pattern dropped on the other card is dropped too.
          setPreset(null);
          setSelection([`step-${was}`]);
        }
      })();
      return;
    }
    markRulesDirty(false);
    setInspected(selectedStep);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the selection only
  }, [selectedStep]);

  // --- the opening view: fitted once the pane has a real width (a card
  // body mounts hidden), again when the drawing changes — until the person
  // pans or zooms, after which the view is theirs. ---
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setPaneW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = useMemo(() => fitViewport(layout, paneW || 960), [layout, paneW]);
  // A wide flow scrolls sideways — Shift + wheel, or a sideways trackpad
  // swipe — only while there is more of it that way. A plain vertical wheel
  // stays the page's.
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const sideways = e.shiftKey ? e.deltaY || e.deltaX : Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0;
      if (!sideways) return;
      const vp = rf.getViewport();
      const drawn = layout.width * vp.zoom;
      // Nothing more that way: the flow fits, and the wheel is left alone.
      if (drawn <= el.clientWidth - 48) return;
      const min = Math.min(0, el.clientWidth - drawn - 48);
      const x = Math.max(min, Math.min(24, vp.x - sideways));
      if (x === vp.x) return;
      e.preventDefault();
      moved.current = true;
      void rf.setViewport({ ...vp, x });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [rf, layout.width]);
  const shape = `${layout.width}x${layout.height}:${layout.nodes.length}`;
  useEffect(() => {
    if (!paneW || moved.current) return;
    void rf.setViewport({ x: fit.x, y: fit.y, zoom: fit.zoom });
    // `shape` stands for the layout: re-fit when the drawing changes, not on every overlay tick.
  }, [paneW, shape]); // eslint-disable-line react-hooks/exhaustive-deps

  const [prompt, promptDialog, prompting] = usePrompt();

  const flash = (text: string, tone: "good" | "default" = "default") => {
    const s = { text, tone };
    setStatus(s);
    setTimeout(() => setStatus((x) => (x === s ? null : x)), 2500);
  };

  const send = async (url: string, method: string, body: unknown) => {
    setStatus({ text: $t("workspace.flows-flow-canvas.saving"), tone: "default" });
    try {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json", "x-foldrun-tenant": tenant },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && url === flowUrl) throw new Error(staleFlow());
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      // A flow write answers with the file either side of it: undo's record.
      if (typeof data.before === "string" && typeof data.text === "string") setHistory((h) => recordEdit(h, data.before, data.text));
      flash($t("workspace.flows-flow-canvas.saved"), "good");
      router.refresh();
      return true;
    } catch (err) {
      setStatus({ text: $t("workspace.flows-flow-canvas.notSaved", { v0: String(err instanceof Error ? err.message : String(err)) }), tone: "bad" });
      return false;
    }
  };
  const flowUrl = `/v1/workspaces/${workspace}/flows/${flow}`;
  // Every flow write carries `expect`: the text this drawing's step indices
  // were read from. The route refuses it (409) when the file has moved on —
  // another tab, the editor, our own last write not yet refreshed — instead
  // of applying the indices to whichever steps have them now.
  const flowPatch = (body: Record<string, unknown>) => send(flowUrl, "PATCH", raw ? { ...body, expect: raw } : body);
  const flowEdit = (edit: unknown) => flowPatch({ edit });
  const agentEdit = (agent: string, body: unknown) => send(`/v1/workspaces/${workspace}/agents/${agent}`, "PATCH", body);

  // The file changed under us (another tab, the editor, a deploy): an undo
  // would step over it, so the history goes. Our own write, still on its
  // way back through the refresh, is not a change.
  useEffect(() => {
    const h = historyRef.current;
    if (!raw || h.wrote === null || raw === h.wrote) return;
    if (raw === h.past[h.past.length - 1] || raw === h.future[h.future.length - 1]) return;
    setHistory(emptyHistory());
  }, [raw]);

  /** Undo or redo: the earlier text back through the flow route, refused
   *  there (409) when the file is no longer what we last wrote. */
  const travel = async (redo: boolean) => {
    const h = historyRef.current;
    if (!(redo ? h.future : h.past).length) return flash(redo ? $t("workspace.flows-flow-canvas.nothingToRedo") : $t("workspace.flows-flow-canvas.nothingToUndo"));
    const current = h.wrote ?? raw;
    const plan = redo ? planRedo(h, current) : planUndo(h, current);
    if ("refused" in plan) {
      setHistory(plan.next);
      return setStatus({ text: $t("workspace.flows-flow-canvas.notUndone", { redo: redo ? "yes" : "no", refused: String(plan.refused) }), tone: "bad" });
    }
    setStatus({ text: redo ? $t("workspace.flows-flow-canvas.redoing") : $t("workspace.flows-flow-canvas.undoing"), tone: "default" });
    try {
      const res = await fetch(flowUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-foldrun-tenant": tenant },
        body: JSON.stringify({ restore: plan.write, expect: current }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setHistory(emptyHistory());
        return setStatus({ text: $t("workspace.flows-flow-canvas.notUndoneChangedOutside", { redo: redo ? "yes" : "no" }), tone: "bad" });
      }
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      setHistory(plan.next);
      flash(redo ? $t("workspace.flows-flow-canvas.redone") : $t("workspace.flows-flow-canvas.undone"), "good");
      router.refresh();
    } catch (err) {
      setStatus({ text: $t("workspace.flows-flow-canvas.notUndoneBecause", { redo: redo ? "yes" : "no", why: String(err instanceof Error ? err.message : String(err)) }), tone: "bad" });
    }
  };

  /** An agent's file is the workspace's, not this flow's: say how far an
   *  edit reaches before it is written — the list view's warning. */
  const agentScope = async (agent: string, what: string) => {
    const others = (usedBy[agent] ?? []).filter((f) => f !== flow);
    if (!others.length) return true;
    return confirm({
      title: `Change agents/${agent}/agent.md?`,
      body: (
        <>
          {$rich("workspace.flows-flow-canvas.alsoUsedByReachesThem", { what: what, join: others.join(", "), n: others.length, span: (chunks) => <span className="font-medium text-fg-secondary">{chunks}</span> })}
        </>
      ),
      confirmLabel: $t("workspace.flows-flow-canvas.changeTheAgent"),
      destructive: false,
    });
  };

  const refuse = (why: string) => setStatus({ text: $t("workspace.flows-flow-canvas.notSaved2", { why: String(why) }), tone: "bad" });

  const pickAgent = (title: string, extra: PromptField[] = [], body?: ReactNode) =>
    prompt({
      title,
      body,
      submit: $t("workspace.flows-flow-canvas.add"),
      fields: [{ name: "agent", label: $t("workspace.flows-flow-canvas.agent"), type: "select", required: true, options: agentNames.map((a) => ({ value: a, label: a })) }, ...extra],
    });

  // --- patterns on one agent line: a rule, opened in the rules panel ---
  /** The rules panel's Team group — only where there is a team: an agent
   *  that is found, not a subflow or a command. */
  const openTeam = (index: number) => {
    const s = steps[index];
    if (!s || s.subflow || s.run !== undefined || !teams[s.agent]) return refuse($t("workspace.flows-flow-canvas.noTeamHere"));
    openRules(index, "team");
  };
  const openRules = (index: number, pattern?: LinePattern | "team") => {
    selectOnly([`step-${index}`]);
    setPanel(null);
    if (pattern) setPreset({ index, pattern, nonce: ++presetSeq.current });
  };
  const applyStepPattern = async (index: number, pattern: Pattern) => {
    if (isLinePattern(pattern)) return openRules(index, pattern);
    if (pattern !== "parallel") return;
    const v = await pickAgent($t("workspace.flows-flow-canvas.runBeside", { label: placeLabel(steps, index) }), [{ name: "instruction", label: $t("workspace.flows-flow-canvas.whatItShouldDoOptional"), type: "text" }]);
    if (!v) return;
    return flowEdit({ op: "insert", target: v.agent, instruction: v.instruction, at: { column: nodeColumn(index) } });
  };

  const nodeColumn = (index: number) => layout.columns.findIndex((c) => c.steps.includes(index));

  // --- docks: an agent's team ---
  const addToTeam = async (index: number, dock: "sub" | "consult", worker?: string) => {
    const owner = steps[index]?.agent;
    const team = teams[owner];
    if (!team) return refuse($t("workspace.flows-flow-canvas.isNotAnAgentInThis", { owner: String(owner) }));
    let name = worker;
    if (!name) {
      const v = await pickAgent(dock === "sub" ? $t("workspace.flows-flow-canvas.aSubAgentFor", { owner: String(owner) }) : $t("workspace.flows-flow-canvas.aColleagueConsults", { owner: String(owner) }));
      if (!v) return;
      name = v.agent;
    }
    if (name === owner) return refuse(dock === "sub" ? $t("workspace.flows-flow-canvas.anAgentDoesNotDelegateTo") : $t("workspace.flows-flow-canvas.anAgentDoesNotConsultItself"));
    const list = dock === "sub" ? team.subagents : team.consults;
    if (list.includes(name)) return refuse($t("workspace.flows-flow-canvas.isAlreadyHere", { name: String(name), v1: String(dock === "sub" ? $t("workspace.flows-flow-canvas.aSubAgent") : $t("workspace.flows-flow-canvas.consulted")) }));
    const w = teams[name];
    if (!w) return refuse($t("workspace.flows-flow-canvas.isNotAnAgentInThis2", { name: String(name) }));
    // The model picks a sub-agent by its description, and the runner skips
    // one without — so ask for it now rather than let check find it.
    if (dock === "sub" && !w.description.trim()) {
      const v = await prompt({
        title: $t("workspace.flows-flow-canvas.whatIsFor", { name: String(name) }),
        body: $t("workspace.flows-flow-canvas.picksASubAgentByIts", { owner: String(owner), name: String(name), name2: String(name) }),
        submit: $t("workspace.flows-flow-canvas.saveDescription"),
        fields: [{ name: "d", label: $t("workspace.flows-flow-canvas.description"), type: "textarea", required: true, placeholder: $t("workspace.flows-flow-canvas.findsAndSummarisesSourcesForA") }],
      });
      if (!v) return;
      if (!(await agentScope(name, $t("workspace.flows-flow-canvas.setsSDescription", { name: String(name) })))) return;
      if (!(await agentEdit(name, { set: { key: "description", value: v.d } }))) return;
    }
    const key = dock === "sub" ? "subagents" : "agents";
    if (!(await agentScope(owner, $t("workspace.flows-flow-canvas.addsToS", { name: String(name), owner: String(owner), key: String(key) })))) return;
    await agentEdit(owner, { list: { key, name, action: "add" } });
  };

  const removeChild = async (parent: number, kind: "sub" | "consult", name: string) => {
    const owner = steps[parent]?.agent;
    const key = kind === "sub" ? "subagents" : "agents";
    const others = (usedBy[owner] ?? []).filter((f) => f !== flow);
    const ok = await confirm({
      title: $t("workspace.flows-flow-canvas.removeFromS2", { name: String(name), owner: String(owner), key: String(key) }),
      body: others.length
        ? $t("workspace.flows-flow-canvas.agentsAgentMdIsAlsoUsed", { owner: String(owner), v1: String(others.join(", ")), v2: String(others.length === 1 ? $t("workspace.flows-flow-canvas.thatFlow") : $t("workspace.flows-flow-canvas.thoseFlows2")) })
        : `Edits agents/${owner}/agent.md.`,
      confirmLabel: $t("workspace.flows-flow-canvas.remove"),
    });
    if (ok) await agentEdit(owner, { list: { key, name, action: "remove" } });
  };

  /** Delete one step: confirm with what else changes (core's removalImpact,
   *  from the steps already here), then core's removeStep via PATCH { edit }. */
  const removeStepAt = async (index: number) => {
    const s = steps[index];
    if (!s) return;
    const impact = removalImpact(steps, index);
    const ok = await confirm({
      title: $t("workspace.flows-flow-canvas.deleteFrom", { label: String(impact.label), flow: String(flow) }),
      body: (
        <ul className="list-disc space-y-1 ps-4">
          {impact.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ),
      confirmLabel: $t("workspace.flows-flow-canvas.deleteAgent2"),
    });
    if (!ok) return;
    selectOnly([]);
    setPanel(null);
    await flowEdit({ op: "remove", step: index });
  };

  /** Delete several: one confirm, one write — removals highest index first,
   *  so each index still names the step it did when the list was made. */
  const removeSelection = async (indices: number[]) => {
    if (indices.length === 1) return removeStepAt(indices[0]);
    if (!indices.length) return;
    const names = indices.map((i) => `${nodeColumn(i) + 1} · ${steps[i].subflow ? `flow: ${steps[i].subflow}` : steps[i].agent}`);
    const ok = await confirm({
      title: $t("workspace.flows-flow-canvas.deleteAgentsFrom", { length: String(indices.length), flow: String(flow) }),
      body: (
        <>
          <ul className="list-disc space-y-0.5 ps-4">
            {names.map((n) => (
              <li key={n}>{$t("workspace.flows-flow-canvas.placeNumber", { n: n })}</li>
            ))}
          </ul>
          <p className="mt-2">{$t("workspace.flows-flow-canvas.theirAgentsFilesStayOneEdit", { MOD: MOD })}</p>
        </>
      ),
      confirmLabel: $t("workspace.flows-flow-canvas.deleteAgents", { length: String(indices.length) }),
    });
    if (!ok) return;
    selectOnly([]);
    setPanel(null);
    await flowPatch({ edits: [...indices].sort((a, b) => b - a).map((step) => ({ op: "remove", step })) });
  };

  const toggleAsk = async (index: number) => {
    const owner = steps[index]?.agent;
    const team = teams[owner];
    if (!team) return;
    const on = team.tools.includes("ask");
    if (!(await agentScope(owner, on ? $t("workspace.flows-flow-canvas.takesAskOutOfSTools", { owner: String(owner) }) : $t("workspace.flows-flow-canvas.addsAskToSToolsIt", { owner: String(owner) })))) return;
    await agentEdit(owner, { list: { key: "tools", name: "ask", action: on ? "remove" : "add" } });
  };

  // --- copy, paste, duplicate ---
  const copySteps = async (indices: number[]) => {
    const text = stepsMarkdown(raw, steps, indices);
    if (!text) return refuse($t("workspace.flows-flow-canvas.nothingToCopySelectAnAgent"));
    keep(text);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // kept for Paste on this page; the system clipboard refused
    }
    flash(indices.length === 1 ? $t("workspace.flows-flow-canvas.agentCopied") : $t("workspace.flows-flow-canvas.agentsCopied", { length: String(indices.length) }));
  };

  /** Pasted after the selection (its last column), else at the end. */
  const pasteSteps = async (text: string | null, after?: number) => {
    let t = text ?? shared.copied;
    if (!t) {
      try {
        t = await navigator.clipboard.readText();
      } catch {
        t = null;
      }
    }
    if (!t || !looksLikeSteps(t)) return refuse($t("workspace.flows-flow-canvas.nothingToPasteCopyAnAgent"));
    const anchor = after ?? (selectedSteps.length ? Math.max(...selectedSteps.map(nodeColumn)) + 1 : layout.columns.length);
    await flowEdit({ op: "paste", text: t, at: { rail: anchor } });
  };

  const duplicate = (index: number) => flowEdit({ op: "duplicate", step: index });

  // --- runs ---
  const qs = tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : "";
  const post = async (url: string, body: unknown): Promise<{ runId?: string } | null> => {
    setStatus({ text: $t("workspace.flows-flow-canvas.starting"), tone: "default" });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-tenant": tenant },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      flash($t("workspace.flows-flow-canvas.started"));
      return data;
    } catch (err) {
      setStatus({ text: $t("workspace.flows-flow-canvas.notStarted", { v0: String(err instanceof Error ? err.message : String(err)) }), tone: "bad" });
      return null;
    }
  };

  const startFlow = async (test: boolean) => {
    if (!test) {
      const ok = await confirm({
        title: $t("workspace.flows-flow-canvas.runNow", { flow: String(flow) }),
        body: $t("workspace.flows-flow-canvas.aLiveRunEveryAgentRuns"),
        confirmLabel: $t("workspace.flows-flow-canvas.runFlow"),
        destructive: false,
      });
      if (!ok) return;
    }
    const data = await post(`${flowUrl}/run`, test ? { test: true } : {});
    if (data?.runId) {
      setPicked(data.runId);
      router.refresh();
    }
  };

  /** Re-run the newest finished run from this step's record. */
  const runFromHere = async (index: number) => {
    const v = lastViews?.[index];
    if (!last || !v) return;
    if (!last.test) {
      const ok = await confirm({
        title: $t("workspace.flows-flow-canvas.runAgainFromAgent", { flow: String(flow), v1: String(nodeColumn(index) + 1) }),
        body: $t("workspace.flows-flow-canvas.aNewLiveRunFromThe", { id: String(last.id) }),
        confirmLabel: $t("workspace.flows-flow-canvas.runFromHere"),
        destructive: false,
      });
      if (!ok) return;
    }
    const data = await post(`/v1/workspaces/${workspace}/runs/${last.id}/rerun`, { step: v.runStep });
    if (data?.runId) {
      setPicked(data.runId);
      router.refresh();
    }
  };

  /** One agent, alone, as a test run, with this step's instruction. */
  const testStep = async (index: number) => {
    const s = steps[index];
    if (!s || s.subflow || !teams[s.agent]) return;
    const data = await post(`/v1/workspaces/${workspace}/agents/${s.agent}/run`, { task: s.instruction ?? "", test: true });
    if (data?.runId) router.push(`/dashboard/${workspace}/runs/${data.runId}${qs}`);
  };

  const runFromBlocked = (index: number): string | false =>
    !last
      ? $t("workspace.flows-flow-canvas.noFinishedRunOfThisFlow")
      : !lastViews?.[index]
        ? $t("workspace.flows-flow-canvas.theLastRunHasNoRecord", { id: String(last.id) })
        : false;
  const testBlocked = (index: number): string | false => {
    const s = steps[index];
    if (!s) return $t("workspace.flows-flow-canvas.noSuchAgent");
    if (s.subflow) return $t("workspace.flows-flow-canvas.aFlowXAgentIsA");
    if (!teams[s.agent]) return $t("workspace.flows-flow-canvas.isNotAnAgentInThis3", { agent: String(s.agent) });
    return false;
  };

  // --- drops ---
  const insertAt = async (t: DropTarget, p: Payload) => {
    const at = t.kind === "column" ? { column: t.column } : { rail: t.rail };
    if (p.kind === "agent") {
      return flowEdit({ op: "insert", target: p.name, at });
    }
    switch (p.pattern) {
      case "chain":
      case "parallel": {
        if (p.pattern === "parallel" && t.kind !== "column") return refuse($t("workspace.flows-flow-canvas.parallelJoinsAColumnDropIt"));
        const v = await pickAgent(p.pattern === "chain" ? $t("workspace.flows-flow-canvas.chainAnAgent") : $t("workspace.flows-flow-canvas.runInParallel"), [
          { name: "instruction", label: $t("workspace.flows-flow-canvas.whatItShouldDoOptional"), type: "text" },
        ], describeDrop(t, layout.columns.length));
        if (!v) return;
        // Chain always makes its own group: on a column, it takes that column's place.
        const where = p.pattern === "chain" && t.kind === "column" ? { rail: t.column } : at;
        return flowEdit({ op: "insert", target: v.agent, instruction: v.instruction, at: where });
      }
      case "subflow": {
        if (!otherFlows.length) return refuse($t("workspace.flows-flow-canvas.thereIsNoOtherFlowIn"));
        const v = await prompt({
          title: $t("workspace.flows-flow-canvas.runAnotherFlowAsAnAgent"),
          body: describeDrop(t, layout.columns.length),
          submit: $t("workspace.flows-flow-canvas.add"),
          fields: [{ name: "f", label: $t("workspace.flows-flow-canvas.flow"), type: "select", required: true, options: otherFlows.map((f) => ({ value: f, label: f })) }],
        });
        if (!v) return;
        return flowEdit({ op: "insert", target: v.f, subflow: true, at });
      }
      case "router": {
        const opts = agentNames.map((a) => ({ value: a, label: a }));
        const v = await prompt({
          title: $t("workspace.flows-flow-canvas.router"),
          body: $t("workspace.flows-flow-canvas.aTriageAgentThenAColumn"),
          submit: $t("workspace.flows-flow-canvas.addRouter"),
          fields: [
            { name: "router", label: $t("workspace.flows-flow-canvas.triageAgent"), type: "select", required: true, options: opts },
            { name: "instruction", label: $t("workspace.flows-flow-canvas.itsInstruction"), type: "text", placeholder: $t("workspace.flows-flow-canvas.replyBugDocsOrOtherOn") },
            { name: "c1", label: $t("workspace.flows-flow-canvas.case1WhenTheReplySays"), type: "text", required: true, placeholder: "BUG" },
            { name: "a1", label: $t("workspace.flows-flow-canvas.thenRun"), type: "select", required: true, options: opts },
            { name: "c2", label: $t("workspace.flows-flow-canvas.case2Optional"), type: "text", placeholder: "DOCS" },
            { name: "a2", label: $t("workspace.flows-flow-canvas.thenRun"), type: "select", options: opts },
            { name: "c3", label: $t("workspace.flows-flow-canvas.case3Optional"), type: "text" },
            { name: "a3", label: $t("workspace.flows-flow-canvas.thenRun"), type: "select", options: opts },
            { name: "else", label: $t("workspace.flows-flow-canvas.elseOptional"), type: "select", options: opts },
          ],
        });
        if (!v) return;
        const cases = [1, 2, 3].map((k) => ({ value: v[`c${k}`].trim(), target: v[`a${k}`] })).filter((c) => c.value && c.target);
        const rail = t.kind === "column" ? t.column + 1 : t.rail;
        return flowEdit({ op: "router", router: v.router, instruction: v.instruction, rail, cases, else: v.else || undefined });
      }
      default:
        return refuse($t("workspace.flows-flow-canvas.dropOntoAnAgent", { v0: String(patternLabel(p.pattern)) }));
    }
  };

  const dropOnStep = async (index: number, zone: "body" | "sub" | "consult") => {
    const p = payloadRef.current;
    payloadRef.current = null;
    setTarget(null);
    if (!p) return;
    if (zone !== "body") {
      if (p.kind === "agent") return addToTeam(index, zone, p.name);
      return addToTeam(index, zone);
    }
    if (p.kind === "agent") return flowEdit({ op: "insert", target: p.name, at: { column: nodeColumn(index) } });
    // The team is the agent's own: its group in the rules panel, opened.
    if (p.pattern === "workers" || p.pattern === "consult") return openTeam(index);
    if (p.pattern === "chain" || p.pattern === "router" || p.pattern === "subflow") {
      return insertAt({ kind: "gap", rail: nodeColumn(index) + 1 }, p);
    }
    return applyStepPattern(index, p.pattern);
  };

  const flowX = (e: { clientX: number; clientY: number }) => rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }).x;

  const onPaneDragOver = (e: DragEvent) => {
    if (!payloadRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const t = dropTarget(layout.columns, flowX(e));
    setTarget((old) => (JSON.stringify(old) === JSON.stringify(t) ? old : t));
  };
  const onPaneDrop = (e: DragEvent) => {
    e.preventDefault();
    const p = payloadRef.current;
    payloadRef.current = null;
    const t = dropTarget(layout.columns, flowX(e));
    setTarget(null);
    if (!p) return;
    if (!t) return refuse($t("workspace.flows-flow-canvas.dropBetweenColumnsForANew"));
    void insertAt(t, p);
  };

  // --- selection and node drags: snap or refuse ---
  const onNodesChange = useCallback((changes: NodeChangeset) => {
    for (const c of changes) {
      if (c.type === "select") {
        setSelection((prev) => (c.selected ? (prev.includes(c.id) ? prev : [...prev, c.id]) : prev.filter((x) => x !== c.id)));
      }
      if (c.type === "position" && c.position && c.dragging) {
        const pos = c.position;
        setDrag((d) => ({ ...d, [c.id]: pos }));
      }
    }
  }, []);

  const onNodeDrag = (_: unknown, node: Node) => {
    setTarget(dropTarget(layout.columns, node.position.x + NODE_W / 2));
  };
  const onNodeDragStop = (_: unknown, node: Node, dragged: Node[]) => {
    setDrag({});
    setTarget(null);
    const indices = (dragged.length ? dragged : [node]).filter((n) => n.id.startsWith("step-")).map((n) => Number(n.id.slice(5)));
    if (!indices.length) return;
    const t = dropTarget(layout.columns, node.position.x + NODE_W / 2);
    if (!t) return refuse($t("workspace.flows-flow-canvas.anAgentGoesBetweenColumnsOr"));
    const plan = indices.length > 1 ? planMoveMany(steps, indices, t) : planMove(steps, indices[0], t);
    if ("noop" in plan) return;
    if ("refused" in plan) return refuse(plan.refused);
    void flowPatch({ groups: plan.groups });
  };

  const fold = (group: number) => setCollapsed((c) => (c.includes(group) ? c : [...c, group]));
  const unfold = (group: number) => setCollapsed((c) => c.filter((g) => g !== group));

  const ctx: Ctx = {
    payload: () => payloadRef.current,
    dropOnStep: (i, z) => void dropOnStep(i, z),
    hover: setHovered,
    hovered,
    openRules: (i) => openRules(i),
    removeStep: (i) => void removeStepAt(i),
    openTrigger: () => {
      selectOnly(["trigger"]);
      setPanel("trigger");
    },
    openMenu: (index, at) => {
      touch(me);
      selectOnly([`step-${index}`]);
      setMenu({ index, ...at });
    },
    unfold,
  };

  const toggleMinimap = () =>
    setMinimap((m) => {
      writeMinimap(!m);
      return !m;
    });

  const goTo = (index: number) => {
    const n = layout.nodes.find((x) => x.id === `step-${index}`) ?? layout.nodes.find((x) => x.kind === "summary" && x.data.steps.includes(index));
    if (!n) return;
    selectOnly([n.id]);
    moved.current = true;
    void rf.setCenter(n.x + n.w / 2, n.y + n.h / 2, { zoom: Math.max(rf.getZoom(), 0.8), duration: 250 });
  };

  // --- the command palette: built when it opens, from that moment's state ---
  const buildCommands = (): Command[] => {
    const list: Command[] = [];
    const sel = selectedStep;
    const selName = sel != null ? placeLabel(steps, sel) : null;
    const end: DropTarget = { kind: "gap", rail: layout.columns.length };
    const after: DropTarget = sel != null ? { kind: "gap", rail: nodeColumn(sel) + 1 } : end;
    list.push({ id: "add", label: sel != null ? $t("workspace.flows-flow-canvas.addAnAgentAfterAgent", { selName: String(selName) }) : $t("workspace.flows-flow-canvas.addAnAgentAtTheEnd"), run: () => void insertAt(after, { kind: "pattern", pattern: "chain" }) });
    list.push({ id: "router", label: sel != null ? $t("workspace.flows-flow-canvas.addARouterAfterAgent", { selName: String(selName) }) : $t("workspace.flows-flow-canvas.addARouterAtTheEnd"), run: () => void insertAt(after, { kind: "pattern", pattern: "router" }) });
    if (otherFlows.length) list.push({ id: "subflow", label: $t("workspace.flows-flow-canvas.runAnotherFlowAsAnAgent"), run: () => void insertAt(after, { kind: "pattern", pattern: "subflow" }) });
    if (sel != null) list.push({ id: "rules", label: $t("workspace.flows-flow-canvas.editRulesOf", { selName: String(selName) }), run: () => openRules(sel) });
    for (const p of [...LINE_PATTERNS, "parallel"] as Pattern[]) {
      const l = patternLabel(p);
      list.push({
        id: `pattern-${p}`,
        label: sel != null ? $t("workspace.flows-flow-canvas.onAgent", { l: String(l), selName: String(selName) }) : `${l}…`,
        disabled: sel == null ? $t("workspace.flows-flow-canvas.selectOneAgentFirst") : false,
        run: () => sel != null && void applyStepPattern(sel, p),
      });
    }
    list.push({ id: "run", label: $t("workspace.flows-flow-canvas.run", { flow: String(flow) }), hint: $t("workspace.flows-flow-canvas.asksFirstALiveRun"), run: () => void startFlow(false) });
    list.push({ id: "test", label: $t("workspace.flows-flow-canvas.testRun", { flow: String(flow) }), hint: $t("workspace.flows-flow-canvas.nothingOutwardHappens"), run: () => void startFlow(true) });
    if (sel != null) {
      list.push({ id: "run-from", label: $t("workspace.flows-flow-canvas.runFromAgent", { selName: String(selName) }), disabled: runFromBlocked(sel), run: () => void runFromHere(sel) });
      list.push({ id: "test-step", label: $t("workspace.flows-flow-canvas.testAgentAlone", { selName: String(selName) }), disabled: testBlocked(sel), run: () => void testStep(sel) });
    }
    list.push({ id: "undo", label: $t("workspace.flows-flow-canvas.undo"), keys: `${MOD}Z`, disabled: history.past.length ? false : $t("workspace.flows-flow-canvas.nothingToUndo"), run: () => void travel(false) });
    list.push({ id: "redo", label: $t("workspace.flows-flow-canvas.redo"), keys: $t("workspace.flows-flow-canvas.shiftZ", { MOD: String(MOD) }), disabled: history.future.length ? false : $t("workspace.flows-flow-canvas.nothingToRedo"), run: () => void travel(true) });
    const none = selectedSteps.length ? false : $t("workspace.flows-flow-canvas.selectAnAgentFirst");
    list.push({ id: "dup", label: $t("workspace.flows-flow-canvas.duplicateAgent"), keys: `${MOD}D`, disabled: selectedStep == null ? $t("workspace.flows-flow-canvas.selectOneAgentFirst") : false, run: () => selectedStep != null && void duplicate(selectedStep) });
    list.push({ id: "copy", label: selectedSteps.length > 1 ? $t("workspace.flows-flow-canvas.copyAgents", { length: String(selectedSteps.length) }) : $t("workspace.flows-flow-canvas.copyAgent"), keys: `${MOD}C`, disabled: none, run: () => void copySteps(selectedSteps) });
    list.push({ id: "paste", label: $t("workspace.flows-flow-canvas.pasteAgents"), keys: `${MOD}V`, run: () => void pasteSteps(null) });
    list.push({ id: "delete", label: selectedSteps.length > 1 ? $t("workspace.flows-flow-canvas.deleteAgents", { length: String(selectedSteps.length) }) : $t("workspace.flows-flow-canvas.deleteAgent2"), keys: $t("workspace.flows-flow-canvas.del"), disabled: none, run: () => void removeSelection(selectedSteps) });
    list.push({ id: "minimap", label: minimap ? $t("workspace.flows-flow-canvas.hideTheMinimap") : $t("workspace.flows-flow-canvas.showTheMinimap"), keys: "M", run: toggleMinimap });
    for (const c of layout.columns) {
      if (c.steps.length < 2) continue;
      const shut = collapsed.includes(c.group);
      list.push({ id: `fold-${c.group}`, label: $t("workspace.flows-flow-canvas.parallelAgentAgents", { v0: String(shut ? $t("workspace.flows-flow-canvas.unfold") : $t("workspace.flows-flow-canvas.fold")), v1: String(c.column + 1), length: String(c.steps.length) }), run: () => (shut ? unfold(c.group) : fold(c.group)) });
    }
    layout.columns.forEach((c) =>
      c.steps.forEach((i) =>
        list.push({ id: `go-${i}`, label: $t("workspace.flows-flow-canvas.goTo", { label: placeLabel(steps, i) }), run: () => goTo(i) }),
      ),
    );
    list.push({ id: "keys", label: $t("workspace.flows-flow-canvas.keyboardShortcuts"), keys: "?", run: () => setSheet(true) });
    list.push({ id: "find", label: $t("workspace.flows-flow-canvas.findAnywhereInTheAccount"), hint: $t("workspace.flows-flow-canvas.thePageSSearch"), run: () => window.dispatchEvent(new Event(FIND_EVENT)) });
    return list;
  };
  const openPalette = () => {
    setMenu(null);
    setPalette(buildCommands());
  };

  // --- keyboard: only for the canvas last touched, never while typing ---
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e: KeyboardEvent) => {
      if (shared.active !== me) return;
      if (prompting || palette || sheet || dialogOpen.current) return;
      if (typing(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === "k") {
        // The page's Find owns ⌘K everywhere else; right after you touch a
        // canvas, it is this canvas's palette (which offers Find too).
        e.preventDefault();
        e.stopImmediatePropagation();
        openPalette();
      } else if (mod && k === "z") {
        e.preventDefault();
        void travel(e.shiftKey);
      } else if (mod && k === "y") {
        e.preventDefault();
        void travel(true);
      } else if (mod && k === "d") {
        if (selectedStep == null) return;
        e.preventDefault();
        void duplicate(selectedStep);
      } else if (mod && k === "c") {
        // Text the person selected on the page copies as text.
        if (!selectedSteps.length || (window.getSelection()?.toString() ?? "")) return;
        e.preventDefault();
        void copySteps(selectedSteps);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !mod) {
        if (!selectedSteps.length) return;
        e.preventDefault();
        void removeSelection(selectedSteps);
      } else if (e.key === "Escape") {
        setMenu(null);
        selectOnly([]);
      } else if (e.key === "?" && !mod) {
        e.preventDefault();
        setSheet(true);
      } else if (k === "m" && !mod && !e.altKey) {
        toggleMinimap();
      }
    };
    pasteRef.current = (e: ClipboardEvent) => {
      if (shared.active !== me || prompting || palette || dialogOpen.current || typing(e.target)) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!looksLikeSteps(text)) return;
      e.preventDefault();
      void pasteSteps(text);
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    // Touching anything that is not a canvas hands the keys back.
    const away = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.(`[data-canvas-root="${CSS.escape(me)}"], [role="menu"], [role="dialog"]`)) release(me);
    };
    // Capture, so ⌘K reaches this canvas before the page's Find hears it.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("paste", onPaste);
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("pointerdown", away, true);
      release(me);
    };
  }, [me]);

  const band = target
    ? target.kind === "column"
      ? { x: layout.columns[target.column].x - 10, w: NODE_W + 20 }
      : {
          x:
            target.rail === 0
              ? (layout.columns[0]?.x ?? 0) - COL_GAP + 24
              : layout.columns[target.rail - 1].x + NODE_W + 24,
          w: COL_GAP - 48,
        }
    : null;

  /** A palette block clicked instead of dragged: it goes where it would be
   *  dropped for the selected agent (or at the end, for a new place). */
  const placePattern = async (where: Where, p: Pattern) => {
    const one = selectedStep;
    if (where === "between") return insertAt({ kind: "gap", rail: one != null ? nodeColumn(one) + 1 : layout.columns.length }, { kind: "pattern", pattern: p });
    if (one == null) return refuse($t("workspace.flows-flow-canvas.selectOneAgentFor", { v0: patternLabel(p) }));
    if (where === "team") return openTeam(one);
    return applyStepPattern(one, p);
  };

  const beginDrag = (e: DragEvent, p: Payload) => {
    payloadRef.current = p;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("text/plain", p.kind === "agent" ? p.name : p.pattern);
  };
  const endDrag = () => {
    payloadRef.current = null;
    setTarget(null);
    setHovered(null);
  };
  const paletteItem = "cursor-grab select-none rounded-md border bg-surface px-2 py-1 text-start text-xs transition-colors hover:bg-sunken active:cursor-grabbing";

  // The rules panel's line: the one inspected, while it is still selected (or held by its unsaved edits).
  const rules = inspected != null && (inspected === selectedStep || rulesUnsaved) ? inspected : null;
  // With the rules panel open the palette folds to one button, so the drawing keeps its room.
  const paletteFolded = rules != null && !paletteOpen;
  const tool = buttonVariants({ variant: "ghost", size: "icon-sm" });
  const recent = runs.slice(0, 14).reverse();

  return (
    <CanvasCtx.Provider value={ctx}>
      {confirmDialog}
      {promptDialog}
      {palette && <CommandPalette commands={palette} onClose={() => setPalette(null)} />}
      {sheet && <ShortcutSheet onClose={() => setSheet(false)} />}
      {menu && steps[menu.index] && (
        <NodeMenu
          at={menu}
          step={steps[menu.index]}
          label={placeLabel(steps, menu.index)}
          folded={layout.columns[nodeColumn(menu.index)]?.steps.length > 1 ? layout.columns[nodeColumn(menu.index)].group : null}
          runFrom={runFromBlocked(menu.index)}
          testAlone={testBlocked(menu.index)}
          lastRun={last}
          onClose={() => setMenu(null)}
          act={(what) => {
            const i = menu.index;
            setMenu(null);
            if (what === "run-from") void runFromHere(i);
            else if (what === "test") void testStep(i);
            else if (what === "rules") openRules(i);
            else if (what === "pause") openRules(i, "approve");
            else if (what === "duplicate") void duplicate(i);
            else if (what === "copy") void copySteps([i]);
            else if (what === "paste") void pasteSteps(null, nodeColumn(i) + 1);
            else if (what === "fold") fold(layout.columns[nodeColumn(i)].group);
            else if (what === "delete") void removeStepAt(i);
          }}
        />
      )}
      {status && (
        <div className="flex flex-wrap items-center gap-3 text-xs" onPointerDown={() => touch(me)}>
          <KitChip tone={status.tone}>{status.text}</KitChip>
        </div>
      )}
      <div className="mt-3 flex flex-col gap-4 md:flex-row md:flex-wrap xl:flex-nowrap" data-canvas-root={me} onPointerDown={() => touch(me)} onFocus={() => touch(me)}>
        {paletteFolded ? (
          <div className="shrink-0 md:self-start">
            <Tooltip label={$t("workspace.flows-flow-canvas.addToFlowHint")}>
              <button type="button" onClick={() => setPaletteOpen(true)} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                + {$t("workspace.flows-flow-canvas.addToFlow")}
              </button>
            </Tooltip>
          </div>
        ) : (
        <aside className="w-full shrink-0 space-y-4 rounded-lg border border-line bg-surface p-3 md:sticky md:top-3 md:max-h-[calc(100vh-1.5rem)] md:w-60 md:self-start md:overflow-y-auto" aria-label={$t("workspace.flows-flow-canvas.paletteDragOntoTheCanvas")}>
          {rules != null && (
            <button type="button" onClick={() => setPaletteOpen(false)} className={`${buttonVariants({ variant: "ghost", size: "xs" })} float-end`}>
              {$t("workspace.flows-flow-canvas.hidePalette")}
            </button>
          )}
          <div>
            <p className="text-[13px] font-medium text-fg-muted">{$t("workspace.flows-flow-canvas.agents")}</p>
            <p className="mt-0.5 text-[11px] leading-4 text-fg-subtle">{$t("workspace.flows-flow-canvas.paletteAgentsHelp")}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {agents.map((a) => (
                <Tooltip key={a.name} label={`${a.model} · ${a.description || $t("workspace.flows-flow-canvas.noDescription")}`}>
                  <div
                    draggable
                    onDragStart={(e) => beginDrag(e, { kind: "agent", name: a.name })}
                    onDragEnd={endDrag}
                    className={`${paletteItem} border-line-strong font-medium text-fg`}
                  >
                    {a.name}
                  </div>
                </Tooltip>
              ))}
              <Tooltip label={$t("workspace.flows-flow-canvas.createAgentFile")}>
              <button
                type="button"
                className="rounded-md border border-dashed border-line-strong px-2 py-1 text-start text-xs text-fg-muted hover:border-fg-subtle hover:text-fg"
                onClick={async () => {
                  const v = await prompt({
                    title: $t("workspace.flows-flow-canvas.newAgent"),
                    body: $t("workspace.flows-flow-canvas.createsAgentsNameAgentMdIn"),
                    submit: $t("workspace.flows-flow-canvas.create"),
                    fields: [
                      { name: "name", label: $t("workspace.flows-flow-canvas.nameLowerCaseDigitsDashes"), type: "text", required: true, placeholder: "researcher" },
                      { name: "description", label: $t("workspace.flows-flow-canvas.whatItIsForOtherAgents"), type: "text", required: true },
                      { name: "model", label: $t("workspace.flows-flow-canvas.model"), type: "select", required: true, initial: "sonnet", options: [
                        { value: "haiku", label: "haiku" }, { value: "sonnet", label: "sonnet" }, { value: "opus", label: "opus" }, { value: "fable", label: "fable" },
                      ] },
                    ],
                  });
                  if (!v) return;
                  if (!/^[a-z0-9][a-z0-9-]*$/.test(v.name.trim())) return refuse($t("workspace.flows-flow-canvas.aNameIsLowerCaseLetters"));
                  await send(`/v1/workspaces/${workspace}/agents`, "POST", { name: v.name.trim(), description: v.description, model: v.model });
                }}
              >
                {$t("workspace.flows-flow-canvas.newAgent2")}
              </button>
              </Tooltip>
            </div>
          </div>
          {PALETTE.map((g) => (
            <section key={g.where} aria-labelledby={`${me}-palette-${g.where}`}>
              <p id={`${me}-palette-${g.where}`} className="text-[13px] font-medium text-fg-muted">{g.title}</p>
              <p className="mt-0.5 text-[11px] leading-4 text-fg-subtle">{g.help}</p>
              <ul className="mt-2 space-y-1">
                {g.items.map((p) => (
                  <li key={p.pattern}>
                    <button
                      type="button"
                      draggable
                      onDragStart={(e) => beginDrag(e, { kind: "pattern", pattern: p.pattern })}
                      onDragEnd={endDrag}
                      onClick={() => void placePattern(g.where, p.pattern)}
                      data-pattern={p.pattern}
                      className={`${paletteItem} block w-full ${p.pattern === "subflow" ? "border-dashed border-emerald-500" : "border-line"}`}
                    >
                      <span className="block font-medium leading-tight text-fg">{p.label}</span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-fg-muted">{p.hint}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </aside>
        )}

        <div className="min-w-0 flex-1">
          {/* The toolbar: what the run overlay shows, and the controls. */}
          <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" role="toolbar" aria-label={$t("workspace.flows-flow-canvas.canvasControlsFor", { flow: String(flow) })}>
            <RunPicker
              recent={recent}
              shown={shown}
              mode={runMode}
              link={link}
              followingLive={!picked && !!live}
              onPick={(id) => setPicked(id)}
              onClear={() => setPicked("none")}
            />
            <span className="ms-auto flex items-center gap-0.5 rounded-md border border-line bg-surface p-0.5">
              <Tooltip label={$t("workspace.flows-flow-canvas.undoTheLastEditMadeHere", { MOD: String(MOD) })}>
                <button type="button" className={tool} onClick={() => void travel(false)} disabled={!history.past.length} aria-label={$t("workspace.flows-flow-canvas.undo")}>
                  <Undo2 />
                </button>
              </Tooltip>
              <Tooltip label={$t("workspace.flows-flow-canvas.redoShiftZ", { MOD: String(MOD) })}>
                <button type="button" className={tool} onClick={() => void travel(true)} disabled={!history.future.length} aria-label={$t("workspace.flows-flow-canvas.redo")}>
                  <Redo2 />
                </button>
              </Tooltip>
              <Tooltip label={$t("workspace.flows-flow-canvas.showOrHideTheMinimapM")}>
                <button type="button" className={tool} onClick={toggleMinimap} aria-pressed={minimap} aria-label={$t("workspace.flows-flow-canvas.minimap")}>
                  <MapIcon />
                </button>
              </Tooltip>
              <Tooltip label={$t("workspace.flows-flow-canvas.commandsAddRunGoToA", { MOD: String(MOD) })}>
                <button type="button" className={tool} onClick={openPalette} aria-label={$t("workspace.flows-flow-canvas.commands")}>
                  <CommandIcon />
                </button>
              </Tooltip>
              <Tooltip label={$t("workspace.flows-flow-canvas.howToUseTheCanvas")}>
                <button type="button" className={tool} onClick={() => setSheet(true)} aria-label={$t("workspace.flows-flow-canvas.howToUseTheCanvas")}>
                  <HelpCircle />
                </button>
              </Tooltip>
            </span>
          </div>
          {/* Feedback while dragging or holding several; the how-to is behind (?). */}
          {(target || selectedSteps.length > 1) && (
            <div className="pointer-events-none absolute start-3 top-2 z-10 rounded-md bg-surface/95 px-2 py-1 text-xs shadow-sm ring-1 ring-line">
              {target ? (
                <span className="font-medium text-info">{$t("workspace.flows-flow-canvas.release", { target: describeDrop(target, layout.columns.length) })}</span>
              ) : (
                <span className="font-medium text-fg-secondary">
                  {$t("workspace.flows-flow-canvas.agentsSelectedDragThemTogetherC", { length: String(selectedSteps.length), MOD: MOD })}
                </span>
              )}
            </div>
          )}
          <div
            ref={paneRef}
            style={{ height: full ? "100vh" : fit.height }}
            className="relative rounded-lg border border-line bg-paper"
            data-canvas={flow}
            onDragOver={onPaneDragOver}
            onDrop={onPaneDrop}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setTarget(null);
            }}
          >
            <ReactFlow
              ariaLabelConfig={graphAriaLabels()}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onNodeDrag={onNodeDrag}
              onNodeDragStop={onNodeDragStop}
              onPaneClick={() => {
                selectOnly([]);
                setPanel(null);
                setMenu(null);
              }}
              onNodeContextMenu={(e, n) => {
                if (!n.id.startsWith("step-")) return;
                e.preventDefault();
                touch(me);
                const index = Number(n.id.slice(5));
                if (!selection.includes(n.id)) selectOnly([n.id]);
                setMenu({ index, x: e.clientX, y: e.clientY });
              }}
              onMoveStart={(e) => {
                // Only a person's pan or zoom — not our own setViewport.
                if (e) moved.current = true;
              }}
              nodesConnectable={false}
              // React Flow 13 raises a selected step's wires above the cards
              // by default; 12 did not, and a wire must not paint over a step.
              elevateEdgesOnSelect={false}
              // Our own Delete handler confirms first; React Flow's would
              // drop the node from view without writing anything.
              deleteKeyCode={null}
              selectionKeyCode="Shift"
              multiSelectionKeyCode={["Shift", "Meta", "Control"]}
              nodesFocusable
              edgesFocusable={false}
              zoomOnScroll={false}
              preventScrolling={false}
              zoomOnDoubleClick={false}
              minZoom={0.1}
              maxZoom={1.5}
              // MIT-licensed; the authors ask commercial users to consider
              // React Flow Pro, which we may do — hiding the badge is allowed.
              proOptions={{ hideAttribution: true }}
              aria-label={$t("workspace.flows-flow-canvas.canvasForFlow", { flow: String(flow) })}
            >
              {/* Side by side: a column of agents that run at the same time,
                  drawn as one band. Not a router's alternatives (case/else):
                  only one of those runs. */}
              <ViewportPortal>
                {layout.columns
                  .filter((c) => c.steps.length > 1 && !c.steps.some((i) => steps[i].case || steps[i].else))
                  .map((c) => {
                    const ns = layout.nodes.filter((n) => n.kind !== "trigger" && n.x >= c.x && n.x < c.x + c.w);
                    if (ns.length < 2) return null;
                    const top = Math.min(...ns.map((n) => n.y)) - 34;
                    const bottom = Math.max(...ns.map((n) => n.y + n.h)) + 12;
                    return (
                      <div
                        key={c.column}
                        style={{ position: "absolute", left: c.x - 12, top, width: c.w + 24, height: bottom - top }}
                        className="pointer-events-none rounded-2xl border border-dashed border-line-strong"
                        data-side-by-side={c.group}
                      >
                        <span className="absolute start-3 top-1 text-xs font-medium text-fg-muted">{$t("workspace.flows-flow-canvas.sideBySide")}</span>
                      </div>
                    );
                  })}
              </ViewportPortal>
              {band && (
                <ViewportPortal>
                  <div
                    style={{ position: "absolute", transform: $t("workspace.flows-flow-canvas.translatePx8px", { x: String(band.x) }), width: band.w, height: layout.height }}
                    className={`pointer-events-none rounded-lg ${target?.kind === "column" ? "bg-sky-500/10 ring-1 ring-sky-400" : "border-2 border-dashed border-sky-400 bg-sky-500/5"}`}
                  />
                </ViewportPortal>
              )}
              <Controls showInteractive={false} showFitView={false} position="bottom-right">
                <Tooltip label={$t("workspace.flows-flow-canvas.fitTheWholeFlow")} side="left">
                  <ControlButton onClick={fitAll} aria-label={$t("workspace.flows-flow-canvas.fitTheWholeFlow")}>
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                      <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
                    </svg>
                  </ControlButton>
                </Tooltip>
                <Tooltip label={full ? $t("workspace.flows-flow-canvas.exitFullScreenEsc") : $t("workspace.flows-flow-canvas.fullScreen")} side="left">
                  <ControlButton onClick={toggleFull} aria-label={full ? $t("workspace.flows-flow-canvas.exitFullScreen") : $t("workspace.flows-flow-canvas.fullScreen")}>
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                      {full ? <path d="M2 7h5V2M14 9H9v5M7 7L2 2M9 9l5 5" /> : <path d="M9 2h5v5M14 2L9 7M7 14H2V9M2 14l5-5" />}
                    </svg>
                  </ControlButton>
                </Tooltip>
              </Controls>
              {minimap && (
                <MiniMap
                  position="bottom-left"
                  pannable
                  zoomable
                  ariaLabel={$t("workspace.flows-flow-canvas.minimapOf", { flow: String(flow) })}
                  className="!h-[90px] !w-[150px] rounded border border-line"
                  nodeColor={(n) => {
                    if (n.type === "step") {
                      const r = (n.data as RunData).run;
                      return r && (n.data as RunData).runMode === "watch" ? STATUS_HEX[r.status] : "var(--color-gray-400)";
                    }
                    if (n.type === "summary") return "var(--color-gray-500)";
                    if (n.type === "trigger") return "var(--color-gray-300)";
                    return "var(--color-gray-200)";
                  }}
                  maskColor="color-mix(in oklab, var(--color-gray-900) 6%, transparent)"
                />
              )}
            </ReactFlow>
          </div>

          {panel === "trigger" && (
            <div className="mt-3">
              <TriggerEditor
                workspace={workspace}
                flow={flow}
                trigger={trigger}
                schedule={schedule}
                timezone={timezone}
                startOpen
                onClose={() => setPanel(null)}
              />
            </div>
          )}

        </div>

        {rules != null && steps[rules] && (
          <aside
            className="w-full shrink-0 rounded-lg border border-line bg-surface p-3 xl:sticky xl:top-3 xl:max-h-[calc(100vh-1.5rem)] xl:w-[380px] xl:self-start xl:overflow-y-auto"
            aria-label={$t("workspace.flows-flow-canvas.rulesPanel")}
          >
            <AgentRules
              key={`${rules}:${steps[rules].agent}:${steps[rules].subflow ?? ""}`}
              workspace={workspace}
              flow={flow}
              tenant={tenant}
              index={rules}
              step={steps[rules]}
              label={placeLabel(steps, rules)}
              agents={agentNames}
              agentTools={steps[rules].subflow ? [] : (teams[steps[rules].agent]?.tools ?? undefined)}
              expect={raw || undefined}
              preset={preset && preset.index === rules ? preset : null}
              onPresetApplied={() => setPreset(null)}
              onSaved={(w) => setHistory((h) => recordEdit(h, w.before, w.text))}
              onDirtyChange={markRulesDirty}
              onClose={() => selectOnly([])}
              onRemove={() => void removeStepAt(rules)}
              // The agent's team: its own file, saved at once, apart from this flow's Save.
              team={
                steps[rules].subflow || steps[rules].run !== undefined || !teams[steps[rules].agent]
                  ? null
                  : {
                      subagents: teams[steps[rules].agent].subagents,
                      consults: teams[steps[rules].agent].consults,
                      mayAsk: teams[steps[rules].agent].tools.includes("ask"),
                      onAdd: (kind) => void addToTeam(rules, kind),
                      onRemove: (kind, name) => void removeChild(rules, kind, name),
                      onToggleAsk: () => void toggleAsk(rules),
                    }
              }
              compact
            />
          </aside>
        )}
      </div>
    </CanvasCtx.Provider>
  );
}

// ---------- the run picker ----------

const RUN_DOT: Record<string, string> = {
  completed: "bg-emerald-400",
  failed: "bg-red-400",
  stopped: "bg-gray-300",
  "awaiting-approval": "bg-amber-400",
  running: "bg-sky-400",
  queued: "bg-sky-300",
};

function RunPicker({
  recent,
  shown,
  mode,
  link,
  followingLive,
  onPick,
  onClear,
}: {
  recent: RunLite[];
  shown: RunLite | null;
  mode: RunMode | null;
  link: string;
  followingLive: boolean;
  onPick: (id: string) => void;
  onClear: () => void;
}) {
  if (!recent.length && !shown) return <span className="text-fg-subtle">{$t("workspace.flows-flow-canvas.noRunsYetRunTheFlow")}</span>;
  const word = (r: RunLite) => (r.status === "failed" && r.stopRequested ? "stopped" : r.status);
  const label = (r: RunLite) => labelOf(RUN_STATUS_LABEL, word(r));
  const cost = shown ? shown.steps.reduce((n, s) => n + (s.costUsd ?? 0), 0) : 0;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-fg-subtle">{mode === "watch" ? (followingLive ? $t("workspace.flows-flow-canvas.liveRun") : $t("workspace.flows-flow-canvas.showingRun")) : $t("workspace.flows-flow-canvas.lastRun")}</span>
      <span className="flex items-center gap-0.5" role="group" aria-label={$t("workspace.flows-flow-canvas.pickARunToShowOn")}>
        {recent.map((r) => (
          <Tooltip key={r.id} label={$t("workspace.flows-flow-canvas.showItOnTheCanvas", { id: String(r.id), v1: label(r), v2: String(r.test ? $t("workspace.flows-flow-canvas.test") : "") })}>
            <button
              type="button"
              onClick={() => onPick(r.id)}
              aria-label={$t("workspace.flows-flow-canvas.showRunOnTheCanvas", { id: String(r.id), v1: label(r) })}
              aria-pressed={shown?.id === r.id}
              className={`h-2.5 w-2.5 rounded-sm ${RUN_DOT[word(r)] ?? "bg-gray-300"} ${shown?.id === r.id ? "ring-2 ring-gray-900 ring-offset-1" : "opacity-70 hover:opacity-100"}`}
            />
          </Tooltip>
        ))}
      </span>
      {shown && (
        <Tooltip label={shown.id}>
          <span className="truncate font-mono text-[11px] text-fg-muted">
            {shown.id}
            {shown.test ? $t("workspace.flows-flow-canvas.test") : ""} · {labelOf(RUN_STATUS_LABEL, word(shown))}
            {cost > 0 ? ` · ${money(cost)}` : ""}
            {mode === "watch" && link === "reconnecting" ? $t("workspace.flows-flow-canvas.reconnecting") : ""}
          </span>
        </Tooltip>
      )}
      {mode === "watch" && (
        <Tooltip label={$t("workspace.flows-flow-canvas.stopShowingThisRunIdleAgents")}>
          <button type="button" onClick={onClear} className="rounded px-1 text-fg-subtle hover:bg-muted hover:text-fg" aria-label={$t("workspace.flows-flow-canvas.stopShowingThisRun")}>
            ×
          </button>
        </Tooltip>
      )}
    </span>
  );
}

// ---------- the node menu ----------

type MenuAction = "rules" | "run-from" | "test" | "pause" | "duplicate" | "copy" | "paste" | "fold" | "delete";

function NodeMenu({
  at,
  step,
  label,
  folded,
  runFrom,
  testAlone,
  lastRun,
  onClose,
  act,
}: {
  at: { x: number; y: number };
  step: FlowStep;
  label: string;
  folded: number | null;
  runFrom: string | false;
  testAlone: string | false;
  lastRun: RunLite | null;
  onClose: () => void;
  act: (a: MenuAction) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as globalThis.Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // The page scrolling moves the step from under a fixed menu: close it.
    // A scroll still settling from the click that opened it does not count.
    const opened = Date.now();
    const scrolled = () => Date.now() - opened > 400 && onClose();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc);
    window.addEventListener("scroll", scrolled);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", scrolled);
    };
  }, [onClose]);
  const left = typeof window !== "undefined" ? Math.min(at.x, window.innerWidth - 236) : at.x;
  const top = typeof window !== "undefined" ? Math.min(at.y, window.innerHeight - 320) : at.y;
  const item = (a: MenuAction, label: ReactNode, o: { disabled?: string | false; hint?: string; danger?: boolean } = {}) => (
    <Tooltip label={o.disabled || o.hint} side="left">
      <span className="flex">
        <button
          type="button"
          role="menuitem"
          disabled={!!o.disabled}
          onClick={() => act(a)}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-[13px] disabled:cursor-not-allowed disabled:opacity-45 ${
            o.danger ? "text-danger hover:bg-danger-soft" : "text-fg-secondary hover:bg-muted hover:text-fg"
          }`}
        >
          {label}
        </button>
      </span>
    </Tooltip>
  );
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      style={{ position: "fixed", left: Math.max(8, left - 220), top: Math.max(8, top) }}
      className="z-50 w-56 rounded-lg border border-line bg-surface p-1 shadow-menu"
    >
      <p className="truncate px-2 pb-1 pt-1 text-xs font-medium text-fg-muted">
        {label}
      </p>
      {item("rules", $t("workspace.flows-flow-canvas.editRules"), { hint: $t("workspace.flows-flow-canvas.editRulesHint") })}
      {item("run-from", $t("workspace.flows-flow-canvas.runFromHere"), { disabled: runFrom, hint: lastRun ? $t("workspace.flows-flow-canvas.aNewRunFromEarlierAgents", { id: String(lastRun.id) }) : undefined })}
      {item("test", $t("workspace.flows-flow-canvas.testThisAgentAlone"), { disabled: testAlone, hint: $t("workspace.flows-flow-canvas.runsThisAgentOnceWithThis") })}
      {item("pause", <>{$t("workspace.flows-flow-canvas.pauseBefore", { value: step.approve ? "✓ " : "" })}</>, { hint: $t("workspace.flows-flow-canvas.approvalInRules") })}
      <div className="-mx-1 my-1 h-px bg-line-faint" />
      {item("duplicate", <>{$rich("workspace.flows-flow-canvas.duplicateD", { MOD: MOD, span: (chunks) => <span className="ms-auto text-fg-subtle">{chunks}</span> })}</>, { hint: $t("workspace.flows-flow-canvas.aCopyBesideItInThe") })}
      {item("copy", <>{$rich("workspace.flows-flow-canvas.copyC", { MOD: MOD, span: (chunks) => <span className="ms-auto text-fg-subtle">{chunks}</span> })}</>, { hint: $t("workspace.flows-flow-canvas.theAgentSMarkdownOptionsAnd") })}
      {item("paste", <>{$rich("workspace.flows-flow-canvas.pasteAfterV", { MOD: MOD, span: (chunks) => <span className="ms-auto text-fg-subtle">{chunks}</span> })}</>, { hint: $t("workspace.flows-flow-canvas.copiedAgentsAsTheNextAgent") })}
      {folded != null && item("fold", $t("workspace.flows-flow-canvas.foldThisParallelGroup"), { hint: $t("workspace.flows-flow-canvas.drawTheGroupAsOneNode") })}
      <div className="-mx-1 my-1 h-px bg-line-faint" />
      {item("delete", <>{$rich("workspace.flows-flow-canvas.deleteDel", { span: (chunks) => <span className="ms-auto opacity-70">{chunks}</span> })}</>, { danger: true, hint: $t("workspace.flows-flow-canvas.asksFirstTheAgentFileStays") })}
    </div>
  );
}

// ---------- the command palette and the shortcut sheet ----------

/** Every word of the query, in order, somewhere in the label. */
function matches(label: string, q: string): boolean {
  const l = label.toLowerCase();
  let at = 0;
  for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const i = l.indexOf(w, at);
    if (i < 0) return false;
    at = i + w.length;
  }
  return true;
}

function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = commands.filter((c) => matches(c.label, q));
  const pick = Math.min(at, Math.max(0, list.length - 1));
  const run = (c: Command | undefined) => {
    if (!c || c.disabled) return;
    onClose();
    c.run();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent hideClose aria-describedby={undefined} className="top-[12vh] translate-y-0 rounded-lg">
        <DialogTitle className="sr-only">{$t("workspace.flows-flow-canvas.commands")}</DialogTitle>
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setAt((pick + 1) % Math.max(1, list.length));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setAt((pick - 1 + list.length) % Math.max(1, list.length));
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(list[pick]);
            }
          }}
          placeholder={$t("workspace.flows-flow-canvas.addAnAgentRunGoTo")}
          aria-label={$t("workspace.flows-flow-canvas.searchCommands")}
          className="w-full border-b border-line bg-surface px-4 py-3 text-sm text-fg outline-none placeholder:text-fg-subtle"
        />
        <ul role="listbox" className="max-h-[50vh] overflow-y-auto p-1">
          {list.length === 0 && <li className="px-3 py-2 text-xs text-fg-subtle">{$t("workspace.flows-flow-canvas.noCommandMatches")}</li>}
          {list.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === pick} aria-disabled={!!c.disabled}>
              <button
                type="button"
                onMouseEnter={() => setAt(i)}
                onClick={() => run(c)}
                disabled={!!c.disabled}
                className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-start text-sm disabled:cursor-not-allowed disabled:opacity-45 ${i === pick ? "bg-muted text-fg" : "text-fg-secondary"}`}
              >
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.disabled ? <span className="shrink-0 text-[11px] text-fg-subtle">{c.disabled}</span> : c.hint && <span className="shrink-0 text-[11px] text-fg-subtle">{c.hint}</span>}
                {c.keys && <Kbd className="shrink-0">{c.keys}</Kbd>}
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function ShortcutSheet({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent hideClose size="sm" className="max-w-md p-5">
        <DialogTitle className="text-base font-semibold text-fg">{$t("workspace.flows-flow-canvas.canvasShortcuts")}</DialogTitle>
        <DialogDescription className="mt-1">{$t("workspace.flows-flow-canvas.dragANodeBetweenColumnsTo")}</DialogDescription>
        <p className="mt-2 text-[13px] text-fg-tertiary">{$t("workspace.flows-flow-canvas.panHint")}</p>
        <p className="mt-3 text-xs font-medium text-fg-muted">{$t("workspace.flows-flow-canvas.forTheCanvasYouLastClicked")}</p>
        <dl className="mt-4 space-y-2 text-[13px]">
          {SHORTCUTS.map(([k, what]) => (
            <div key={k} className="flex gap-3">
              <dt className="w-36 shrink-0">
                <Kbd>{k}</Kbd>
              </dt>
              <dd className="text-fg-tertiary">{what}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex justify-end">
          <button type="button" autoFocus onClick={onClose} className={buttonVariants({ variant: "secondary", size: "md" })}>{$t("workspace.flows-flow-canvas.close")}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
