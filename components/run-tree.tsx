"use client";

// The run as one tree (FOL-72 step 5): run → step → model call → tool call,
// a waterfall bar on each line, opened on the first thing that went wrong.
// The same tree GET …/runs/<id>/trace answers and `foldrun report --tree`
// prints (core trace-tree.ts), built here from the run the page already polls.

import { $t, figure } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildTraceTree, failurePath, type TraceSpan } from "@/lib/trace-tree";
import type { RunRecord } from "@/lib/store";
import { CallContent, type CallRun } from "@/components/trace-view";
import { callContentNeeds } from "@/components/trace-model";
import { useCan } from "@/components/role";
import { fmtDur } from "@/components/run-timeline";
import { grouped } from "@/components/money";
import { ChevronRight } from "lucide-react";
import { toolLabel, HUE_TEXT } from "@/components/tool-title";
import { splitTool } from "@/components/trace-model";
import { Tooltip } from "@foldrun/ui/react/tooltip";

const TONE: Record<TraceSpan["status"], string> = {
  ok: "bg-emerald-500/70",
  error: "bg-red-500",
  running: "bg-sky-500 animate-pulse",
  waiting: "bg-violet-500",
  skipped: "bg-muted-strong",
  pending: "bg-muted",
};

const ICON: Record<TraceSpan["kind"], string> = { run: "▣", step: "◆", model: "✦", tool: "→", error: "✗" };

const k = (n: number) => (n >= 1000 ? figure(`${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`) : grouped(n));

