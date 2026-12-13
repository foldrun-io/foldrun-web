"use client";

// The agent's rules in this flow: every option one agent line carries, in
// the plan's five groups (Quality, Failure handling, Pattern, People,
// Limits) under "for this call" (model, effort, command, output, inputs,
// reuse). One draft, one Save: the changes go as ONE write of core's
// flow-pattern edits (`{ edits, expect }`), so the file diff is exactly what
// changed, the CLI writes the same lines, and one undo takes it back.
// The canvas shows it beside the drawing; the list view under a line.

import { $t, localized } from "@/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Link } from "@foldrun/ui/react/link";
import { Field } from "@foldrun/ui/react/page";
import type { FlowStep } from "@/lib/store";

import { buttonVariants } from "@foldrun/ui/react/button";
import { Input, Textarea, labelClass } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { Switch } from "@foldrun/ui/react/choice";
import { Combobox } from "@foldrun/ui/react/combobox";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { limitProblems, limitKeyProblem, limitCountProblem, type LimitRow } from "@/components/step-limits-model";
import {
  VERIFY_KINDS,
  draftOf,
  editsBetween,
  groupSummary,
  applyLinePattern,
  type RuleGroup,
  type RulesDraft,
  type LinePattern,
} from "@/components/agent-rules-model";
import { WEB_ACTIONS } from "@/lib/providers.ts";
import { flowWrite } from "@/components/flow-write";

