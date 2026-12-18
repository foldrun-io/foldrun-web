"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowRight, CornerDownRight, Plus, Repeat, X } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@foldrun/ui/react/dialog";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { Input } from "@foldrun/ui/react/input";
import { Field } from "@foldrun/ui/react/page";
import { SmartTextarea, useVocabulary } from "@/components/smart-textarea";
import { flowStepPathSource } from "@/lib/completions";
import { CompletingInput } from "@foldrun/ui/react/completing-input";
import { Select } from "@foldrun/ui/react/select";
import { $t } from "@/i18n";
import type { PatternEdit } from "@/lib/flow-patterns";
import type { FlowStep } from "@/lib/store";
import { approvalEventConflict, emptySlot, invalidDurationMode, MAX_PATTERN_PREVIEW_BYTES, MAX_PATTERN_ROWS, newPatternDraft, patternEditIssue, patternInserts, patternPayload, routeSource, type PatternDraft, type PatternId } from "@/components/flow-pattern-model";
import { gapBlocked, patternSheetWords, placeWords, type SpineGroup } from "@/components/flow-spine-model";
import { NewAgentSheet } from "./new-agent-sheet";
import { previewPattern, type PatternPreviewResult } from "./pattern-preview";

type SaveResult = "saved" | "stale" | "failed" | "cancelled";
type Choice = { value: string; label: string };
type Slot = PatternDraft["primary"];

interface Props {
  id: PatternId;
  title: string;
  initialRail: number;
  raw: string;
  steps: FlowStep[];
  spine: SpineGroup[];
  agents: string[];
  flows: string[];
  workspace: string;
  tenant: string;
  flowModel: string | null;
  toolChoices: readonly string[];
  onAgentCreated: (name: string) => void;
  onClose: () => void;
  restoreFocus: () => void;
  save: (edit: PatternEdit, rail: number, expect: string) => Promise<SaveResult>;
}

function ChoiceField({ label, value, options, set, empty, ltr }: {
  label: string; value: string; options: Choice[]; set: (value: string) => void; empty?: string; ltr?: boolean;
}) {
  return (
    <Field label={label}>
      <Select className="w-full" searchable={ltr} value={value} onChange={(e) => set(e.target.value)}>
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{ltr ? <bdi dir="ltr">{o.label}</bdi> : o.label}</option>)}
      </Select>
    </Field>
  );
}

function TextField({ label, value, set, ltr, numeric }: {
  label: string; value: string; set: (value: string) => void; ltr?: boolean; numeric?: boolean;
}) {
  return <Field label={label}><Input value={value} onChange={(e) => set(e.target.value)} dir={ltr ? "ltr" : undefined} inputMode={numeric ? "numeric" : undefined} /></Field>;
}

const nameOf = (s: FlowStep) => s.subflow ?? s.agent;
const isolates = (text: string) => `\u2066${text}\u2069`;