function Row({
  span,
  depth,
  open,
  toggle,
  range,
  culprit,
  callRun,
  tenant,
}: {
  span: TraceSpan;
  depth: number;
  open: Set<string>;
  toggle: (id: string) => void;
  range: { start: number; width: number };
  /** The deepest span on the way to the failure: highlighted, scrolled to. */
  culprit: string | null;
  callRun: CallRun;
  tenant: string;
}) {
  const [io, setIo] = useState(false);
  // Drawn but disabled for a viewer, with the reason on hover (components/role.tsx).
  const mayReadCalls = useCan("project:write");
  const ref = useRef<HTMLDivElement>(null);
  const isOpen = open.has(span.id);
  const failing = span.id === culprit;
  useEffect(() => {
    // The failure the view opens on is scrolled to, once — inside the
    // tree's own box, never the page: the run page's header and its
    // callout are what a reader opens the page on.
    const row = ref.current;
    const box = row?.closest<HTMLElement>("[data-trace-box]");
    if (!failing || !row || !box) return;
    const top = row.offsetTop; // the box is the offset parent (relative)
    if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, top - box.clientHeight / 2);
  }, [failing]);
  const tool = span.kind === "tool" ? splitTool(span.label) : null;
  // The title from the recorded display when there is one, else from the name and what it was called with.
  const label = tool ? toolLabel(tool.raw, tool.args, span.display) : null;
  const dur = span.start !== null && span.end !== null ? Math.max(0, span.end - span.start) : null;
  const left = span.start !== null ? ((span.start - range.start) / range.width) * 100 : 0;
  const width = dur !== null ? Math.max(0.6, (dur / range.width) * 100) : 0;
  const facts = [
    span.kind === "model" && span.tokens ? $t("components.run-tree.inOut", { v0: String(k(span.tokens.input)), v1: String(span.tokens.input && span.tokens.cacheRead ? $t("components.run-tree.cached", { v0: Math.round((100 * span.tokens.cacheRead) / span.tokens.input) }) : ""), v2: String(k(span.tokens.output)) }) : null,
    span.kind === "step" && span.tokens ? $t("components.run-tree.inOut2", { v0: String(k(span.tokens.input)), v1: String(k(span.tokens.output)) }) : null,
    span.stop ?? null,
    span.subagent ? `↳ ${span.subagent}` : null,
  ].filter(Boolean);
  return (
    <>
      <div
        ref={ref}
        className={`group grid grid-cols-[minmax(0,1fr)_minmax(4rem,30%)] items-center gap-3 rounded px-1.5 py-1 text-[13px] ${failing ? "bg-danger-soft" : "hover:bg-sunken"}`}
      >
        <div className="flex min-w-0 items-center gap-1.5" style={{ paddingInlineStart: `${depth * 14}px` }}>
          {span.children.length > 0 ? (
            <button type="button" aria-expanded={isOpen} aria-label={isOpen ? $t("components.run-tree.fold") : $t("components.run-tree.unfold")} onClick={() => toggle(span.id)} className="flex size-4 shrink-0 items-center justify-center text-fg-muted hover:text-fg">
              <ChevronRight className={`size-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden />
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <span className={`w-3 shrink-0 text-center ${span.status === "error" ? "text-danger" : "text-fg-subtle"}`}>{ICON[span.kind]}</span>
          <Tooltip label={label ? label.hover : (span.text ?? span.label)}>
            <span className={`truncate ${span.kind === "step" || span.kind === "run" ? "font-medium text-fg" : span.status === "error" ? "text-danger" : label ? HUE_TEXT[label.hue] : "text-fg-secondary"}`}>
              {span.kind === "error" ? span.text : label ? label.title : span.label}
            </span>
          </Tooltip>
          {facts.length > 0 && <span className="shrink-0 truncate text-xs text-fg-subtle">{facts.join(" · ")}</span>}
          {span.kind === "tool" && span.captured && (
            <Tooltip label={mayReadCalls ? "" : callContentNeeds()}><span className="inline-flex"><button type="button" aria-expanded={io} disabled={!mayReadCalls} onClick={() => setIo((v) => !v)} className="shrink-0 text-xs font-medium text-fg-muted hover:text-fg hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-60">
              {io ? $t("values.misc.hide") : $t("values.misc.inputOutput")}
            </button></span></Tooltip>
          )}
          {dur !== null && span.kind !== "error" && <span className="ms-auto shrink-0 tabular-nums text-xs text-fg-subtle">{fmtDur(dur)}</span>}
        </div>
        <div className="relative h-2.5 rounded-sm bg-sunken">
          {span.start !== null && <div className={`absolute inset-y-0 rounded-sm ${TONE[span.status]}`} style={{ left: `${Math.min(99.4, left)}%`, width: `${Math.min(100 - Math.min(99.4, left), width)}%` }} />}
        </div>
      </div>
      {io && mayReadCalls && span.call && (
        <div style={{ paddingInlineStart: `${depth * 14 + 40}px` }} className="pe-2 pb-1">
          <CallContent run={callRun} call={span.call} tenant={tenant} tool={tool?.raw} />
        </div>
      )}
      {isOpen && span.children.map((c) => <Row key={c.id} span={c} depth={depth + 1} open={open} toggle={toggle} range={range} culprit={culprit} callRun={callRun} tenant={tenant} />)}
    </>
  );
}

export function RunTree({ run, workspace, tenant, now }: { run: RunRecord; workspace: string; tenant: string; now: number }) {
  const tree = useMemo(() => buildTraceTree(run, now), [run, now]);
  const path = useMemo(() => failurePath(tree), [tree]);
  // Open: the run, every step, and the way to the failure.
  const initial = useMemo(() => new Set(["run", ...tree.children.map((s) => s.id), ...path]), [tree, path]);
  const [touched, setTouched] = useState<Map<string, boolean>>(new Map());
  const open = useMemo(() => {
    const s = new Set(initial);
    for (const [id, v] of touched) {
      if (v) s.add(id);
      else s.delete(id);
    }
    return s;
  }, [initial, touched]);
  const toggle = (id: string) => setTouched((m) => new Map(m).set(id, !open.has(id)));
  const allIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (s: TraceSpan) => {
      if (s.children.length) ids.push(s.id);
      s.children.forEach(walk);
    };
    walk(tree);
    return ids;
  }, [tree]);
  const start = tree.start ?? now;
  const range = { start, width: Math.max(1, (tree.end ?? now) - start) };
  const calls = tree.children.reduce((n, s) => n + s.children.filter((c) => c.kind === "model").length, 0);
  return (
    <section className="overflow-hidden rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-sunken px-4 py-2 text-[13px]">
        <span className="text-fg-muted">
          {$t("components.run-tree.stepModelCall", { length: tree.children.length, calls: calls })}
          {path.length > 0 ? $t("components.run-tree.openedOnWhatWentWrong") : ""}
        </span>
        <span className="ms-auto flex items-center gap-3">
          <button type="button" onClick={() => setTouched(new Map(allIds.map((id) => [id, true])))} className="text-fg-muted hover:text-fg hover:underline">
            {$t("components.run-tree.expandAll")}
          </button>
          <button type="button" onClick={() => setTouched(new Map(allIds.filter((id) => id !== "run").map((id) => [id, false])))} className="text-fg-muted hover:text-fg hover:underline">
            {$t("components.run-tree.collapse")}
          </button>
        </span>
      </header>
      <div data-trace-box className="relative max-h-[32rem] overflow-auto p-2">
        <Row span={tree} depth={0} open={open} toggle={toggle} range={range} culprit={path.length ? path[path.length - 1]! : null} callRun={{ workspace, runId: run.id }} tenant={tenant} />
      </div>
    </section>
  );
}