const MODELS = ["haiku", "sonnet", "opus", "fable"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const GROUP_TITLE = localized(() => ({
  call: $t("workspace.flows-agent-rules.groupCall"),
  quality: $t("workspace.flows-agent-rules.groupQuality"),
  failure: $t("workspace.flows-agent-rules.groupFailure"),
  pattern: $t("workspace.flows-agent-rules.groupPattern"),
  people: $t("workspace.flows-agent-rules.groupPeople"),
  limits: $t("workspace.flows-agent-rules.groupLimits"),
}));
const GROUP_HINT = localized(() => ({
  call: $t("workspace.flows-agent-rules.groupCallHint"),
  quality: $t("workspace.flows-agent-rules.groupQualityHint"),
  failure: $t("workspace.flows-agent-rules.groupFailureHint"),
  pattern: $t("workspace.flows-agent-rules.groupPatternHint"),
  people: $t("workspace.flows-agent-rules.groupPeopleHint"),
  limits: $t("workspace.flows-agent-rules.groupLimitsHint"),
}));
const FLAG = localized(() => ({
  optional: $t("workspace.flows-agent-rules.flagOptional"),
  approve: $t("workspace.flows-agent-rules.flagApprove"),
  reuse: $t("workspace.flows-agent-rules.flagReuse"),
  else: $t("workspace.flows-agent-rules.flagElse"),
}));
const VERIFY_LABEL = localized(() => ({
  command: $t("workspace.flows-agent-rules.verifyCommand"),
  judge: $t("workspace.flows-agent-rules.verifyJudge"),
  contains: $t("workspace.flows-agent-rules.verifyContains"),
  "not-contains": $t("workspace.flows-agent-rules.verifyNotContains"),
  matches: $t("workspace.flows-agent-rules.verifyMatches"),
  file: $t("workspace.flows-agent-rules.verifyFile"),
}));
const VERIFY_HELP = localized(() => ({
  command: $t("workspace.flows-agent-rules.verifyHelpCommand"),
  judge: $t("workspace.flows-agent-rules.verifyHelpJudge"),
  contains: $t("workspace.flows-agent-rules.verifyHelpContains"),
  "not-contains": $t("workspace.flows-agent-rules.verifyHelpNotContains"),
  matches: $t("workspace.flows-agent-rules.verifyHelpMatches"),
  file: $t("workspace.flows-agent-rules.verifyHelpFile"),
}));
const VERIFY_PLACEHOLDER: Record<string, string> = {
  command: "test -s workspace/storage/report.md",
  judge: "",
  contains: "Sources",
  "not-contains": "TODO",
  matches: "^## Summary",
  file: "workspace/storage/report.md",
};

/** A switch with its sentence beside it. */
function Toggle({ checked, onChange, label, help }: { checked: boolean; onChange: (v: boolean) => void; label: string; help?: string }) {
  return (
    <label className="col-span-2 flex items-start gap-2">
      <Switch checked={checked} onCheckedChange={(v: boolean) => onChange(v)} className="mt-0.5" />
      <span>
        <span className="block text-xs font-medium text-fg">{label}</span>
        {help && <span className="block text-[11px] leading-4 text-fg-subtle">{help}</span>}
      </span>
    </label>
  );
}

export interface AgentRulesProps {
  workspace: string;
  flow: string;
  tenant?: string;
  /** The line's index in the parsed flow. */
  index: number;
  step: FlowStep;
  /** "3 · writer" — the place a person reads. */
  label: string;
  /** The agents of this project: rescuers and delegates are picked from them. */
  agents: string[];
  /** The line's agent's tools: what a call limit may name besides web and calls. */
  agentTools?: string[];
  /** The flow text `index` was read from, sent as `expect` (409 when stale).
   *  A function is read at save time. */
  expect?: string | (() => string | undefined);
  /** A pattern dropped on the card: its starting value, put in the draft. */
  preset?: { pattern: LinePattern | "team"; nonce: number } | null;
  /** The preset is in the draft: the caller lets go of it, so it is not applied twice. */
  onPresetApplied?: () => void;
  /** The file either side of the write — the canvas keeps it for undo. */
  onSaved?: (w: { before: string; text: string }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onClose?: () => void;
  /** Remove this line from the flow — the canvas's own confirm. */
  onRemove?: () => void;
  /** Laid out narrow, beside the canvas. */
  compact?: boolean;
  /** The agent's team — sub-agents, consults, whether it may ask you —
   *  from its own file, saved at once (not by this panel's Save). None for
   *  a subflow, a command or an agent that is not found. */
  team?: {
    subagents: string[];
    consults: string[];
    mayAsk: boolean;
    onAdd: (kind: "sub" | "consult") => void;
    onRemove: (kind: "sub" | "consult", name: string) => void;
    onToggleAsk: () => void;
  } | null;
}

export function AgentRules({
  workspace,
  flow,
  tenant,
  index,
  step,
  label,
  agents,
  agentTools,
  expect,
  preset,
  onPresetApplied,
  onSaved,
  onDirtyChange,
  onClose,
  onRemove,
  compact,
  team,
}: AgentRulesProps) {
  const router = useRouter();
  const saved = useMemo(() => draftOf(step), [step]);
  const [draft, setDraft] = useState<RulesDraft>(saved);
  const [base, setBase] = useState<RulesDraft>(saved);
  // The file text the base was read from: sent as Save's expect, so a change
  // made by anyone since the draft was opened is refused (409), not written over.
  const readExpect = () => (typeof expect === "function" ? expect() : expect);
  const [baseExpect, setBaseExpect] = useState<string | undefined>(readExpect);
  // One group open at a time, none at first: each shows its summary shut
  // (owner, 13 Dec 2026: "only open the one the user clicks").
  const [open, setOpen] = useState<RuleGroup | "team" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const focusRef = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // The file changed (our own save, refreshed; or someone else's): a clean
  // draft follows it; a dirty one is kept, and Save is refused as stale.
  const dirty = editsBetween(index, base, draft).length > 0;
  useEffect(() => {
    if (dirty) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the draft follows the file while it holds no edits
    setDraft(saved);
    setBase(saved);
    setBaseExpect(readExpect());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  // A pattern dropped on the card: its value in the draft, its group open, its field focused.
  useEffect(() => {
    if (!preset) return;
    if (preset.pattern === "team") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a dropped Workers / Consult opens the team
      setOpen("team");
      onPresetApplied?.();
      return;
    }
    const r = applyLinePattern(draft, preset.pattern, agents, step.agent);
    setDraft(r.draft);
    setOpen(r.group);
    focusRef.current = r.focus;
    onPresetApplied?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.nonce]);
  useEffect(() => {
    const f = focusRef.current;
    if (!f) return;
    focusRef.current = null;
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(`[data-rule="${f}"] input, [data-rule="${f}"] textarea, [data-rule="${f}"] button`);
      el?.scrollIntoView({ block: "nearest" });
      el?.focus();
    });
  });

  const set = <K extends keyof RulesDraft>(k: K, v: RulesDraft[K]) => {
    setJustSaved(false);
    setDraft((d) => ({ ...d, [k]: v }));
  };
  const granted = agentTools ?? null;
  const limitIssues = limitProblems(draft.limits, granted);
  const limitKeys = ["calls", "web", ...WEB_ACTIONS.map((a) => `web.${a}`), ...(agentTools ?? []).filter((t) => t !== "web")];
  const others = agents.filter((a) => a !== step.agent);

  async function save() {
    if (limitIssues.length) {
      setOpen("limits");
      return setError(`limits: ${limitIssues[0]}`);
    }
    const edits = editsBetween(index, base, draft);
    if (!edits.length) return;
    setBusy(true);
    setError(null);
    const res = await flowWrite({
      url: `/v1/workspaces/${workspace}/flows/${flow}`,
      method: "PATCH",
      tenant,
      expect: baseExpect,
      body: { edits },
    });
    setBusy(false);
    if (res.ok) {
      if (res.before !== undefined && res.text !== undefined) onSaved?.({ before: res.before, text: res.text });
      setBase(draft);
      if (res.text !== undefined) setBaseExpect(res.text);
      setJustSaved(true);
      router.refresh();
    } else {
      setError(res.error || $t("workspace.flows-agent-rules.couldNotSave"));
    }
  }

  const summary = (g: RuleGroup) => {
    const s = groupSummary(draft, g);
    const parts = [...s.flags.map((f) => FLAG[f]), ...s.lines];
    return parts.length ? parts.join(" · ") : $t("workspace.flows-agent-rules.nothingSet");
  };
  const toggleGroup = (g: RuleGroup | "team", v: boolean) => setOpen((o) => (v ? g : o === g ? null : o));
  const grid = compact ? "grid grid-cols-2 gap-x-2 gap-y-3" : "grid grid-cols-2 gap-x-3 gap-y-3 lg:grid-cols-4";

  const group = (g: RuleGroup, body: ReactNode) => (
    <Disclosure
      key={g}
      open={open === g}
      onOpenChange={(v) => toggleGroup(g, v)}
      className="border-t border-line py-2"
      summaryClassName="py-1"
      contentClassName="pt-2"
      summary={
        <span className="flex min-w-0 flex-1 flex-col" data-rule-group={g}>
          <span className="text-[13px] font-medium text-fg">{GROUP_TITLE[g]}</span>
          <span className={`truncate font-mono text-[11px] ${groupSummary(draft, g).lines.length || groupSummary(draft, g).flags.length ? "text-fg-secondary" : "text-fg-subtle"}`}>
            {summary(g)}
          </span>
        </span>
      }
    >
      <p className="mb-2 text-[11px] leading-4 text-fg-subtle">{GROUP_HINT[g]}</p>
      <div className={grid}>{body}</div>
    </Disclosure>
  );

  return (
    <div ref={root} className="text-start" aria-label={$t("workspace.flows-agent-rules.rulesOf", { label })} role="region">
      <div className="flex items-start gap-2 pb-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{$t("workspace.flows-agent-rules.title")}</p>
          <p className="truncate text-sm font-semibold text-fg">{label}</p>
          <p className="text-[11px] text-fg-muted">
            {step.subflow ? (
              <Link className="text-info hover:underline" href={`/dashboard/${workspace}/flows?flow=${encodeURIComponent(step.subflow)}${tenant && tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}`}>
                {$t("workspace.flows-agent-rules.runsTheFlow", { flow: step.subflow })}
              </Link>
            ) : (
              <Link className="text-info hover:underline" href={`/dashboard/${workspace}/agents/${encodeURIComponent(step.agent)}${tenant && tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`}>
                {$t("workspace.flows-agent-rules.openTheAgent", { agent: step.agent })}
              </Link>
            )}
          </p>
        </div>
        {onRemove && (
          <button type="button" onClick={onRemove} className={buttonVariants({ variant: "danger-outline", size: "xs" })}>
            {$t("workspace.flows-agent-rules.remove")}
          </button>
        )}
        {onClose && (
          <button type="button" onClick={onClose} className={buttonVariants({ variant: "ghost", size: "xs" })} aria-label={$t("workspace.flows-agent-rules.close")}>
            ×
          </button>
        )}
      </div>

      <div className="pb-3" data-rule="instruction">
        <Field label={$t("workspace.flows-agent-rules.instruction")} hint={$t("workspace.flows-agent-rules.instructionHelp")}>
          <Textarea rows={3} value={draft.instruction} onChange={(e) => set("instruction", e.target.value)} />
        </Field>
      </div>

      {group(
        "call",
        <>
          <div data-rule="model">
            <Field label={$t("workspace.flows-agent-rules.model")} hint={$t("workspace.flows-agent-rules.modelHelp")}>
              <Combobox options={MODELS} value={draft.model} onChange={(e) => set("model", e.target.value)} placeholder={$t("workspace.flows-agent-rules.theAgentsOwn")} aria-label={$t("workspace.flows-agent-rules.model")} />
            </Field>
          </div>
          <div data-rule="effort">
            <Field label={$t("workspace.flows-agent-rules.effort")}>
              <Select value={draft.effort} onChange={(e) => set("effort", e.target.value)} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.theAgentsOwn")}</option>
                {EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
              </Select>
            </Field>
          </div>
          <div className="col-span-2" data-rule="run">
            <Field label={$t("workspace.flows-agent-rules.run")} hint={$t("workspace.flows-agent-rules.runHelp")}>
              <Input value={draft.run} onChange={(e) => set("run", e.target.value)} placeholder={$t("workspace.flows-agent-rules.runPlaceholder")} className="font-mono" />
            </Field>
          </div>
          <Toggle checked={draft.output} onChange={(v) => set("output", v)} label={$t("workspace.flows-agent-rules.outputJson")} help={$t("workspace.flows-agent-rules.outputJsonHelp")} />
          {draft.output && (
            <div className="col-span-2" data-rule="schema">
              <Field label={$t("workspace.flows-agent-rules.schema")} hint={$t("workspace.flows-agent-rules.schemaHelp")}>
                <Textarea rows={2} value={draft.schema} onChange={(e) => set("schema", e.target.value)} placeholder='{"type": "array"}' className="font-mono" />
              </Field>
            </div>
          )}
          <div className="col-span-2" data-rule="inputs">
            <Field label={$t("workspace.flows-agent-rules.inputs")} hint={$t("workspace.flows-agent-rules.inputsHelp")}>
              <Input value={draft.inputs} onChange={(e) => set("inputs", e.target.value)} placeholder="workspace/storage/leads.csv, workspace/knowledge/*.md" className="font-mono" />
            </Field>
          </div>
          <Toggle checked={draft.contextInputs} onChange={(v) => set("contextInputs", v)} label={$t("workspace.flows-agent-rules.contextInputs")} help={$t("workspace.flows-agent-rules.contextInputsHelp")} />
          <Toggle checked={draft.reuse} onChange={(v) => set("reuse", v)} label={$t("workspace.flows-agent-rules.reuse")} help={$t("workspace.flows-agent-rules.reuseHelp")} />
        </>,
      )}

      {group(
        "quality",
        <>
          <div data-rule="verifyKind">
            <Field label={$t("workspace.flows-agent-rules.verifyKind")}>
              <Select value={draft.verifyKind} onChange={(e) => set("verifyKind", e.target.value as RulesDraft["verifyKind"])} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.verifyNone")}</option>
                {VERIFY_KINDS.map((k) => <option key={k} value={k}>{VERIFY_LABEL[k]}</option>)}
              </Select>
            </Field>
          </div>
          {draft.verifyKind && (
            <div className="col-span-2" data-rule="verify">
              <Field label={VERIFY_LABEL[draft.verifyKind]} hint={VERIFY_HELP[draft.verifyKind]}>
                <Input value={draft.verify} onChange={(e) => set("verify", e.target.value)} placeholder={draft.verifyKind === "judge" ? $t("workspace.flows-agent-rules.verifyPlaceholderJudge") : VERIFY_PLACEHOLDER[draft.verifyKind]} className={draft.verifyKind === "judge" ? "" : "font-mono"} />
              </Field>
            </div>
          )}
        </>,
      )}

      {group(
        "failure",
        <>
          <div data-rule="retry">
            <Field label={$t("workspace.flows-agent-rules.retry")} hint={$t("workspace.flows-agent-rules.retryHelp")}>
              <Input value={draft.retry} onChange={(e) => set("retry", e.target.value)} inputMode="numeric" placeholder="0" />
            </Field>
          </div>
          <div data-rule="onFail">
            <Field label={$t("workspace.flows-agent-rules.onFail")} hint={$t("workspace.flows-agent-rules.onFailHelp")}>
              <Select value={draft.onFail} onChange={(e) => set("onFail", e.target.value)} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.nobody")}</option>
                {others.map((a) => <option key={a} value={a}>{a}</option>)}
              </Select>
            </Field>
          </div>
          <div className="col-span-2" data-rule="optional">
            <Toggle checked={draft.optional} onChange={(v) => set("optional", v)} label={$t("workspace.flows-agent-rules.optional")} help={$t("workspace.flows-agent-rules.optionalHelp")} />
          </div>
        </>,
      )}

      {group(
        "pattern",
        <>
          <div data-rule="whenKind">
            <Field label={$t("workspace.flows-agent-rules.when")} hint={$t("workspace.flows-agent-rules.whenHelp")}>
              <Select value={draft.whenKind} onChange={(e) => set("whenKind", e.target.value as RulesDraft["whenKind"])} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.whenAlways")}</option>
                <option value="marker">{$t("workspace.flows-agent-rules.whenMarker")}</option>
                <option value="rows">{$t("workspace.flows-agent-rules.whenRows")}</option>
              </Select>
            </Field>
          </div>
          {draft.whenKind && (
            <div data-rule="when">
              <Field label={draft.whenKind === "rows" ? $t("workspace.flows-agent-rules.csvPath") : $t("workspace.flows-agent-rules.marker")}>
                <Input value={draft.when} onChange={(e) => set("when", e.target.value)} placeholder={draft.whenKind === "rows" ? "workspace/storage/queue.csv" : "URGENT"} className="font-mono" />
              </Field>
            </div>
          )}
          <div className={draft.whenKind ? "col-span-2" : ""} data-rule="route">
            <Field label={$t("workspace.flows-agent-rules.route")} hint={$t("workspace.flows-agent-rules.routeHelp")}>
              <Select value={draft.route} onChange={(e) => set("route", e.target.value as RulesDraft["route"])} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.routeNone")}</option>
                <option value="case">{$t("workspace.flows-agent-rules.routeCase")}</option>
                <option value="else">{$t("workspace.flows-agent-rules.routeElse")}</option>
              </Select>
            </Field>
          </div>
          {draft.route === "case" && (
            <div data-rule="caseValue">
              <Field label={$t("workspace.flows-agent-rules.marker")}>
                <Input value={draft.caseValue} onChange={(e) => set("caseValue", e.target.value)} placeholder="BUG" className="font-mono" />
              </Field>
            </div>
          )}
          <div data-rule="loop">
            <Field label={$t("workspace.flows-agent-rules.loop")} hint={$t("workspace.flows-agent-rules.loopHelp")}>
              <Input value={draft.loop} onChange={(e) => set("loop", e.target.value)} inputMode="numeric" placeholder={$t("workspace.flows-agent-rules.off")} />
            </Field>
          </div>
          {draft.loop.trim() && (
            <div data-rule="until">
              <Field label={$t("workspace.flows-agent-rules.until")} hint={$t("workspace.flows-agent-rules.untilHelp")}>
                <Input value={draft.until} onChange={(e) => set("until", e.target.value)} placeholder="APPROVED" className="font-mono" />
              </Field>
            </div>
          )}
          <div className="col-span-2" data-rule="each">
            <Field label={$t("workspace.flows-agent-rules.each")} hint={$t("workspace.flows-agent-rules.eachHelp")}>
              <Select value={draft.each} onChange={(e) => set("each", e.target.value as RulesDraft["each"])} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.eachOnce")}</option>
                <option value="lines">{$t("workspace.flows-agent-rules.eachLines")}</option>
                <option value="items">{$t("workspace.flows-agent-rules.eachItems")}</option>
                <option value="rows">{$t("workspace.flows-agent-rules.eachRows")}</option>
              </Select>
            </Field>
          </div>
          {draft.each === "rows" && (
            <div className="col-span-2" data-rule="eachPath">
              <Field label={$t("workspace.flows-agent-rules.csvPath")}>
                <Input value={draft.eachPath} onChange={(e) => set("eachPath", e.target.value)} placeholder="workspace/storage/leads.csv" className="font-mono" />
              </Field>
            </div>
          )}
          {draft.each && (
            <>
              <div data-rule="max">
                <Field label={$t("workspace.flows-agent-rules.max")} hint={$t("workspace.flows-agent-rules.maxHelp")}>
                  <Input value={draft.max} onChange={(e) => set("max", e.target.value)} inputMode="numeric" placeholder="10" />
                </Field>
              </div>
              <div data-rule="parallel">
                <Field label={$t("workspace.flows-agent-rules.parallel")} hint={$t("workspace.flows-agent-rules.parallelHelp")}>
                  <Input value={draft.parallel} onChange={(e) => set("parallel", e.target.value)} inputMode="numeric" placeholder={$t("workspace.flows-agent-rules.all")} />
                </Field>
              </div>
            </>
          )}
          <fieldset className="col-span-2" data-rule="delegate">
            <legend className={labelClass}>{$t("workspace.flows-agent-rules.delegate")}</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {others.map((a) => {
                const on = draft.delegate.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    aria-pressed={on}
                    disabled={!on && draft.delegate.length >= 5}
                    onClick={() => set("delegate", on ? draft.delegate.filter((x) => x !== a) : [...draft.delegate, a])}
                    className={`rounded-md border px-2 py-0.5 text-xs ${on ? "border-fg bg-fg text-surface" : "border-line-strong text-fg-secondary hover:border-fg-subtle"} disabled:opacity-40`}
                  >
                    {a}
                  </button>
                );
              })}
            </div>
            <span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">{$t("workspace.flows-agent-rules.delegateHelp")}</span>
          </fieldset>
          <p className="col-span-2 text-[11px] leading-4 text-fg-subtle">
            {step.subflow ? $t("workspace.flows-agent-rules.subflowIs", { flow: step.subflow }) : $t("workspace.flows-agent-rules.subflowHow")}
          </p>
        </>,
      )}

      {group(
        "people",
        <>
          <div className="col-span-2" data-rule="approve">
            <Toggle checked={draft.approve} onChange={(v) => set("approve", v)} label={$t("workspace.flows-agent-rules.approve")} help={$t("workspace.flows-agent-rules.approveHelp")} />
          </div>
          <div className="col-span-2" data-rule="preview">
            <Field label={$t("workspace.flows-agent-rules.preview")} hint={$t("workspace.flows-agent-rules.previewHelp")}>
              <Input value={draft.preview} onChange={(e) => set("preview", e.target.value)} placeholder="draft/*.md" className="font-mono" />
            </Field>
          </div>
          <div className="col-span-2" data-rule="ask">
            <Field label={$t("workspace.flows-agent-rules.ask")} hint={$t("workspace.flows-agent-rules.askHelp")}>
              <Input value={draft.ask} onChange={(e) => set("ask", e.target.value)} placeholder={$t("workspace.flows-agent-rules.askPlaceholder")} />
            </Field>
          </div>
          <div data-rule="wait">
            <Field label={$t("workspace.flows-agent-rules.wait")}>
              <Select value={draft.waitKind} onChange={(e) => set("waitKind", e.target.value as RulesDraft["waitKind"])} size="sm">
                <option value="">{$t("workspace.flows-agent-rules.waitNone")}</option>
                <option value="duration">{$t("workspace.flows-agent-rules.waitDuration")}</option>
                <option value="event">{$t("workspace.flows-agent-rules.waitEvent")}</option>
              </Select>
            </Field>
          </div>
          {draft.waitKind === "duration" && (
            <div data-rule="waitFor">
              <Field label={$t("workspace.flows-agent-rules.howLong")} hint={$t("workspace.flows-agent-rules.waitHelp")}>
                <Input value={draft.wait} onChange={(e) => set("wait", e.target.value)} placeholder="30m" className="font-mono" />
              </Field>
            </div>
          )}
          {draft.waitKind === "event" && (
            <p className="col-span-2 text-[11px] leading-4 text-fg-subtle">{$t("workspace.flows-agent-rules.waitEventHelp")}</p>
          )}
        </>,
      )}

      {group(
        "limits",
        <>
          <div data-rule="timeout">
            <Field label={$t("workspace.flows-agent-rules.timeout")} hint={$t("workspace.flows-agent-rules.timeoutHelp")}>
              <Input value={draft.timeout} onChange={(e) => set("timeout", e.target.value)} placeholder="15m" className="font-mono" />
            </Field>
          </div>
          <div data-rule="maxTurns">
            <Field label={$t("workspace.flows-agent-rules.maxTurns")}>
              <Input value={draft.maxTurns} onChange={(e) => set("maxTurns", e.target.value)} inputMode="numeric" placeholder="40" />
            </Field>
          </div>
          <div data-rule="maxOut">
            <Field label={$t("workspace.flows-agent-rules.maxOut")}>
              <Input value={draft.maxOut} onChange={(e) => set("maxOut", e.target.value)} inputMode="numeric" placeholder={$t("workspace.flows-agent-rules.theAgentsOwn")} />
            </Field>
          </div>
          <fieldset className="col-span-2" data-rule="limits">
            <legend className={labelClass}>{$t("workspace.flows-agent-rules.callLimits")}</legend>
            <div className="mt-1 space-y-1">
              {draft.limits.map((r, i) => {
                const touched = r.key.trim() || r.count.trim();
                const keyIssue = touched ? limitKeyProblem(r.key, granted) : null;
                const countIssue = touched ? limitCountProblem(r.count) : null;
                const patch = (p: Partial<LimitRow>) => set("limits", draft.limits.map((x, j) => (j === i ? { ...x, ...p } : x)));
                return (
                  <div key={i} className="flex flex-wrap items-center gap-1.5" data-limit-row={i}>
                    <span className="w-36 shrink-0">
                      <Combobox
                        options={limitKeys}
                        value={r.key}
                        onChange={(e) => patch({ key: e.target.value })}
                        placeholder="web.search"
                        aria-label={$t("workspace.flows-agent-rules.limitTool", { n: i + 1 })}
                        aria-invalid={!!keyIssue}
                        className={`font-mono ${keyIssue ? "border-danger" : ""}`}
                      />
                    </span>
                    <span className="w-20 shrink-0">
                      <Input
                        value={r.count}
                        onChange={(e) => patch({ count: e.target.value })}
                        inputMode="numeric"
                        placeholder="10"
                        aria-label={$t("workspace.flows-agent-rules.limitCalls", { n: i + 1 })}
                        aria-invalid={!!countIssue}
                        className={countIssue ? "border-danger" : ""}
                      />
                    </span>
                    <button
                      type="button"
                      onClick={() => set("limits", draft.limits.filter((_, j) => j !== i))}
                      aria-label={$t("workspace.flows-agent-rules.removeLimit", { v0: String(r.key || i + 1) })}
                      className="rounded px-1.5 text-sm text-fg-subtle hover:bg-danger-soft hover:text-danger"
                    >
                      ×
                    </button>
                    {(keyIssue || countIssue) && <span className="w-full text-xs text-danger">{keyIssue ?? countIssue}</span>}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => set("limits", [...draft.limits, { key: "", count: "" }])}
                className="rounded border border-dashed border-line-strong px-2 py-0.5 text-xs text-fg-muted hover:border-fg-subtle hover:text-fg"
              >
                {$t("workspace.flows-agent-rules.addALimit")}
              </button>
            </div>
            <span className="mt-0.5 block text-[11px] leading-4 text-fg-subtle">{$t("workspace.flows-agent-rules.callLimitsHelp")}</span>
          </fieldset>
        </>,
      )}

      {team && (
        <Disclosure
          open={open === "team"}
          onOpenChange={(v) => toggleGroup("team", v)}
          className="border-t border-line py-2"
          summaryClassName="py-1"
          contentClassName="pt-2"
          summary={
            <span className="flex min-w-0 flex-1 flex-col" data-rule-group="team">
              <span className="text-[13px] font-medium text-fg">{$t("workspace.flows-agent-rules.groupTeam")}</span>
              <span className="truncate font-mono text-[11px] text-fg-secondary">
                {[
                  team.subagents.length ? `subagents: ${team.subagents.join(", ")}` : "",
                  team.consults.length ? `agents: ${team.consults.join(", ")}` : "",
                  team.mayAsk ? "tools: ask" : "",
                ].filter(Boolean).join(" · ") || $t("workspace.flows-agent-rules.nothingSet")}
              </span>
            </span>
          }
        >
          <p className="mb-2 text-[11px] leading-4 text-fg-subtle">{$t("workspace.flows-agent-rules.groupTeamHint", { agent: step.agent })}</p>
          <div className="space-y-3" data-rule="team">
            {(["sub", "consult"] as const).map((kind) => {
              const names = kind === "sub" ? team.subagents : team.consults;
              return (
                <div key={kind}>
                  <p className="text-xs font-medium text-fg">{kind === "sub" ? $t("workspace.flows-agent-rules.teamWorkers") : $t("workspace.flows-agent-rules.teamConsults")}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {names.map((n) => (
                      <span key={n} className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface ps-2 text-xs text-fg">
                        {n}
                        <button
                          type="button"
                          onClick={() => team.onRemove(kind, n)}
                          aria-label={$t("workspace.flows-agent-rules.teamRemove", { name: n })}
                          className="rounded px-1.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => team.onAdd(kind)}
                      className="rounded border border-dashed border-line-strong px-2 py-0.5 text-xs text-fg-muted hover:border-fg-subtle hover:text-fg"
                    >
                      {kind === "sub" ? $t("workspace.flows-agent-rules.teamAddWorker") : $t("workspace.flows-agent-rules.teamAddConsult")}
                    </button>
                  </div>
                </div>
              );
            })}
            <div className="grid grid-cols-2">
              <Toggle checked={team.mayAsk} onChange={() => team.onToggleAsk()} label={$t("workspace.flows-agent-rules.teamMayAsk")} help={$t("workspace.flows-agent-rules.teamMayAskHelp")} />
            </div>
          </div>
        </Disclosure>
      )}

      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line bg-surface pt-3">
        <button type="button" onClick={() => void save()} disabled={busy || !dirty || limitIssues.length > 0} className={buttonVariants({ variant: "primary", size: "sm" })}>
          {busy ? $t("workspace.flows-agent-rules.saving") : $t("workspace.flows-agent-rules.save")}
        </button>
        <button type="button" onClick={() => { setDraft(base); setError(null); }} disabled={busy || !dirty} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          {$t("workspace.flows-agent-rules.discard")}
        </button>
        {justSaved && !dirty && <span className="text-xs text-success">{$t("workspace.flows-agent-rules.saved")}</span>}
        {dirty && !error && <span className="text-xs text-fg-muted">{$t("workspace.flows-agent-rules.unsaved")}</span>}
        {error && <span role="alert" className="w-full text-xs text-danger">{error}</span>}
      </div>
    </div>
  );
}
