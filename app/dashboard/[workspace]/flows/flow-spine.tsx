"use client";

// The flow builder: the flow as a spine, read top to bottom — what starts
// it, then each numbered place in order. A `+` before, between and after
// every place adds an agent or a shape there (route by outcome, run
// together, run for each item, another flow); a card's "Add behavior" adds
// what that agent does here (check, retry, approval…); its menu adds an
// agent alongside it, moves it, edits the agent itself or removes it.
// Agents that run together share a bracket, a route shows its labelled
// exits, a loop a return rail over what it repeats, a rescue a dashed
// branch under the card it takes over from.
//
// Nothing about the drawing is saved: every change is a write of the
// markdown (core's flow-patterns edits, `expect`-guarded so a stale page is
// refused), then the spine is read again from the file. Every write here
// can be undone. Over it, on request, the last run: a status per agent,
// opening what it was given and what it answered.

import { $t } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { FlowStep } from "@/lib/store";
import { Chip as KitChip } from "@foldrun/ui/react/page";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { buttonVariants } from "@foldrun/ui/react/button";
import { cn } from "@foldrun/ui/react/cn";
import { IconButton, Tooltip } from "@foldrun/ui/react/tooltip";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@foldrun/ui/react/popover";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@foldrun/ui/react/menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@foldrun/ui/react/dialog";
import { Sheet, SheetContent, SheetTitle } from "@foldrun/ui/react/dialog";
import { triggerLine } from "./trigger-line";
import { LocalTime } from "@/components/local-time";
import { ArrowDownToLine, ChevronDown, ChevronLeft, ChevronRight, Clock, GitBranch, GripVertical, Hand, ListTree, MessageCircleQuestion, MoreHorizontal, Plus, Redo2, Repeat, Scale, ShieldAlert, Terminal, Undo2, Users, Workflow } from "lucide-react";
import {
  runStepsToNodes,
  pickRuns,
  recordEdit,
  planUndo,
  planRedo,
  emptyHistory,
  planMove,
  type AgentTeam,
  type CanvasWarning,
  type Chip,
  type DropTarget,
  type Gate,
  type History,
  type RunLite,
  type StepRunStatus,
  type StepRunView,
} from "@/components/flow-canvas-model";
import {
  buildSpine,
  gapBlocked,
  gapLabel,
  groupIndexOf,
  insertedIndex,
  loopWords,
  pickerRank,
  moveBlocked,
  moveOptions,
  pickerScroll,
  placeWords,
  routeSummary,
  type MoveOption,
  type SpineCard,
  type SpineGroup,
} from "@/components/flow-spine-model";
import type { BehaviorId } from "@/components/agent-rules-model";
import { removalImpact } from "@/lib/step-removal";
import { useRunOverlay } from "./use-run-overlay";
import { AgentRules } from "./agent-rules";
import { PickerPanel, type PickerEntry, type PickerSection, type PickerView } from "./picker-panel";
import { PatternSheet } from "./pattern-sheet";
import { patternFocusIndex, patternInserts, patternPickerSections, patternShiftsInspector, type PatternId } from "@/components/flow-pattern-model";
import type { PatternEdit } from "@/lib/flow-patterns";
import { NewAgentSheet } from "./new-agent-sheet";
import { AgentDefinitionSheet } from "./agent-definition-sheet";
import { RunDrawer } from "./run-drawer";
import { flowWrite } from "@/components/flow-write";
import { FlowText } from "./flow-text";
import { useViewerId } from "@/components/role";
import { Segmented } from "@foldrun/ui/react/segmented";

const CHIP_TONE: Record<Chip["tone"], "default" | "good" | "warn" | "bad" | "info"> = {
  default: "default",
  warning: "warn",
  info: "info",
  success: "good",
  error: "bad",
};
const GATE_ICON: Record<Gate["kind"], typeof Hand> = { approve: Hand, ask: MessageCircleQuestion, wait: Clock, hook: ShieldAlert };
const GATE_BEHAVIOR: Record<Gate["kind"], BehaviorId | null> = { approve: "approve", ask: "ask", wait: "wait", hook: null };
const STATUS_DOT: Record<StepRunStatus, string> = {
  pending: "bg-fg-subtle",
  running: "bg-info animate-pulse",
  completed: "bg-success",
  failed: "bg-danger",
  skipped: "border border-line-strong bg-surface",
  "awaiting-approval": "bg-warning",
};
const statusWord = (v: StepRunView | null) => {
  if (!v) return $t("workspace.flows-spine.statusNoRecord");
  switch (v.status) {
    case "pending": return $t("workspace.flows-spine.statusPending");
    case "running": return $t("workspace.flows-spine.statusRunning");
    case "completed": return $t("workspace.flows-spine.statusCompleted");
    case "failed": return $t("workspace.flows-spine.statusFailed");
    case "skipped": return $t("workspace.flows-spine.statusSkipped");
    case "awaiting-approval": return $t("workspace.flows-spine.statusAwaiting");
  }
};

export interface FlowSpineProps {
  workspace: string;
  tenant: string;
  flow: string;
  trigger: string;
  schedule: string | null;
  steps: FlowStep[];
  agents: AgentTeam[];
  knownFlows: string[];
  warnings: CanvasWarning[];
  usedBy: Record<string, string[]>;
  /** The flow file as it reads now — what every write expects and undo starts from. */
  raw?: string;
  /** This flow's recent runs, newest first, cut down (liteRun). */
  runs?: RunLite[];
  /** The flow's own `model:`, the one a new agent inherits. */
  flowModel?: string | null;
  /** Built-in tools a new agent may be given. */
  toolChoices?: readonly string[];
  /** "weekly.md": the file Text mode edits. */
  file: string;
  /** sha256 of `raw`, worked out on the server: Text mode's save names it. */
  rawSha: string;
  /** Open in Text mode (an old `?tab=edit` link). */
  startText?: boolean;
  /** Quiet extras at the end of the builder's row (Redraft with AI). */
  extras?: ReactNode;
}

const MODE_KEY = "foldrun.flow.mode";
// A picker opens under its +, clear of the top bar; above only when there is no room below.
const PICKER_ROOM = { top: 72, bottom: 16, left: 8, right: 8 };
const PICKER_OFFSET = 6; // the kit's PopoverContent sideOffset
/** The nearest ancestor that scrolls, else the page. */
const scrollerOf = (el: Element): Element => {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
};
/**
 * Once a picker is open: if it does not fit under its anchor, scroll by the
 * shortfall only (the open panel's real height, up to its 32rem cap), so it
 * sits under the + and not flipped over the header.
 */
const roomBelow = (el: Element | null) => {
  const panel = document.querySelector("[data-spine-picker] [role=group]");
  if (!el || !(panel instanceof HTMLElement)) return;
  const list = panel.querySelector<HTMLElement>("[data-picker-list]");
  const cap = 32 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const wanted = Math.min(cap, panel.offsetHeight + (list ? list.scrollHeight - list.clientHeight : 0));
  const r = el.getBoundingClientRect();
  const by = pickerScroll({ anchorTop: r.top, anchorBottom: r.bottom, viewport: window.innerHeight, picker: wanted, offset: PICKER_OFFSET, room: PICKER_ROOM });
  if (by > 0) scrollerOf(el).scrollBy({ top: by, behavior: "instant" });
};