export function PatternSheet({ id, title, initialRail, raw, steps, spine, agents, flows, workspace, tenant, flowModel, toolChoices, onAgentCreated, onClose, restoreFocus, save }: Props) {
  const vocab = useVocabulary(workspace, tenant);
  const router = useRouter();
  const [rail, setRail] = useState(initialRail);
  const [accepted, setAccepted] = useState(raw);
  const [conflict, setConflict] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [draft, setDraft] = useState(() => newPatternDraft(initialRail, routeSource(spine[initialRail - 1]?.cards.map((c) => steps[c.index]) ?? [])));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const saved = useRef(false);
  const [markdown, setMarkdown] = useState(false);
  const [checked, setChecked] = useState<{ raw: string; key: string; result: PatternPreviewResult | { reason: "previewFailed" } }>();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [creating, setCreating] = useState<{ opener: HTMLElement; select: (agent: string) => void } | null>(null);
  const stale = conflict || accepted !== raw;
  const currentRail = Math.min(rail, spine.length);
  const place = placeWords(spine, { kind: "gap", rail: currentRail });
  const previous = spine[currentRail - 1];
  const next = spine[currentRail];
  const preceding = routeSource(previous?.cards.map((c) => steps[c.index]) ?? []);
  const gated = id === "approval" || id === "ask" || id === "wait";
  const source = id === "fallback" ? previous : gated ? next : undefined;
  const eligible = source?.cards.map((c) => c.index).filter((i) =>
    !steps[i].subflow && !(id === "approval" && steps[i].ask) && !(id === "ask" && steps[i].approve)
  ) ?? [];
  const selected = eligible.find((i) => String(i) === draft.step) ?? (eligible.length === 1 ? eligible[0] : undefined);
  const selectedStep = selected === undefined ? undefined : steps[selected];
  const selectedLabel = id === "approval" && next?.kind === "route" ? next.cards.find((card) => card.index === selected)?.label : undefined;
  const protectedName = selectedStep ? isolates(selectedLabel ?? nameOf(selectedStep)) : undefined;
  const blocked = patternInserts(id, !!next) ? gapBlocked(spine, currentRail) : null;
  const gapUnavailable = !!blocked || (id === "fallback" ? !eligible.length : gated && !!next && !eligible.length);
  const gateConflict = approvalEventConflict(id, draft.wait === "event" ? "event" : draft.duration,
    selectedStep);
  const edit = stale ? null : patternPayload(id, currentRail, draft, { preceding, eligible, hasNext: !!next, blocked: !!blocked, gateConflict });
  const key = edit ? JSON.stringify(edit) : "";
  const validation = checked?.raw === raw && checked.key === key ? checked.result : undefined;
  const previewText = validation && "text" in validation ? validation.text : undefined;
  const previewSkipped = !!validation && "skipped" in validation;
  const previewFailed = validation && "reason" in validation && validation.reason === "previewFailed";
  const canSave = !!edit && !busy && (previewSkipped || (previewText !== undefined && previewText !== raw));
  const previewError = !stale && invalidDurationMode(id, draft) ? patternSheetWords.invalidDuration
    : gateConflict && !stale ? patternSheetWords.approvalEvent
    : edit && validation && "reason" in validation ? patternSheetWords[validation.reason] : null;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const requested = JSON.parse(key) as PatternEdit;
      // Keep large action payloads within Next's request limit. The write
      // endpoint applies and validates the edit against the accepted flow.
      if (new TextEncoder().encode(JSON.stringify([raw, requested])).length > MAX_PATTERN_PREVIEW_BYTES) {
        const issue = patternEditIssue(requested, selectedStep);
        setChecked({ raw, key, result: issue ? { reason: issue } : { skipped: true } });
        return;
      }
      void previewPattern(raw, requested).then(
        (result) => { if (!cancelled) setChecked({ raw, key, result }); },
        () => { if (!cancelled) setChecked({ raw, key, result: { reason: "previewFailed" } }); },
      );
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [raw, key, previewAttempt, selectedStep]);

  const set = <K extends keyof PatternDraft>(field: K, value: PatternDraft[K]) =>
    setDraft((d) => ({ ...d, [field]: value }));
  const names = agents.map((name) => ({ value: name, label: name }));
  const instruction = patternSheetWords.instruction;
  const agent = patternSheetWords.agent;
  const agentField = (label: string, value: Slot, change: (s: Slot) => void, instructions?: string, optional?: string) => (
    <div className="space-y-2">
      <ChoiceField label={label} value={value.target} options={names} set={(target) => change({ ...value, target })} empty={optional ?? patternSheetWords.pick} ltr />
      <Button type="button" variant="link" size="xs" className="px-0" onClick={(event) => setCreating({ opener: event.currentTarget, select: (target) => change({ ...value, target }) })}>
        <Plus aria-hidden className="size-3" />{$t("workspace.flows-spine.newAgent")}
      </Button>
      {instructions && <TextField label={instructions} value={value.instruction} set={(text) => change({ ...value, instruction: text })} />}
    </div>
  );
  const primary = (label = agent, instructions?: string) => agentField(label, draft.primary, (s) => set("primary", s), instructions);
  const textField = (field: keyof Pick<PatternDraft, "path" | "max" | "parallel" | "until" | "loop" | "question" | "duration">, label: string, ltr = false, numeric = false) =>
    <TextField label={label} value={draft[field]} set={(value) => set(field, value)} ltr={ltr} numeric={numeric} />;
  const repeats = <T,>(rows: T[], update: (rows: T[]) => void, blank: () => T, min: number, max: number, draw: (row: T, n: number, change: (row: T) => void) => ReactNode) => (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={i} className="space-y-2 rounded-md border border-line p-3">
          {draw(row, i + 1, (changed) => update(rows.map((item, k) => k === i ? changed : item)))}
          {rows.length > min && <Button variant="ghost" size="xs" onClick={() => update(rows.filter((_, k) => k !== i))}>{patternSheetWords.removeRow({ n: i + 1 })}</Button>}
        </div>
      ))}
      {rows.length < max && <Button variant="secondary" size="sm" onClick={() => update([...rows, blank()])}>
        {id === "parallel" ? $t("workspace.flows-patterns.addAgent") : patternSheetWords.addRow}
      </Button>}
    </div>
  );

  const stepField = (label: string) => eligible.length ? (
    <ChoiceField label={label} value={selected === undefined ? "" : String(selected)} empty={patternSheetWords.pick} ltr
      options={eligible.map((i) => ({ value: String(i), label: source?.cards.find((c) => c.index === i)?.label ?? nameOf(steps[i]) }))}
      set={(value) => set("step", value)} />
  ) : <p className="text-sm text-fg-muted">{$t("workspace.flows-patterns.noEligible")}</p>;

  const openSave = async () => {
    if (!edit || !canSave) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await save(edit, currentRail, accepted);
      saved.current = result === "saved";
      if (result === "stale") {
        setConflict(true);
        startRefresh(() => router.refresh());
      }
      if (result === "failed") setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  let fields: ReactNode;
  switch (id) {
    case "route":
      fields = <>
        {preceding && <ChoiceField label={patternSheetWords.chooseSource} value={draft.previous ? "previous" : "new"} set={(v) => set("previous", v === "previous")} options={[
          { value: "previous", label: patternSheetWords.previous },
          { value: "new", label: patternSheetWords.newDecider },
        ]} />}
        {(!draft.previous || !preceding) && primary(patternSheetWords.routeDecider, patternSheetWords.routeDeciderInstruction)}
        {repeats(draft.cases, (rows) => set("cases", rows), () => ({ ...emptySlot(), value: "" }), 1, MAX_PATTERN_ROWS, (row, n, change) => <>
          <TextField label={patternSheetWords.exitOutcome({ n })} value={row.value} set={(value) => change({ ...row, value })} ltr />
          {agentField(patternSheetWords.exitAgent({ n }), row, (s) => change({ ...row, ...s }))}
        </>)}
        {agentField(patternSheetWords.exitElse, draft.fallback, (s) => set("fallback", s), undefined, patternSheetWords.noFallback)}
      </>;
      break;
    case "parallel":
    case "compare":
      fields = <>
        {repeats(draft.slots, (rows) => set("slots", rows), emptySlot, 2, id === "compare" ? 4 : MAX_PATTERN_ROWS, (row, n, change) =>
          agentField(id === "compare" ? patternSheetWords.candidate({ n }) : patternSheetWords.agentN({ n }), row, change, instruction))}
        {id === "compare" && <>
          {agentField(patternSheetWords.judge, draft.secondary, (s) => set("secondary", s), patternSheetWords.rubric)}
          <ChoiceField label={patternSheetWords.deliverable} value={draft.mode} set={(v) => set("mode", v)} options={[
            { value: "pick", label: patternSheetWords.pickAnswer },
            { value: "combine", label: patternSheetWords.combine },
          ]} />
        </>}
      </>;
      break;
    case "review":
      fields = <>
        {primary(patternSheetWords.writer, instruction)}
        {agentField(patternSheetWords.critic, draft.secondary, (s) => set("secondary", s), patternSheetWords.criterion)}
        {textField("until", patternSheetWords.marker, true)}
        {textField("loop", patternSheetWords.extra, true, true)}
      </>;
      break;
    case "each":
      fields = <>
        {primary(agent, instruction)}
        <ChoiceField label={patternSheetWords.eachOver} value={draft.source} set={(v) => set("source", v)} options={eachSources(currentRail)} />
        {draft.source === "rows" && (
          <Field label={patternSheetWords.eachPath}>
            <CompletingInput source={flowStepPathSource(vocab, "each", "rows of ")} value={draft.path} onChange={e => set("path", e.target.value)} dir="ltr"
              known={vocab.paths?.includes(draft.path.replace(/^(?:project|workspace)\//, ""))} />
          </Field>
        )}
        {textField("max", $t("workspace.flows-agent-rules.max"), true, true)}
        <Disclosure summary={patternSheetWords.more}>
          {textField("parallel", $t("workspace.flows-agent-rules.parallel"), true, true)}
        </Disclosure>
      </>;
      break;
    case "workers":
      fields = <>
        {primary(patternSheetWords.coordinator, patternSheetWords.planning)}
        {repeats(draft.roster, (rows) => set("roster", rows), emptySlot, 1, 5, (row, n, change) =>
          agentField(patternSheetWords.worker({ n }), row, change))}
        {agentField(patternSheetWords.summary, draft.summary, (s) => set("summary", s), draft.summary.target ? instruction : undefined, patternSheetWords.none)}
      </>;
      break;
    case "fallback":
      fields = <>{stepField(patternSheetWords.protected)}{primary()}</>;
      break;
    case "approval":
    case "ask":
    case "wait":
      fields = <>
        {next ? stepField(patternSheetWords.gated) : primary(agent, instruction)}
        {id === "ask" && textField("question", patternSheetWords.question)}
        {id === "wait" && <>
          <ChoiceField label={patternSheetWords.waitFor} value={draft.wait} set={(v) => set("wait", v)} options={[
            { value: "duration", label: patternSheetWords.duration },
            { value: "event", label: patternSheetWords.event },
          ]} />
          {draft.wait === "duration" && textField("duration", patternSheetWords.duration, true)}
        </>}
      </>;
      break;
    case "subflow":
      fields = <ChoiceField label={patternSheetWords.flow} value={draft.flow} set={(v) => set("flow", v)} options={(vocab.flows.length ? flows.filter(f => vocab.flows.includes(f)) : flows).map(f => ({ value: f, label: f }))} empty={patternSheetWords.pick} ltr />;
      break;
    case "command":
      fields = <>{primary(patternSheetWords.sandbox)}
        <Field label={patternSheetWords.shell}>
          <SmartTextarea vocabulary={vocab} tenant={tenant} path="flows/edit.md" flowOption="run" rows={2} value={draft.command} onChange={value => set("command", value)} />
        </Field>
      </>;
      break;
  }

  return <>
    <Sheet open onOpenChange={(open) => { if (!open && !busy && !creating) onClose(); }}>
      <SheetContent side="end" hideClose className="w-[min(34rem,100vw)] overflow-y-auto p-6"
        onCloseAutoFocus={(e) => { e.preventDefault(); if (!saved.current) restoreFocus(); }}>
        <SheetClose asChild>
          <Button variant="ghost" size="xs" disabled={busy} aria-label={$t("workspace.flows-patterns.cancel")} className="absolute end-3 top-3">
            <X aria-hidden className="size-4" />
          </Button>
        </SheetClose>
        <SheetTitle className="pe-8">{title}</SheetTitle>
        <SheetDescription>{place}</SheetDescription>
        {stale && <div className="my-4 space-y-2 rounded-md border border-line p-3">
          <p role="status">{patternSheetWords.stale}</p>
          {refreshing ? <p>{patternSheetWords.refreshing}</p> : <>
            <ChoiceField label={patternSheetWords.gap} value={String(currentRail)}
              set={(v) => {
                const r = Number(v);
                setRail(r);
                setDraft((d) => ({ ...d, step: "", previous: d.previous && routeSource(spine[r - 1]?.cards.map((c) => steps[c.index]) ?? []), source: r === 0 ? "rows" : d.source }));
              }}
              options={Array.from({ length: spine.length + 1 }, (_, r) => ({ value: String(r), label: placeWords(spine, { kind: "gap", rail: r }) }))} />
            <Button variant="secondary" disabled={gapUnavailable} onClick={() => {
              setRail(currentRail);
              setDraft((d) => ({ ...d, step: "", previous: d.previous && preceding, source: currentRail === 0 ? "rows" : d.source }));
              setAccepted(raw);
              setConflict(false);
            }}>{patternSheetWords.confirmGap}</Button>
          </>}
        </div>}
        <div className="mt-4 space-y-4">{fields}</div>
        <PatternPreview id={id} draft={draft} rail={currentRail} previous={previous} next={next} protectedName={protectedName} />
        {previewError && <p role="alert" className="mt-2 text-sm text-danger">{previewError}</p>}
        {previewFailed && <Button variant="secondary" size="sm" onClick={() => {
          setChecked(undefined);
          setPreviewAttempt((attempt) => attempt + 1);
        }}>{patternSheetWords.retryPreview}</Button>}
        {failed && <p role="alert" className="mt-2 text-sm text-danger">{patternSheetWords.saveFailed}</p>}
        {edit && previewText === raw && <p role="status" className="mt-2 text-sm text-fg-muted">{patternSheetWords.noChanges}</p>}
        {blocked && !edit && <p className="mt-2 text-sm text-fg-muted">{blocked}</p>}
        <Disclosure className="my-4" summary={patternSheetWords.markdown} open={markdown} onOpenChange={setMarkdown}>
          {markdown && (!validation && edit ? <p role="status">{patternSheetWords.loading}</p>
            : previewText !== undefined ? <pre dir="ltr" className="overflow-auto rounded-md bg-sunken p-3 text-start text-xs">{previewText}</pre>
            : <p>{previewSkipped ? patternSheetWords.previewSkipped : previewError ?? patternSheetWords.invalid}</p>)}
        </Disclosure>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" disabled={busy} onClick={onClose}>{$t("workspace.flows-patterns.cancel")}</Button>
          <Button disabled={!canSave} onClick={() => void openSave()}>{busy ? patternSheetWords.saving : $t("workspace.flows-patterns.save")}</Button>
        </div>
      </SheetContent>
    </Sheet>
    {creating && <NewAgentSheet open definitionOnly onOpenChange={(open) => {
      if (!open) {
        setCreating(null);
        requestAnimationFrame(() => creating.opener.focus());
      }
    }} workspace={workspace} tenant={tenant}
      place={place} agents={agents} inherited={flowModel} toolChoices={toolChoices}
      insert={async (name) => { creating.select(name); onAgentCreated(name); return true; }} />}
  </>;
}

function eachSources(rail: number): Choice[] {
  return [
    ...(rail ? [
      { value: "lines", label: $t("workspace.flows-agent-rules.eachLines") },
      { value: "items", label: $t("workspace.flows-agent-rules.eachItems") },
    ] : []),
    { value: "rows", label: $t("workspace.flows-agent-rules.eachRows") },
  ];
}

function PatternPreview({ id, draft: d, rail, previous, next, protectedName }: {
  id: PatternId; draft: PatternDraft; rail: number; previous?: SpineGroup; next?: SpineGroup; protectedName?: string;
}) {
  const agent = patternSheetWords.agent;
  const show = (name: string, role = agent) => name ? isolates(name) : role;
  const group = (g?: SpineGroup) => g?.cards.map((c) => isolates(c.label)).join(" · ");
  const a = show(d.primary.target);
  const target = protectedName ?? (next ? patternSheetWords.gated : a);
  const slots = d.slots.map((slot, i) => show(slot.target, id === "compare"
    ? $t("workspace.flows-patterns.candidate", { n: i + 1 })
    : patternSheetWords.agentN({ n: i + 1 })));
  let lines: string[][] = [[a]];
  let words: ReactNode;
  switch (id) {
    case "route": {
      const deciderRole = patternSheetWords.routeDecider;
      const decider = d.previous ? group(previous) ?? deciderRole : show(d.primary.target, deciderRole);
      const branches = d.cases.map((c, i) => patternSheetWords.casePreview({
        value: show(c.value, patternSheetWords.exitOutcome({ n: i + 1 })), target: show(c.target),
      }));
      lines = [[decider], [...branches, ...(d.fallback.target ? [show(d.fallback.target)] : [])]];
      words = <>{$t("workspace.flows-patterns.routeHelp")} {d.fallback.target
        ? patternSheetWords.routeDefault({ target: show(d.fallback.target) }) : patternSheetWords.routeSkip}</>;
      break;
    }
    case "parallel":
      lines = [slots, ...(next ? [[group(next)!]] : [])];
      words = <>{patternSheetWords.parallelPreview({ n: rail + 1, target: slots.join(" · ") })} {next && patternSheetWords.next({ target: group(next)! })}</>;
      break;
    case "each": {
      const source = d.source === "rows" && d.path ? isolates(d.path) : eachSources(rail).find((option) => option.value === d.source)?.label ?? patternSheetWords.eachOver;
      lines = [[source], [a]];
      words = <>{patternSheetWords.eachPreview({ target: a, source })} {patternSheetWords.cap({ n: Math.min(Number(d.max) || 10, 20) })}</>;
      break;
    }
    case "review": {
      const writer = show(d.primary.target, $t("workspace.flows-patterns.writer"));
      const reviewer = show(d.secondary.target, $t("workspace.flows-patterns.critic"));
      lines = [[writer], [reviewer, show(d.until, patternSheetWords.marker)]];
      words = <>{patternSheetWords.transfer({ from: writer, to: reviewer })} {patternSheetWords.passes({ n: (Number(d.loop) || 0) + 1 })}. {patternSheetWords.reviewPreview}</>;
      break;
    }
    case "compare": {
      const judge = show(d.secondary.target, $t("workspace.flows-patterns.judge"));
      lines = [slots, [judge]];
      words = <>{patternSheetWords.transfer({ from: slots.join(" · "), to: judge })} {d.mode === "combine" ? patternSheetWords.combine : patternSheetWords.pickAnswer}</>;
      break;
    }
    case "workers":
      lines = [[show(d.primary.target, $t("workspace.flows-patterns.coordinator"))],
        d.roster.map((row, i) => show(row.target, $t("workspace.flows-patterns.worker", { n: i + 1 }))), ...(d.summary.target ? [[show(d.summary.target)]] : [])];
      words = <>{$t("workspace.flows-patterns.workersHelp")} {d.summary.target && patternSheetWords.transfer({ from: patternSheetWords.chosenWorkers, to: show(d.summary.target) })}</>;
      break;
    case "fallback": {
      const protectedStep = protectedName ?? patternSheetWords.protected;
      lines = [[protectedStep], [a]];
      words = patternSheetWords.fallbackPreview({ from: protectedStep, to: a });
      break;
    }
    case "approval":
      if (next?.kind === "route") {
        lines = [[$t("workspace.flows-patterns.approval")], [target]];
        words = patternSheetWords.branchApproval({ target });
        break;
      }
      lines = [[$t("workspace.flows-patterns.approval")], [group(next) ?? a]];
      words = <>{$t("workspace.flows-patterns.approvalHelp")} {patternSheetWords.groupWait({ target: group(next) ?? a })}</>;
      break;
    case "ask":
      lines = [[d.question || patternSheetWords.question], [target]];
      words = patternSheetWords.askPreview({ target });
      break;
    case "wait":
      lines = [[d.wait === "event" ? patternSheetWords.event : show(d.duration, patternSheetWords.duration)], [group(next) ?? a]];
      words = <>{d.wait === "event" ? patternSheetWords.eventPreview : patternSheetWords.waitPreview} {patternSheetWords.groupWait({ target: group(next) ?? a })}</>;
      break;
    case "subflow": {
      const flow = show(d.flow, $t("workspace.flows-patterns.subflow"));
      lines = [[flow]];
      words = patternSheetWords.changed({ target: flow });
      break;
    }
    case "command":
      lines = [[a], [show(d.command, patternSheetWords.shell)]];
      words = <>{patternSheetWords.commandPreview({ target: a })} {$t("workspace.flows-patterns.commandHelp")}</>;
      break;
  }
  return <section className="mt-4 space-y-2 rounded-md border border-line bg-sunken p-3">
    <h3 className="text-sm font-medium">{patternSheetWords.diagram}</h3>
    <div aria-hidden className="flex flex-col items-center gap-1">
      {lines.map((row, i) => <div key={i} className="flex max-w-full flex-col items-center gap-1">
        {i > 0 && (id === "fallback" ? <CornerDownRight className="size-4 rtl:scale-x-[-1]" /> : <ArrowDown className="size-4" />)}
        <div className="flex flex-wrap justify-center gap-1">
          {row.map((label, j) => <span key={j} className={`max-w-full break-words rounded border bg-surface px-2 py-1 text-xs ${id === "fallback" && i > 0 ? "border-dashed border-line-strong" : "border-line"}`}>{label}</span>)}
          {id === "review" && i > 0 && <Repeat className="size-4 self-center" />}
          {id === "route" && i === 0 && <ArrowRight className="size-4 self-center rtl:scale-x-[-1]" />}
        </div>
      </div>)}
    </div>
    <p className="text-sm text-fg-muted">{words}</p>
  </section>;
}