/** An open picker: where it inserts, and for "Add alongside" the card it is anchored to. */
type Picker = { target: DropTarget; from: "gap" | "card"; card?: number };
type Toast = { text: string; tone: "good" | "bad" | "default"; undo?: boolean };

export function FlowSpine({ workspace, tenant, flow, trigger, schedule, steps, agents, knownFlows, warnings, usedBy, raw = "", runs = [], flowModel = null, toolChoices = [], file, rawSha, startText = false, extras }: FlowSpineProps) {
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  const [toast, setToast] = useState<Toast | null>(null);
  const [inspected, setInspected] = useState<number | null>(null);
  const [openReq, setOpenReq] = useState<{ id: BehaviorId; nonce: number } | null>(null);
  const [focusInstruction, setFocusInstruction] = useState(false);
  const rulesDirty = useRef(false);
  const nonce = useRef(0);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pattern, setPattern] = useState<{ id: PatternId; rail: number; fromInspector: boolean } | null>(null);
  const [addedAgents, setAddedAgents] = useState<string[]>([]);
  const patternOpener = useRef<HTMLElement | null>(null);
  const [newAgent, setNewAgent] = useState<DropTarget | null>(null);
  const [definition, setDefinition] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [folded, setFolded] = useState<number[]>([]);
  const [showRun, setShowRun] = useState(false);
  const [drawer, setDrawer] = useState<number | null>(null);
  const [history, setHistoryState] = useState<History>(emptyHistory);
  const historyRef = useRef(history);
  const setHistory = (next: History) => {
    historyRef.current = next;
    setHistoryState(next);
  };
  // The agent just inserted, selected once the page has the file it is in.
  const [pendingFocus, setPendingFocus] = useState<{ index: number; from: string; cardOnly?: boolean } | null>(null);
  const focusNext = (index: number) => setPendingFocus({ index, from: raw });
  // Visual or Text: remembered in this browser, per person.
  const [mode, setMode] = useState<"visual" | "text">(startText ? "text" : "visual");
  useEffect(() => {
    if (startText) return;
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a browser-only preference, read once after mount
      if (localStorage.getItem(MODE_KEY) === "text") setMode("text");
    } catch {
      /* no storage: Visual */
    }
  }, [startText]);
  // Text mode's draft and the file it was started from (and that file's
  // sha): a save names that revision, so a draft never lands over a change
  // made since (a refresh, an undo, another tab) — the write is refused.
  const [textDraft, setTextDraft] = useState(raw);
  const [textBase, setTextBase] = useState({ text: raw, sha: rawSha });
  const textDirty = textDraft !== textBase.text;
  // The texts saves made here have replaced: the page's copy is one of them
  // until its refresh lands, and is not taken for a newer file.
  const [replaced, setReplaced] = useState<string[]>([]);
  if (replaced.length && raw === textBase.text) setReplaced([]);
  // The file moved on and the text holds no edits (or is exactly the file
  // now): it follows the file.
  if (raw !== textBase.text && !replaced.includes(raw) && (!textDirty || textDraft === raw)) {
    setTextBase({ text: raw, sha: rawSha });
    setTextDraft(raw);
  }
  const viewerId = useViewerId();
  const draftKey = `foldrun.flow-text:${viewerId}:${tenant}:${workspace}:${file}`;
  // Unsaved text kept in this tab, given back when the page opens again on
  // the same revision (Back, Forward, a reload).
  useEffect(() => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as { sha: string; draft: string } | null;
      if (kept && kept.sha === rawSha && kept.draft !== raw) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only storage, read once after mount
        setTextDraft(kept.draft);
        setMode("text");
      }
    } catch {
      /* nothing kept */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the revision the page opened on
  }, [draftKey]);
  useEffect(() => {
    try {
      if (textDirty) sessionStorage.setItem(draftKey, JSON.stringify({ sha: textBase.sha, draft: textDraft }));
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* not kept */
    }
  }, [textDirty, textDraft, textBase.sha, draftKey]);
  const [cursorLine, setCursorLine] = useState(1);
  const [goTo, setGoTo] = useState<{ line: number; nonce: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The inspector sits beside the spine when there is room for both.
  const wide = width >= 1140;
  const twoUp = Math.min(width, 720) >= 680;

  const teams = useMemo(() => Object.fromEntries(agents.map((a) => [a.name, a])), [agents]);
  const spine = useMemo(() => buildSpine({ steps, agents: teams, flows: knownFlows, warnings }), [steps, teams, knownFlows, warnings]);
  const agentNames = agents.map((a) => a.name);
  const pendingAgents = addedAgents.filter((name) => !agentNames.includes(name));
  if (pendingAgents.length !== addedAgents.length) setAddedAgents(pendingAgents);
  const otherFlows = knownFlows.filter((f) => f !== flow);
  const flowUrl = `/v1/projects/${workspace}/flows/${flow}`;

  // --- the run over the spine ---
  const { live, last } = pickRuns(runs);
  const watched = showRun ? (live ?? last) : null;
  const { run: shownRun } = useRunOverlay(workspace, tenant, watched?.id ?? null, watched);
  const views = useMemo(() => (showRun && shownRun ? runStepsToNodes(steps, shownRun.steps) : null), [showRun, shownRun, steps]);

  // --- writes ---
  const say = (text: string, tone: Toast["tone"] = "default", undo = false) => {
    const t = { text, tone, undo };
    setToast(t);
    if (!undo) setTimeout(() => setToast((x) => (x === t ? null : x)), 3000);
  };
  const send = async (body: Record<string, unknown>): Promise<boolean> => {
    say($t("workspace.flows-spine.saving"));
    try {
      const res = await flowWrite({ url: flowUrl, method: "PATCH", tenant, body, expect: raw || undefined });
      if (!res.ok) throw new Error(res.error);
      if (res.before !== undefined && res.text !== undefined) setHistory(recordEdit(historyRef.current, res.before, res.text));
      say($t("workspace.flows-spine.saved"), "good");
      router.refresh();
      return true;
    } catch (err) {
      say($t("workspace.flows-spine.notSaved", { why: err instanceof Error ? err.message : String(err) }), "bad");
      return false;
    }
  };
  const edit = (e: unknown) => send({ edit: e });

  // The file changed under us: an undo would step over it, so history goes.
  useEffect(() => {
    const h = historyRef.current;
    if (!raw || h.wrote === null || raw === h.wrote) return;
    if (raw === h.past[h.past.length - 1] || raw === h.future[h.future.length - 1]) return;
    setHistory(emptyHistory());
  }, [raw]);

  // A new agent, once the page has read the file again: selected, its
  // instruction focused.
  useEffect(() => {
    if (!pendingFocus || raw === pendingFocus.from) return;
    const i = pendingFocus.index;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the file the insert wrote has just arrived
    setPendingFocus(null);
    // An open inspector holding unsaved changes keeps them: the new agent waits on the page.
    if (!steps[i]) return;
    if (pendingFocus.cardOnly) {
      const place = groupIndexOf(spine, i) + 1;
      setFolded((groups) => groups.filter((n) => n !== place));
      requestAnimationFrame(() => {
        const card = root.current?.querySelector<HTMLElement>(`[data-card="${i}"]`);
        card?.focus({ preventScroll: true });
        card?.scrollIntoView({ block: "nearest" });
      });
      return;
    }
    if (rulesDirty.current) return;
    setInspected(i);
    setFocusInstruction(true);
    requestAnimationFrame(() => root.current?.querySelector(`[data-card="${i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }, [raw, steps, spine, pendingFocus]);

  const travel = async (redo: boolean) => {
    const h = historyRef.current;
    if (!(redo ? h.future : h.past).length) return say(redo ? $t("workspace.flows-spine.nothingToRedo") : $t("workspace.flows-spine.nothingToUndo"));
    const current = h.wrote ?? raw;
    const plan = redo ? planRedo(h, current) : planUndo(h, current);
    if ("refused" in plan) {
      setHistory(plan.next);
      return say(plan.refused, "bad");
    }
    try {
      const res = await flowWrite({ url: flowUrl, method: "PATCH", tenant, body: { restore: plan.write }, expect: current });
      if (!res.ok && res.stale) {
        setHistory(emptyHistory());
        return say($t("workspace.flows-spine.undoChangedOutside"), "bad");
      }
      if (!res.ok) throw new Error(res.error);
      setHistory(plan.next);
      say(redo ? $t("workspace.flows-spine.redone") : $t("workspace.flows-spine.undone"), "good");
      router.refresh();
    } catch (err) {
      say($t("workspace.flows-spine.notSaved", { why: err instanceof Error ? err.message : String(err) }), "bad");
    }
  };

  // --- selection: the inspector follows it, asking before dropping a draft ---
  const confirmDiscardRules = () => confirm({
    title: $t("workspace.flows-spine.discardTitle", { label: spine.flatMap((g) => g.cards).find((c) => c.index === inspected)?.label ?? "" }),
    body: $t("workspace.flows-spine.discardBody"),
    confirmLabel: $t("workspace.flows-spine.discard"),
    cancelLabel: $t("workspace.flows-spine.keepEditing"),
  });
  const select = async (index: number | null, open?: BehaviorId) => {
    if (index !== inspected && rulesDirty.current && inspected != null) {
      if (!await confirmDiscardRules()) return false;
      rulesDirty.current = false;
    }
    setFocusInstruction(false);
    setInspected(index);
    setOpenReq(open ? { id: open, nonce: ++nonce.current } : null);
    return true;
  };
  const switchMode = async (next: "visual" | "text") => {
    if (next === mode) return;
    if (next === "visual" && textDirty) {
      const drop = await confirm({
        title: $t("workspace.flows-spine.leaveTextTitle"),
        body: $t("workspace.flows-spine.leaveTextBody"),
        confirmLabel: $t("workspace.flows-spine.discard"),
        cancelLabel: $t("workspace.flows-spine.keepEditing"),
      });
      if (!drop) return;
      setTextDraft(raw);
      setTextBase({ text: raw, sha: rawSha });
    }
    if (next === "text" && rulesDirty.current) {
      const drop = await confirm({
        title: $t("workspace.flows-spine.leaveVisualTitle"),
        body: $t("workspace.flows-spine.discardBody"),
        confirmLabel: $t("workspace.flows-spine.discard"),
        cancelLabel: $t("workspace.flows-spine.keepEditing"),
      });
      if (!drop) return;
      rulesDirty.current = false;
    }
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* not remembered */
    }
    if (next === "text") {
      // The selected agent's line, under the cursor.
      const line = inspected != null ? steps[inspected]?.line : undefined;
      setGoTo(line ? { line, nonce: ++nonce.current } : null);
    } else {
      // The agent whose line the cursor was in, selected.
      let at: number | null = null;
      steps.forEach((st, i) => {
        if (st.line && st.line <= cursorLine) at = i;
      });
      setInspected(at);
      setOpenReq(null);
      setFocusInstruction(false);
    }
    setMode(next);
  };
  const diagnostics = useMemo(
    () => warnings.filter((w) => w.step != null && steps[w.step]?.line).map((w) => ({ line: steps[w.step!].line!, message: w.message, level: w.level === "error" ? ("error" as const) : ("warn" as const) })),
    [warnings, steps],
  );

  const onDirty = useCallback((d: boolean) => {
    rulesDirty.current = d;
  }, []);

  /** One agent, alone, as a test run with its instruction here; its run page opens. */
  const testAlone = async (index: number) => {
    const st = steps[index];
    if (!st || st.subflow) return;
    say($t("workspace.flows-spine.starting"));
    try {
      const res = await fetch(`/v1/projects/${workspace}/agents/${encodeURIComponent(st.agent)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ task: st.instruction ?? "", test: true }),
      });
      const data = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? `${res.status}`);
      if (data.runId) router.push(`/dashboard/${workspace}/runs/${data.runId}${tenant !== "default" ? `?tenant=${tenant}` : ""}`);
    } catch (err) {
      say($t("workspace.flows-spine.notStarted", { why: err instanceof Error ? err.message : String(err) }), "bad");
    }
  };

  // --- inserting ---
  const insertAgent = async (target: DropTarget, name: string, instruction = "") => {
    const at = target.kind === "column" ? { column: target.column } : { rail: target.rail };
    const ok = await edit({ op: "insert", target: name, ...(instruction ? { instruction } : {}), at });
    if (ok) focusNext(insertedIndex(steps, target));
    return ok;
  };
  const openPattern = (id: PatternId, rail: number, opener?: HTMLElement | null, fromInspector = false) => {
    patternOpener.current = opener ?? root.current?.querySelector<HTMLElement>(`[data-gap="${rail}"] button, [data-empty-flow-trigger]`) ?? null;
    setPicker(null);
    setPattern({ id, rail, fromInspector });
  };

  const savePattern = async (edit: PatternEdit, rail: number, expect: string) => {
    const inserted = insertedIndex(steps, { kind: "gap", rail });
    const shiftsInspector = patternShiftsInspector(edit, inserted, inspected);
    const dirty = rulesDirty.current;
    const closeInspector = dirty || pattern?.fromInspector || shiftsInspector;
    if (dirty || shiftsInspector) {
      const proceed = dirty ? await confirmDiscardRules() : await confirm({
        title: $t("workspace.flows-patterns.closeInspector"),
        body: $t("workspace.flows-patterns.closeInspectorBody"),
        confirmLabel: $t("workspace.flows-patterns.save"),
        cancelLabel: $t("workspace.flows-patterns.cancel"),
        destructive: false,
      });
      if (!proceed) return "cancelled";
    }
    try {
      const result = await flowWrite({ url: flowUrl, method: "PATCH", tenant, body: { edit }, expect });
      if (!result.ok) {
        if (result.stale) return "stale";
        throw new Error(result.error);
      }
      if (result.before !== undefined && result.text !== undefined) {
        setHistory(recordEdit(historyRef.current, result.before, result.text));
      }
      if (closeInspector) {
        rulesDirty.current = false;
        setInspected(null);
        setOpenReq(null);
        setFocusInstruction(false);
      }
      const index = patternFocusIndex(edit, inserted);
      if (result.text !== expect) setPendingFocus({ index, from: expect, cardOnly: true });
      setPattern(null);
      say($t("workspace.flows-spine.saved"), "good");
      router.refresh();
      return "saved";
    } catch (err) {
      say($t("workspace.flows-spine.notSaved", { why: err instanceof Error ? err.message : String(err) }), "bad");
      return "failed";
    }
  };

  const routeFrom = (index: number, opener?: HTMLButtonElement | null) => {
    const k = groupIndexOf(spine, index);
    if (spine[k + 1]?.kind === "route") return say($t("workspace.flows-spine.alreadyRoutes", { label: spine[k].label }), "bad");
    const shut = gapBlocked(spine, k + 1);
    if (shut) return say(shut, "bad");
    // The route sheet takes focus while the inspector keeps its draft.
    openPattern("route", k + 1, opener ?? root.current?.querySelector<HTMLElement>(`[data-card="${index}"]`), true);
  };

  // Entry callbacks run only when picked.
  /* eslint-disable react-hooks/refs */
  const pickerSections = (p: Picker) => (q: string, view: PickerView): PickerSection[] => {
    const layout = patternPickerSections(view, !!q.trim(), p.target.kind === "column");
    const rail = p.target.kind === "gap" ? p.target.rail : 0;
    const gapRestriction = p.target.kind === "gap" ? gapBlocked(spine, rail) : null;
    const newEntry: PickerEntry = {
      key: "new",
      title: $t("workspace.flows-spine.newAgent"),
      help: $t("workspace.flows-spine.newAgentHelp"),
      aliases: $t("workspace.flows-spine.newAgentAliases"),
      disabled: gapRestriction,
      onPick: () => { setPicker(null); setNewAgent(p.target); },
    };
    const agentEntries: PickerEntry[] = layout.agents ? agents.map((a) => ({
      key: `a:${a.name}`, title: a.name, ltr: true, disabled: gapRestriction,
      help: a.description || $t("workspace.flows-spine.noRole"),
      onPick: () => { setPicker(null); void insertAgent(p.target, a.name); },
    })) : [];
    if (layout.agents) agentEntries.push(newEntry);

    const patterns = patternWords();
    const patternGroups = layout.groups.map((group) => group.map((id): PickerEntry => {
      const { icon: Icon, ...words } = patterns[id];
      return {
        key: id, ...words, icon: <Icon className="size-4 shrink-0 text-fg-muted" aria-hidden />,
        disabled: (patternInserts(id, !!spine[rail]) && gapRestriction)
          || (id === "subflow" && !otherFlows.length ? $t("workspace.flows-spine.noOtherFlow") : null)
          || (id === "fallback" && !spine[rail - 1]?.cards.some((c) => !steps[c.index].subflow)
            ? $t("workspace.flows-patterns.noEligible") : null),
        onPick: () => openPattern(id, rail),
      };
    }));
    if (q.trim()) {
      const entries = [...agentEntries, ...patternGroups.flat()].map((e) => ({ e, rank: pickerRank(q, e.title, e.help, e.aliases) }))
        .filter(({ rank }) => Number.isFinite(rank)).sort((a, b) => a.rank - b.rank).map(({ e }) => e);
      return [{ key: "results", prefiltered: true, entries }];
    }
    if (p.target.kind === "column") return [{ key: "agents", title: $t("workspace.flows-spine.sectionAgents"), entries: agentEntries }];
    const browse: PickerEntry = view === "agents"
      ? { key: "back", title: $t("workspace.flows-patterns.back"), view: "initial" }
      : { key: "browse", title: $t("workspace.flows-patterns.addAgent"), view: "agents" };
    if (view === "agents") return [{ key: "browse", entries: [browse, newEntry, ...agentEntries.filter((e) => e.key !== "new")] }];
    const groupLabels = [
      $t("workspace.flows-patterns.control"), $t("workspace.flows-patterns.recovery"),
      $t("workspace.flows-patterns.people"), $t("workspace.flows-patterns.reuse"),
    ];
    if (view === "all") return [
      { key: "back", entries: [{
        key: "back", title: $t("workspace.flows-patterns.fewer"), view: "initial",
        icon: <ChevronLeft aria-hidden className="size-4 rtl:scale-x-[-1]" />,
      }] },
      ...patternGroups.map((entries, i) => ({ key: `patterns-${i}`, title: groupLabels[i], entries })),
      { key: "browse", entries: [browse] },
    ];
    return [
      { key: "browse", entries: [browse] },
      { key: "patterns", title: $t("workspace.flows-patterns.patterns"), entries: [
        ...patternGroups.flat(), { key: "all", title: $t("workspace.flows-patterns.all"), view: "all" },
      ] },
    ];
  };
  /* eslint-enable react-hooks/refs */

  // --- removing, moving ---
  const remove = async (index: number) => {
    const s = steps[index];
    if (!s) return;
    const impact = removalImpact(steps, index);
    const extra = impact.notes.length > 1;
    if (extra) {
      const ok = await confirm({
        title: $t("workspace.flows-spine.removeTitle", { label: impact.label }),
        body: (
          <ul className="list-disc space-y-1 ps-4">
            {impact.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ),
        confirmLabel: $t("workspace.flows-spine.remove"),
      });
      if (!ok) return;
    }
    const label = spine.flatMap((g) => g.cards).find((c) => c.index === index)?.label ?? impact.label;
    rulesDirty.current = false;
    setInspected(null);
    if (await edit({ op: "remove", step: index })) say($t("workspace.flows-spine.removed", { label }), "default", true);
  };

  const doMove = async (index: number, o: MoveOption) => {
    if (o.blocked) return say(o.blocked, "bad");
    const plan = planMove(steps, index, o.target);
    if (!("groups" in plan)) return;
    rulesDirty.current = false;
    setInspected(null);
    await send({ groups: plan.groups });
  };

  const options = useMemo(() => (dragging != null ? moveOptions(steps, spine, dragging) : []), [dragging, steps, spine]);
  const optionFor = (t: DropTarget) => options.find((o) => o.target.kind === t.kind && (t.kind === "gap" ? (o.target as { rail: number }).rail === t.rail : (o.target as { column: number }).column === t.column)) ?? null;
  const dropProps = (t: DropTarget, key: string) => {
    const o = optionFor(t);
    return {
      onDragOver: (e: DragEvent) => {
        if (dragging == null || !o || o.blocked) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (over !== key) setOver(key);
      },
      onDragLeave: () => setOver((x) => (x === key ? null : x)),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const i = dragging;
        setDragging(null);
        setOver(null);
        if (i != null && o) void doMove(i, o);
      },
    };
  };

  // Dropped on a card itself: the two run together, or the page says why not.
  const cardDropProps = (index: number, column: number) => {
    if (dragging == null || dragging === index) return {};
    const key = `card:${index}`;
    return {
      onDragOver: (e: DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (over !== key) setOver(key);
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver((x) => (x === key ? null : x));
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const o = optionFor({ kind: "column", column });
        setDragging(null);
        setOver(null);
        // No option for its own group: they run together already.
        if (o) void doMove(dragging, o);
        else say($t("components.flow-spine-model.alreadyThere"));
      },
    };
  };

  // --- pieces ---
  const inspectedCard = inspected != null ? (spine.flatMap((g) => g.cards).find((c) => c.index === inspected) ?? null) : null;
  const inspectedGroup = inspected != null ? groupIndexOf(spine, inspected) : -1;

  const gap = (rail: number) => {
    const blocked = gapBlocked(spine, rail);
    const label = gapLabel(spine, rail);
    const open = picker?.from === "gap" && picker.target.kind === "gap" && picker.target.rail === rail;
    if (dragging != null) {
      const o = optionFor({ kind: "gap", rail });
      if (!o) return <div className="mx-auto h-8 w-px bg-line" aria-hidden />;
      const key = `gap:${rail}`;
      return (
        <div
          {...dropProps({ kind: "gap", rail }, key)}
          data-drop={key}
          className={cn(
            "my-2 rounded-lg border-2 border-dashed px-3 py-2 text-center text-[13px] leading-[18px] font-medium",
            o.blocked ? "border-line text-fg-subtle" : over === key ? "border-accent bg-accent-soft text-fg" : "border-line-strong text-fg-secondary",
          )}
        >
          {o.label}
          <span className="block font-normal">{o.blocked ?? o.preview}</span>
        </div>
      );
    }
    return (
      <div className="relative flex h-10 scroll-mt-28 items-center justify-center" data-gap={rail}>
        <span className="absolute inset-y-0 start-1/2 w-px bg-line" aria-hidden />
        <Popover
          open={open}
          onOpenChange={(o) => {
            setPicker(o ? { target: { kind: "gap", rail }, from: "gap" } : null);
            if (o) requestAnimationFrame(() => roomBelow(root.current?.querySelector(`[data-gap="${rail}"]`) ?? null));
          }}
        >
          <Tooltip label={blocked ?? label}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={label}
                className="relative z-10 grid size-7 place-items-center rounded-full border border-line-strong bg-surface text-fg-muted shadow-sm hover:border-fg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <Plus className="size-4" aria-hidden />
              </button>
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent data-spine-picker side="bottom" collisionPadding={PICKER_ROOM} align="center" className="w-[min(24rem,calc(100vw-2rem))] p-0">
            <PickerPanel placeholder={$t("workspace.flows-spine.findAgentOrPattern")} label={label} sections={pickerSections({ target: { kind: "gap", rail }, from: "gap" })} />
          </PopoverContent>
        </Popover>
      </div>
    );
  };

  const card = (c: SpineCard, g: SpineGroup) => {
    const selected = inspected === c.index;
    const view = views ? (views[c.index] ?? null) : undefined;
    const worst = c.problems[0];
    const locked = moveBlocked(spine, c.index);
    const team = !c.step.subflow && c.agent;
    const alongsideOpen = picker?.from === "card" && picker.target.kind === "column" && picker.target.column === g.n - 1 && picker.card === c.index;
    return (
      <div key={c.index} className="min-w-0">
        {c.route && (
          <button type="button" onClick={() => void select(c.index, "branch")} className="mb-1 inline-flex items-center gap-1 text-[13px] leading-[18px] font-medium text-info hover:underline">
            {c.route.kind === "case" ? (
              <>
                {$t("workspace.flows-spine.whenOutcome")} <bdi className="font-mono">{c.route.value}</bdi>
              </>
            ) : (
              $t("workspace.flows-spine.otherwise")
            )}
            <span aria-hidden>→</span>
          </button>
        )}
        <Popover open={alongsideOpen} onOpenChange={(o) => !o && setPicker(null)}>
          <PopoverAnchor asChild>
            <article
              data-card={c.index}
              tabIndex={-1}
              {...cardDropProps(c.index, g.n - 1)}
              aria-current={selected ? "true" : undefined}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button, a, [role=menu]")) return;
                void select(c.index);
              }}
              className={cn(
                "cursor-pointer scroll-mt-28 rounded-lg border bg-surface p-4 shadow-sm transition-colors",
                selected ? "border-accent ring-2 ring-accent" : "border-line hover:border-line-strong",
                c.missing && "border-dashed",
                dragging === c.index && "opacity-50",
                over === `card:${c.index}` && "border-accent bg-accent-soft",
              )}
            >
              {c.gates.length > 0 && (
                <div className="-mx-4 -mt-4 mb-3 flex flex-wrap gap-1.5 rounded-t-lg border-b border-line bg-sunken px-4 py-2">
                  {c.gates.map((gt, k) => {
                    const Icon = GATE_ICON[gt.kind];
                    const b = GATE_BEHAVIOR[gt.kind];
                    return (
                      <button key={k} type="button" disabled={!b} onClick={() => b && void select(c.index, b)} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                        <KitChip tone={gt.kind === "wait" ? "default" : "warn"} hint={gt.title}>
                          <Icon aria-hidden />
                          {gt.label}
                        </KitChip>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="flex items-start gap-2">
                <Tooltip label={locked ?? $t("workspace.flows-spine.dragToMove")}>
                  <button
                    type="button"
                    draggable={!locked}
                    aria-label={$t("workspace.flows-spine.moveLabel", { label: c.label })}
                    aria-disabled={!!locked}
                    onClick={() => !locked && setMoveFor(c.index)}
                    onDragStart={(e) => {
                      if (locked) return e.preventDefault();
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", c.label);
                      setDragging(c.index);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    className={cn("-ms-1 mt-0.5 shrink-0 rounded p-0.5 text-fg-subtle hover:text-fg", locked ? "cursor-not-allowed opacity-40" : "cursor-grab")}
                  >
                    <GripVertical className="size-4" aria-hidden />
                  </button>
                </Tooltip>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-base leading-[22px] font-semibold text-fg">
                    <button type="button" onClick={() => void select(c.index)} className="max-w-full truncate text-start hover:underline focus-visible:underline focus-visible:outline-none">
                      {c.label}
                    </button>
                  </h3>
                  {c.agent?.description && <p className="truncate text-[13px] leading-[18px] text-fg-muted">{c.agent.description}</p>}
                </div>
                {view !== undefined && (
                  <button
                    type="button"
                    disabled={!view}
                    onClick={() => setDrawer(c.index)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[13px] leading-[18px] font-medium text-fg-secondary hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
                    data-run-status={view?.status ?? "none"}
                  >
                    <span className={cn("size-2 rounded-full", view ? STATUS_DOT[view.status] : "border border-dashed border-fg-subtle")} aria-hidden />
                    {statusWord(view)}
                    {view?.instances && <span className="text-fg-muted">{$t("workspace.flows-spine.itemsDone", { done: view.instances.done, total: view.instances.total })}</span>}
                  </button>
                )}
                <Menu>
                  <MenuTrigger asChild>
                    <IconButton label={$t("workspace.flows-spine.menuFor", { label: c.label })}>
                      <MoreHorizontal />
                    </IconButton>
                  </MenuTrigger>
                  <MenuContent>
                    <MenuItem
                      onSelect={() => {
                        setPicker({ target: { kind: "column", column: g.n - 1 }, from: "card", card: c.index });
                        requestAnimationFrame(() => roomBelow(root.current?.querySelector(`[data-card="${c.index}"]`) ?? null));
                      }}
                      disabled={!!g.locked}
                    >
                      {$t("workspace.flows-spine.addAlongside")}
                    </MenuItem>
                    <MenuItem onSelect={() => setMoveFor(c.index)} disabled={!!locked}>
                      {$t("workspace.flows-spine.move")}
                    </MenuItem>
                    {team && <MenuItem onSelect={() => setDefinition(c.step.agent)}>{$t("workspace.flows-spine.editDefinition")}</MenuItem>}
                    {team && <MenuItem onSelect={() => void testAlone(c.index)}>{$t("workspace.flows-spine.testAlone")}</MenuItem>}
                    <MenuSeparator />
                    <MenuItem tone="danger" onSelect={() => void remove(c.index)}>
                      {$t("workspace.flows-spine.removeFromFlow")}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
              {c.step.instruction ? (
                <p className="mt-2 line-clamp-3 text-sm leading-[21px] text-fg-secondary">{c.step.instruction}</p>
              ) : (
                <p className="mt-2 text-sm leading-[21px] text-fg-subtle">{$t("workspace.flows-spine.noInstruction")}</p>
              )}
              {c.chips.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {c.chips.map((ch, k) => (
                    <KitChip key={k} tone={CHIP_TONE[ch.tone]} hint={ch.title}>
                      <bdi>{ch.label}</bdi>
                    </KitChip>
                  ))}
                </div>
              )}
              {worst && (
                <button type="button" onClick={() => void select(c.index)} className={cn("mt-3 block w-full text-start text-sm leading-[21px] font-medium", worst.level === "error" ? "text-danger" : "text-warning")}>
                  {worst.message}
                  {c.problems.length > 1 && <span className="font-normal text-fg-muted"> {$t("workspace.flows-spine.moreProblems", { n: c.problems.length - 1 })}</span>}
                </button>
              )}
            </article>
          </PopoverAnchor>
          <PopoverContent data-spine-picker side="bottom" collisionPadding={PICKER_ROOM} align="start" className="w-[min(24rem,calc(100vw-2rem))] p-0">
            <PickerPanel
              placeholder={$t("workspace.flows-spine.findAgent")}
              label={$t("workspace.flows-spine.addAlongside")}
              sections={pickerSections({ target: { kind: "column", column: g.n - 1 }, from: "card" })}
            />
          </PopoverContent>
        </Popover>
        {c.rescuer && (
          <button
            type="button"
            onClick={() => void select(c.index, "onFail")}
            className="ms-6 mt-0 block border-s-2 border-dashed border-danger ps-4 pt-2 text-start"
          >
            <span className="block rounded-lg border border-dashed border-danger-line bg-surface px-3 py-2 text-[13px] leading-[18px] font-medium text-danger">
              {$t("workspace.flows-spine.onFailure", { agent: c.rescuer.name })}
              {c.rescuer.missing && <span className="block font-normal">{$t("workspace.flows-spine.rescuerMissing")}</span>}
            </span>
          </button>
        )}
      </div>
    );
  };

  const alongsideDrop = (g: SpineGroup) => {
    if (dragging == null) return null;
    const t: DropTarget = { kind: "column", column: g.n - 1 };
    const o = optionFor(t);
    if (!o) return null;
    const key = `col:${g.n - 1}`;
    return (
      <div
        {...dropProps(t, key)}
        data-drop={key}
        className={cn(
          "mt-2 rounded-lg border-2 border-dashed px-3 py-2 text-center text-[13px] leading-[18px] font-medium",
          o.blocked ? "border-line text-fg-subtle" : over === key ? "border-accent bg-accent-soft text-fg" : "border-line-strong text-fg-secondary",
        )}
      >
        {o.label}
        <span className="block font-normal">{o.blocked ?? o.preview}</span>
      </div>
    );
  };

  const groupBlock = (g: SpineGroup, k: number): ReactNode => {
    const next = spine[k + 1];
    if (g.kind === "single") {
      return (
        <div key={`g${g.n}`} data-group={g.n}>
          {g.cards.map((c) => card(c, g))}
          {alongsideDrop(g)}
        </div>
      );
    }
    if (g.kind === "parallel") {
      return (
        <section key={`g${g.n}`} data-group={g.n} aria-label={$t("workspace.flows-spine.togetherLabel", { label: g.label })} className="border-s-2 border-line-strong ps-4">
          <p className="mb-2 text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-spine.runTogether", { n: g.n, count: g.cards.length })}</p>
          <div className={cn("grid gap-2", twoUp ? "grid-cols-2" : "grid-cols-1")}>{g.cards.map((c) => card(c, g))}</div>
          <p className="mt-2 text-[13px] leading-[18px] text-fg-muted">{next ? $t("workspace.flows-spine.joinBefore", { label: next.label }) : $t("workspace.flows-spine.joinEnd")}</p>
          {alongsideDrop(g)}
        </section>
      );
    }
    const shut = folded.includes(g.n);
    const decider = spine[k - 1];
    const sum = routeSummary(g);
    return (
      <section key={`g${g.n}`} data-group={g.n} aria-label={$t("workspace.flows-spine.routeLabel", { label: g.label })} className="border-s-2 border-info-line ps-4">
        <button
          type="button"
          aria-expanded={!shut}
          onClick={() => setFolded((f) => (shut ? f.filter((x) => x !== g.n) : [...f, g.n]))}
          className="mb-2 flex items-center gap-1 text-[13px] leading-[18px] font-medium text-info"
        >
          {shut ? <ChevronRight className="size-4 rtl:rotate-180" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
          {decider ? $t("workspace.flows-spine.routeHeader", { label: decider.label }) : $t("workspace.flows-spine.routeHeaderFirst")}
        </button>
        {shut ? (
          <button type="button" onClick={() => setFolded((f) => f.filter((x) => x !== g.n))} className="w-full rounded-lg border border-line bg-surface p-4 text-start text-sm leading-[21px] text-fg-secondary">
            {$t("workspace.flows-spine.routeFolded", { condition: sum.condition, first: sum.first, count: sum.count })}
          </button>
        ) : (
          <div className="space-y-3">{g.cards.map((c) => card(c, g))}</div>
        )}
        {alongsideDrop(g)}
      </section>
    );
  };

  // Groups, with a loop's rail drawn around the group it returns to and itself.
  const body: ReactNode[] = [];
  for (let k = 0; k < spine.length; k++) {
    const g = spine[k];
    const next = spine[k + 1];
    if (next?.loop && k + 1 > 0) {
      const words = loopWords(spine, k + 1);
      body.push(
        <div key={`loop${next.n}`} className="relative ps-6" data-loop={next.n}>
          {/* The rail is the scope: everything beside it repeats. */}
          <span className="absolute top-8 bottom-6 start-1 border-s-2 border-accent-soft" aria-hidden />
          <button
            type="button"
            onClick={() => void select(next.loop!.index, "repeat")}
            aria-label={words ?? undefined}
            className="mb-2 -ms-5 inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[13px] leading-[18px] font-medium text-fg-secondary hover:bg-muted hover:text-fg"
          >
            <Repeat className="size-4" aria-hidden />
            {next.loop.until ? $t("workspace.flows-spine.repeatShortUntil", { until: next.loop.until, times: next.loop.times }) : $t("workspace.flows-spine.repeatShort", { times: next.loop.times })}
          </button>
          {groupBlock(g, k)}
          {gap(k + 1)}
          {groupBlock(next, k + 1)}
        </div>,
      );
      body.push(<div key={`gap${k + 2}`}>{gap(k + 2)}</div>);
      k++;
      continue;
    }
    body.push(groupBlock(g, k));
    body.push(<div key={`gap${k + 1}`}>{gap(k + 1)}</div>);
  }

  const inspector = inspectedCard && (
    <AgentRules
      key={inspectedCard.index + ":" + inspectedCard.label}
      workspace={workspace}
      flow={flow}
      tenant={tenant}
      index={inspectedCard.index}
      step={inspectedCard.step}
      label={inspectedCard.label}
      agents={agentNames}
      agentTools={inspectedCard.agent?.tools}
      previousLabel={spine[inspectedGroup - 1]?.label ?? null}
      expect={() => raw || undefined}
      open={openReq}
      focusInstruction={focusInstruction}
      onSaved={(w) => setHistory(recordEdit(historyRef.current, w.before, w.text))}
      onDirtyChange={onDirty}
      onClose={() => void select(null)}
      onRoute={(opener) => routeFrom(inspectedCard.index, opener)}
    />
  );
  const moving = moveFor != null ? (spine.flatMap((g) => g.cards).find((c) => c.index === moveFor) ?? null) : null;
  const drawerCard = drawer != null ? (spine.flatMap((g) => g.cards).find((c) => c.index === drawer) ?? null) : null;
  const drawerView = drawer != null && views ? views[drawer] : null;
  const defAgent = definition ? teams[definition] : null;

  return (
    <div ref={root} className="text-start">
      {confirmDialog}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Segmented
          role="radiogroup"
          size="sm"
          label={$t("workspace.flows-spine.mode")}
          value={mode}
          onChange={(k) => void switchMode(k as "visual" | "text")}
          items={[
            { key: "visual", label: $t("workspace.flows-spine.modeVisual") },
            { key: "text", label: $t("workspace.flows-spine.modeText") },
          ]}
        />
        <span className="mx-1 h-5 w-px bg-line" aria-hidden />
        <IconButton label={$t("workspace.flows-spine.undo")} onClick={() => void travel(false)} disabled={!history.past.length}>
          <Undo2 />
        </IconButton>
        <IconButton label={$t("workspace.flows-spine.redo")} onClick={() => void travel(true)} disabled={!history.future.length}>
          <Redo2 />
        </IconButton>
        {mode === "visual" && (live || last) && (
          <button type="button" aria-pressed={showRun} onClick={() => setShowRun((s) => !s)} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            {showRun ? $t("workspace.flows-spine.hideRun") : live ? $t("workspace.flows-spine.showLiveRun") : $t("workspace.flows-spine.showLastRun")}
          </button>
        )}
        {mode === "visual" && showRun && shownRun && (
          <span className="text-[13px] leading-[18px] text-fg-muted">
            {$t("workspace.flows-spine.runFrom")} <LocalTime iso={shownRun.startedAt} />
          </span>
        )}
        <span role="status" aria-live="polite" className={cn("ms-auto text-sm", toast?.tone === "bad" ? "font-medium text-danger" : toast?.tone === "good" ? "text-success" : "text-fg-muted")}>
          {toast?.text}
          {toast?.undo && (
            <>
              {" "}
              <button
                type="button"
                className="font-medium text-fg underline"
                onClick={() => {
                  setToast(null);
                  void travel(false);
                }}
              >
                {$t("workspace.flows-spine.undo")}
              </button>
            </>
          )}
        </span>
        {extras}
      </div>

      {mode === "text" ? (
        <FlowText
          workspace={workspace}
          tenant={tenant}
          file={file}
          base={textBase.text}
          baseSha={textBase.sha}
          draft={textDraft}
          onDraft={setTextDraft}
          diagnostics={diagnostics}
          goToLine={goTo}
          onCursorLine={setCursorLine}
          onSaved={({ before, after, sha, sent }) => {
            // What the server stored is the base now, text and hash: it may
            // differ from what was sent (one final newline). Text typed while
            // the save was on its way stays, unsaved, over that base.
            setReplaced((r) => [...r, before].filter((t) => t !== after));
            setTextBase({ text: after, sha });
            setTextDraft((now) => (now === sent ? after : now));
            setHistory(recordEdit(historyRef.current, before, after));
            say($t("workspace.flows-spine.saved"), "good");
            router.refresh();
          }}
        />
      ) : (
      <div className={cn("flex gap-8", wide ? "items-start" : "")}>
        <div className="mx-auto w-full max-w-[720px] min-w-0 flex-1">
          {/* What starts it: changed in the page's Trigger section. */}
          <a href="#part-trigger" className="flex items-baseline gap-2 rounded-lg border border-line bg-sunken px-4 py-3 text-start hover:border-line-strong">
            <span className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-spine.starts")}</span>
            <span className="truncate text-base leading-[22px] font-medium text-fg">{triggerLine({ trigger, schedule })}</span>
          </a>
          {spine.length === 0 ? (
            <div className="mt-8 rounded-lg border border-dashed border-line-strong p-8 text-center">
              <h3 className="text-base leading-[22px] font-semibold text-fg">{$t("workspace.flows-spine.emptyTitle")}</h3>
              <p className="mt-1 text-sm leading-[21px] text-fg-muted">{$t("workspace.flows-spine.emptyBody")}</p>
              <Popover open={picker?.from === "gap" && picker.target.kind === "gap"} onOpenChange={(o) => setPicker(o ? { target: { kind: "gap", rail: 0 }, from: "gap" } : null)}>
                <PopoverTrigger asChild>
                  <button type="button" data-empty-flow-trigger className={buttonVariants({ variant: "primary", className: "mt-4" })}>
                    <Plus aria-hidden />
                    {$t("workspace.flows-patterns.addFirst")}
                  </button>
                </PopoverTrigger>
                <PopoverContent data-spine-picker side="bottom" collisionPadding={PICKER_ROOM} align="center" className="w-[min(24rem,calc(100vw-2rem))] p-0">
                  <PickerPanel
                    placeholder={$t("workspace.flows-spine.findAgentOrPattern")}
                    label={$t("workspace.flows-patterns.addFirst")}
                    sections={pickerSections({ target: { kind: "gap", rail: 0 }, from: "gap" })}
                    footer={
                      <button type="button" onClick={() => setPicker(null)} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                        {$t("workspace.flows-spine.cancel")}
                      </button>
                    }
                  />
                </PopoverContent>
              </Popover>
            </div>
          ) : (
            <div className="mt-0">
              {gap(0)}
              {body}
            </div>
          )}
        </div>
        {wide && inspector && (
          <aside className="sticky top-20 max-h-[calc(100dvh-6rem)] w-[400px] shrink-0 overflow-y-auto rounded-lg border border-line bg-surface p-4" aria-label={$t("workspace.flows-spine.inspector")}>
            {inspector}
          </aside>
        )}
      </div>
      )}

      {!wide && mode === "visual" && (
        <Sheet open={!!inspector} onOpenChange={(o) => !o && !pattern && void select(null)}>
          <SheetContent side="end" hideClose className="w-[min(30rem,100vw)] overflow-y-auto p-4">
            <SheetTitle className="sr-only">{inspectedCard?.label}</SheetTitle>
            {inspector}
          </SheetContent>
        </Sheet>
      )}

      {pattern && (
        <PatternSheet id={pattern.id} title={patternWords()[pattern.id].title} initialRail={pattern.rail}
          raw={raw} steps={steps} spine={spine} agents={[...new Set([...agentNames, ...pendingAgents])]} flows={otherFlows}
          workspace={workspace} tenant={tenant} flowModel={flowModel} toolChoices={toolChoices}
          onAgentCreated={(name) => { setAddedAgents((current) => [...current, name]); router.refresh(); }}
          onClose={() => setPattern(null)} restoreFocus={() => patternOpener.current?.focus()} save={savePattern} />
      )}

      {newAgent && (
        <NewAgentSheet
          open
          onOpenChange={(o) => !o && setNewAgent(null)}
          workspace={workspace}
          tenant={tenant}
          place={placeWords(spine, newAgent)}
          agents={agentNames}
          inherited={flowModel}
          toolChoices={toolChoices}
          insert={(name, instruction) => insertAgent(newAgent, name, instruction)}
        />
      )}

      {defAgent && (
        <AgentDefinitionSheet
          key={defAgent.name}
          open
          onOpenChange={(o) => !o && setDefinition(null)}
          workspace={workspace}
          tenant={tenant}
          agent={defAgent}
          agents={agentNames}
          toolChoices={toolChoices}
          usedBy={(usedBy[defAgent.name] ?? []).filter((f) => f !== flow)}
          onSaved={() => {
            say($t("workspace.flows-spine.agentSaved", { agent: defAgent.name }), "good");
            router.refresh();
          }}
        />
      )}

      <Dialog open={!!moving} onOpenChange={(o) => !o && setMoveFor(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{moving ? $t("workspace.flows-spine.moveTitle", { label: moving.label }) : ""}</DialogTitle>
          <DialogDescription>{$t("workspace.flows-spine.moveBody")}</DialogDescription>
          <ul className="mt-3 max-h-[60dvh] space-y-1 overflow-y-auto">
            {moving &&
              moveOptions(steps, spine, moving.index).map((o, k) => (
                <li key={k}>
                  <button
                    type="button"
                    disabled={!!o.blocked}
                    onClick={() => {
                      setMoveFor(null);
                      void doMove(moving.index, o);
                    }}
                    className="w-full rounded-md px-3 py-2 text-start hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-50"
                  >
                    <span className="block text-sm font-medium text-fg">{o.label}</span>
                    <span className="block text-[13px] leading-[18px] text-fg-muted">{o.blocked ?? o.preview}</span>
                  </button>
                </li>
              ))}
          </ul>
        </DialogContent>
      </Dialog>

      {drawerCard && drawerView && shownRun && (
        <RunDrawer
          open
          onOpenChange={(o) => !o && setDrawer(null)}
          workspace={workspace}
          tenant={tenant}
          runId={shownRun.id}
          title={$t("workspace.flows-spine.drawerTitle", { label: drawerCard.label, status: statusWord(drawerView) })}
          view={drawerView}
        />
      )}
    </div>
  );
}

function patternWords() {
  return {
    route: {
      title: $t("workspace.flows-patterns.route"), help: $t("workspace.flows-patterns.routeHelp"),
      aliases: $t("workspace.flows-patterns.routeAliases"), icon: GitBranch,
    },
    parallel: {
      title: $t("workspace.flows-patterns.parallel"), help: $t("workspace.flows-patterns.parallelHelp"),
      aliases: $t("workspace.flows-patterns.parallelAliases"), icon: Users,
    },
    each: {
      title: $t("workspace.flows-patterns.each"), help: $t("workspace.flows-patterns.eachHelp"),
      aliases: $t("workspace.flows-patterns.eachAliases"), icon: ListTree,
    },
    review: {
      title: $t("workspace.flows-patterns.review"), help: $t("workspace.flows-patterns.reviewHelp"),
      aliases: $t("workspace.flows-patterns.reviewAliases"), icon: Repeat,
    },
    compare: {
      title: $t("workspace.flows-patterns.compare"), help: $t("workspace.flows-patterns.compareHelp"),
      aliases: $t("workspace.flows-patterns.compareAliases"), icon: Scale,
    },
    fallback: {
      title: $t("workspace.flows-patterns.fallback"), help: $t("workspace.flows-patterns.fallbackHelp"),
      aliases: $t("workspace.flows-patterns.fallbackAliases"), icon: ShieldAlert,
    },
    approval: {
      title: $t("workspace.flows-patterns.approval"), help: $t("workspace.flows-patterns.approvalHelp"),
      aliases: $t("workspace.flows-patterns.approvalAliases"), icon: Hand,
    },
    ask: {
      title: $t("workspace.flows-patterns.ask"), help: $t("workspace.flows-patterns.askHelp"),
      aliases: $t("workspace.flows-patterns.askAliases"), icon: MessageCircleQuestion,
    },
    wait: {
      title: $t("workspace.flows-patterns.wait"), help: $t("workspace.flows-patterns.waitHelp"),
      aliases: $t("workspace.flows-patterns.waitAliases"), icon: Clock,
    },
    subflow: {
      title: $t("workspace.flows-patterns.subflow"), help: $t("workspace.flows-patterns.subflowHelp"),
      aliases: $t("workspace.flows-patterns.subflowAliases"), icon: Workflow,
    },
    command: {
      title: $t("workspace.flows-patterns.command"), help: $t("workspace.flows-patterns.commandHelp"),
      aliases: $t("workspace.flows-patterns.commandAliases"), icon: Terminal,
    },
    workers: {
      title: $t("workspace.flows-patterns.workers"), help: $t("workspace.flows-patterns.workersHelp"),
      aliases: $t("workspace.flows-patterns.workersAliases"), icon: ArrowDownToLine,
    },
  };
}
