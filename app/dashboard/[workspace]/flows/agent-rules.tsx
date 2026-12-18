"use client";

// The inspector: one agent line of this flow. Its instruction, then only
// the behaviors it has (none set means none shown, never "nothing set"),
// then "Add behavior" — the card picker, searchable, by what a behavior
// does. One draft, one "Save to this flow": the changes go as ONE write of
// core's flow-pattern edits (`{ edits, expect }`), so the file diff is
// exactly what changed and one undo takes it back. The agent itself (its
// role, model, tools, sub-agents) is not edited here: "Edit agent
// definition…" on the card's menu, saved to the agent's own file.

import { withLearnMore } from "@/components/learn-more";
import { $t, localized } from "@/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Link } from "@foldrun/ui/react/link";
import { Field } from "@foldrun/ui/react/page";
import type { FlowStep } from "@/lib/store";
import { splitInputs } from "@/lib/flow-option-values";
import { flowStepPathSource } from "@/lib/completions";
import { SmartTextarea, useVocabulary } from "@/components/smart-textarea";
import { CompletingInput } from "@foldrun/ui/react/completing-input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { X } from "lucide-react";

import { buttonVariants } from "@foldrun/ui/react/button";
import { Input, labelClass } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { Switch } from "@foldrun/ui/react/choice";
import { Combobox } from "@foldrun/ui/react/combobox";
import { IconButton } from "@foldrun/ui/react/tooltip";
import { limitProblems, limitKeyProblem, limitCountProblem, type LimitRow } from "@/components/step-limits-model";
import {
  VERIFY_KINDS,
  draftOf,
  editsBetween,
  behaviorsOf,
  canAddBehavior,
  clearBehavior,
  seedBehavior,
  type BehaviorId,
  type RulesDraft,
  offersRetrySettings,
} from "@/components/agent-rules-model";
import { WEB_ACTIONS } from "@/lib/providers.ts";
import { flowWrite } from "@/components/flow-write";
import { BehaviorPicker, BEHAVIOR_LABEL } from "./behavior-picker";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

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
    <label className="flex items-start gap-2">
      <Switch checked={checked} onCheckedChange={(v: boolean) => onChange(v)} className="mt-0.5" />
      <span>
        <span className="block text-sm font-medium text-fg">{label}</span>
        {help && <span className="block text-[13px] leading-[18px] text-fg-muted">{help}</span>}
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
  /** The group before this one ("1 · researcher"): what Repeat returns to. */
  previousLabel?: string | null;
  /** The flow text `index` was read from, sent as `expect` (409 when stale). */
  expect?: string | (() => string | undefined);
  /** Open (and add, if unset) one behavior's fields — a click on the card's
   *  loop label, route condition, approval strip or rescue branch. */
  open?: { id: BehaviorId; nonce: number } | null;
  /** The file either side of the write — the spine keeps it for undo. */
  onSaved?: (w: { before: string; text: string }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onClose?: () => void;
  /** "Route by outcome": the route sheet, deciding on this agent. */
  onRoute?: (opener?: HTMLButtonElement | null) => void;
  /** Focus the instruction when the inspector opens on a new agent. */
  focusInstruction?: boolean;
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
  previousLabel,
  expect,
  open,
  onSaved,
  onDirtyChange,
  onClose,
  onRoute,
  focusInstruction,
}: AgentRulesProps) {
  const router = useRouter();
  const saved = useMemo(() => draftOf(step), [step]);
  const [draft, setDraft] = useState<RulesDraft>(saved);
  const [base, setBase] = useState<RulesDraft>(saved);
  const readExpect = () => (typeof expect === "function" ? expect() : expect);
  const [baseExpect, setBaseExpect] = useState<string | undefined>(readExpect);
  // Behaviors added in this draft and not yet given a value stay shown.
  const [added, setAdded] = useState<BehaviorId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const focusRef = useRef<string | null>(focusInstruction ? "instruction" : null);
  const root = useRef<HTMLDivElement>(null);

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

  const shown = [...new Set([...behaviorsOf(draft), ...added])].filter((id) => id !== "route");

  const add = (id: BehaviorId, opener?: HTMLButtonElement | null) => {
    if (!canAddBehavior(id, shown)) return;
    if (id === "route") return onRoute?.(opener);
    setJustSaved(false);
    const r = seedBehavior(draft, id, agents, step.agent);
    setDraft(r.draft);
    setAdded((a) => (a.includes(id) ? a : [...a, id]));
    focusRef.current = r.focus ?? id;
  };
  // A click on the card: that behavior's fields, opened.
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a click on the card opens one behavior
    add(open.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.nonce]);
  useEffect(() => {
    const f = focusRef.current;
    if (!f) return;
    focusRef.current = null;
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(`[data-rule="${f}"] input, [data-rule="${f}"] textarea, [data-rule="${f}"] button, [data-behavior="${f}"] input, [data-behavior="${f}"] button`);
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
  const gateError = draft.approve && draft.ask.trim()
    ? $t("workspace.flows-agent-rules.approvalAskConflict")
    : null;
  const limitKeys = ["calls", "web", ...WEB_ACTIONS.map((a) => `web.${a}`), ...(agentTools ?? []).filter((t) => t !== "web")];
  const vocab = useVocabulary(workspace, tenant ?? "default");
  const others = agents.filter(a => a !== step.agent);
  const removeLabel = (name: string) => $t("settings.webhook-subscriptions.removeChoice", { name });
  const addLabel = (name: string) => $t("settings.webhook-subscriptions.addChoice", { name });
  const filePaths = (vocab.paths ?? []).filter(rel => !rel.endsWith("/"));
  const inputs = filePaths.map(rel => "project/" + rel).filter(rel => splitInputs(rel).length === 1 && !/[\r\n]/.test(rel));
  const previews = filePaths.filter(rel => rel.startsWith("storage/") && !/[,\r\n]/.test(rel)).map(rel => rel.slice("storage/".length));

  async function save() {
    if (gateError) return;
    if (limitIssues.length) return setError(`limits: ${limitIssues[0]}`);
    const edits = editsBetween(index, base, draft);
    if (!edits.length) return;
    setBusy(true);
    setError(null);
    const res = await flowWrite({ url: `/v1/projects/${workspace}/flows/${flow}`, method: "PATCH", tenant, expect: baseExpect, body: { edits } });
    setBusy(false);
    if (res.ok) {
      if (res.before !== undefined && res.text !== undefined) onSaved?.({ before: res.before, text: res.text });
      setBase(draft);
      setAdded([]);
      if (res.text !== undefined) setBaseExpect(res.text);
      setJustSaved(true);
      router.refresh();
    } else {
      setError(res.error || $t("workspace.flows-agent-rules.couldNotSave"));
    }
  }

  const repeatWords = () => {
    if (!previousLabel) return $t("workspace.flows-agent-rules.repeatNothingBefore");
    const times = Number(draft.loop) || 0;
    return draft.until.trim()
      ? $t("workspace.flows-agent-rules.repeatPreviewUntil", { from: previousLabel, to: label, until: draft.until.trim(), times })
      : $t("workspace.flows-agent-rules.repeatPreview", { from: previousLabel, to: label, times });
  };

  const fields: Record<Exclude<BehaviorId, "route">, () => ReactNode> = {
    when: () => (
      <>
        <div data-rule="whenKind">
          <Field label={$t("workspace.flows-agent-rules.whenKind")}>
            <Select className="w-full" value={draft.whenKind} onChange={(e) => set("whenKind", e.target.value as RulesDraft["whenKind"])} size="sm">
              <option value="marker">{$t("workspace.flows-agent-rules.whenMarker")}</option>
              <option value="rows">{$t("workspace.flows-agent-rules.whenRows")}</option>
            </Select>
          </Field>
        </div>
        <div data-rule="when">
          <Field label={draft.whenKind === "rows" ? $t("workspace.flows-agent-rules.csvPath") : $t("workspace.flows-agent-rules.marker")} hint={$t("workspace.flows-agent-rules.whenHelp")}>
            {draft.whenKind === "rows" ? (
              <CompletingInput source={flowStepPathSource(vocab, "when", "rows of ")} known={inputs.includes(draft.when.replace(/^workspace\//, "project/"))} value={draft.when} onChange={e => set("when", e.target.value)} placeholder="project/storage/queue.csv" className="font-mono" dir="ltr" />
            ) : (
              <Input value={draft.when} onChange={e => set("when", e.target.value)} placeholder="URGENT" className="font-mono" dir="ltr" />
            )}
          </Field>
        </div>
      </>
    ),
    branch: () => (
      <div data-rule="caseValue">
        {draft.route === "else" ? (
          <p className="text-sm text-fg-secondary">{$t("workspace.flows-agent-rules.branchElse")}</p>
        ) : (
          <Field label={$t("workspace.flows-agent-rules.branchCase")} hint={$t("workspace.flows-agent-rules.branchCaseHelp")}>
            <Input value={draft.caseValue} onChange={(e) => set("caseValue", e.target.value)} placeholder="BUG" className="font-mono" dir="ltr" />
          </Field>
        )}
      </div>
    ),
    repeat: () => (
      <>
        <div className="grid grid-cols-2 gap-3">
          <div data-rule="loop">
            <Field label={$t("workspace.flows-agent-rules.loop")}>
              <Input value={draft.loop} onChange={(e) => set("loop", e.target.value)} inputMode="numeric" placeholder="3" />
            </Field>
          </div>
          <div data-rule="until">
            <Field label={$t("workspace.flows-agent-rules.until")}>
              <Input value={draft.until} onChange={(e) => set("until", e.target.value)} placeholder="APPROVED" className="font-mono" dir="ltr" />
            </Field>
          </div>
        </div>
        <p className="text-[13px] leading-[18px] font-medium text-fg-secondary" data-repeat-preview>{repeatWords()}</p>
      </>
    ),
    each: () => (
      <>
        <div data-rule="each">
          <Field label={$t("workspace.flows-agent-rules.each")}>
            <Select className="w-full" value={draft.each} onChange={(e) => set("each", e.target.value as RulesDraft["each"])} size="sm">
              <option value="lines">{$t("workspace.flows-agent-rules.eachLines")}</option>
              <option value="items">{$t("workspace.flows-agent-rules.eachItems")}</option>
              <option value="rows">{$t("workspace.flows-agent-rules.eachRows")}</option>
            </Select>
          </Field>
        </div>
        {draft.each === "rows" && (
          <div data-rule="eachPath">
            <Field label={$t("workspace.flows-agent-rules.csvPath")}>
              <CompletingInput source={flowStepPathSource(vocab, "each", "rows of ")} known={inputs.includes(draft.eachPath) || inputs.includes(draft.eachPath.replace(/^workspace\//, "project/"))} value={draft.eachPath} onChange={(e) => set("eachPath", e.target.value)} placeholder="workspace/storage/leads.csv" className="font-mono" dir="ltr" />
            </Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div data-rule="max">
            <Field label={$t("workspace.flows-agent-rules.max")}>
              <Input value={draft.max} onChange={(e) => set("max", e.target.value)} inputMode="numeric" placeholder="10" />
            </Field>
          </div>
          <div data-rule="parallel">
            <Field label={$t("workspace.flows-agent-rules.parallel")}>
              <Input value={draft.parallel} onChange={(e) => set("parallel", e.target.value)} inputMode="numeric" placeholder={$t("workspace.flows-agent-rules.all")} />
            </Field>
          </div>
        </div>
      </>
    ),
    check: () => (
      <>
        <div data-rule="verifyKind">
          <Field label={$t("workspace.flows-agent-rules.verifyKind")}>
            <Select className="w-full" value={draft.verifyKind} onChange={(e) => set("verifyKind", e.target.value as RulesDraft["verifyKind"])} size="sm">
              {VERIFY_KINDS.map((k) => <option key={k} value={k}>{VERIFY_LABEL[k]}</option>)}
            </Select>
          </Field>
        </div>
        {draft.verifyKind && (
          <div data-rule="verify">
            <Field label={VERIFY_LABEL[draft.verifyKind]} hint={VERIFY_HELP[draft.verifyKind]}>
              {draft.verifyKind === "file" ? (
                <CompletingInput source={flowStepPathSource(vocab, "verify", "file: ")} known={inputs.includes(draft.verify.replace(/^workspace\//, "project/"))} value={draft.verify} onChange={e => set("verify", e.target.value)} placeholder={VERIFY_PLACEHOLDER.file} className="font-mono" dir="ltr" />
              ) : <Input
                value={draft.verify}
                onChange={(e) => set("verify", e.target.value)}
                placeholder={draft.verifyKind === "judge" ? $t("workspace.flows-agent-rules.verifyPlaceholderJudge") : VERIFY_PLACEHOLDER[draft.verifyKind]}
                className={draft.verifyKind === "judge" ? "" : "font-mono"}
                dir={draft.verifyKind === "judge" ? undefined : "ltr"}
              />}
            </Field>
          </div>
        )}
      </>
    ),
    retry: () => (
      <div data-rule="retry" className="space-y-3">
        <Field label={$t("workspace.flows-agent-rules.retry")} hint={withLearnMore($t("workspace.flows-agent-rules.retryHelp"), "flows")}>
          <Input value={draft.retry} onChange={(e) => set("retry", e.target.value)} inputMode="numeric" placeholder="2" />
        </Field>
        {offersRetrySettings(step, draft.run) && (
          <div className="grid grid-cols-2 gap-3">
            <div data-rule="retryModel">
              <Field label={$t("workspace.flows-agent-rules.model")} hint={$t("workspace.flows-agent-rules.modelHelp")}>
                <CompletingInput source={(vocab.models ?? []).map(model => ({ label: model.id, hint: model.hint }))} value={draft.retryModel} onChange={(e) => set("retryModel", e.target.value)} placeholder={$t("workspace.flows-agent-rules.theAgentsOwn")} aria-label={$t("workspace.flows-agent-rules.model")} />
              </Field>
            </div>
            <div data-rule="retryEffort">
              <Field label={$t("workspace.flows-agent-rules.effort")}>
                <Select className="w-full" value={draft.retryEffort} onChange={(e) => set("retryEffort", e.target.value)} size="sm">
                  <option value="">{$t("workspace.flows-agent-rules.theAgentsOwn")}</option>
                  {EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
                </Select>
              </Field>
            </div>
          </div>
        )}
      </div>
    ),
    onFail: () => (
      <div data-rule="onFail">
        <Field label={$t("workspace.flows-agent-rules.onFail")} hint={$t("workspace.flows-agent-rules.onFailHelp")}>
          <Select className="w-full" searchable value={draft.onFail} onChange={(e) => set("onFail", e.target.value)} size="sm">
            <option value="">{$t("workspace.flows-agent-rules.chooseAgent")}</option>
            {others.map((a) => <option key={a} value={a}>{a}</option>)}
          </Select>
        </Field>
      </div>
    ),
    optional: () => <p className="text-sm text-fg-secondary">{$t("workspace.flows-agent-rules.optionalHelp")}</p>,
    approve: () => (
      <div data-rule="preview">
        <Field htmlFor={`step-${index}-preview`} label={$t("workspace.flows-agent-rules.preview")} hint={$t("workspace.flows-agent-rules.previewHelp")}>
          <MultiSelect id={`step-${index}-preview`} value={draft.preview.split(",").map(value => value.trim()).filter(Boolean)} options={previews} onChange={values => set("preview", values.join(", "))} label={$t("workspace.flows-agent-rules.preview")} removeLabel={removeLabel} addLabel={addLabel} allowCustom />
        </Field>
      </div>
    ),
    ask: () => (
      <div data-rule="ask">
        <Field label={$t("workspace.flows-agent-rules.ask")} hint={$t("workspace.flows-agent-rules.askHelp")}>
          <Input value={draft.ask} onChange={(e) => set("ask", e.target.value)} placeholder={$t("workspace.flows-agent-rules.askPlaceholder")} />
        </Field>
      </div>
    ),
    wait: () => (
      <>
        <div data-rule="waitKind">
          <Field label={$t("workspace.flows-agent-rules.wait")}>
            <Select className="w-full" value={draft.waitKind} onChange={(e) => set("waitKind", e.target.value as RulesDraft["waitKind"])} size="sm">
              <option value="duration">{$t("workspace.flows-agent-rules.waitDuration")}</option>
              <option value="event">{$t("workspace.flows-agent-rules.waitEvent")}</option>
            </Select>
          </Field>
        </div>
        {draft.waitKind === "duration" && (
          <div data-rule="wait">
            <Field label={$t("workspace.flows-agent-rules.howLong")} hint={$t("workspace.flows-agent-rules.waitHelp")}>
              <Input value={draft.wait} onChange={(e) => set("wait", e.target.value)} placeholder="30m" className="font-mono" dir="ltr" />
            </Field>
          </div>
        )}
        {draft.waitKind === "event" && <p className="text-[13px] leading-[18px] text-fg-muted">{$t("workspace.flows-agent-rules.waitEventHelp")}</p>}
      </>
    ),
    limits: () => (
      <>
        <div className="grid grid-cols-2 gap-3">
          <div data-rule="timeout">
            <Field label={$t("workspace.flows-agent-rules.timeout")}>
              <Input value={draft.timeout} onChange={(e) => set("timeout", e.target.value)} placeholder="15m" className="font-mono" dir="ltr" />
            </Field>
          </div>
          <div data-rule="maxTurns">
            <Field label={$t("workspace.flows-agent-rules.maxTurns")}>
              <Input value={draft.maxTurns} onChange={(e) => set("maxTurns", e.target.value)} inputMode="numeric" placeholder="40" />
            </Field>
          </div>
        </div>
        <fieldset data-rule="limits">
          <legend className={labelClass}>{$t("workspace.flows-agent-rules.callLimits")}</legend>
          <div className="mt-1 space-y-2">
            {draft.limits.map((r, i) => {
              const touched = r.key.trim() || r.count.trim();
              const keyIssue = touched ? limitKeyProblem(r.key, granted) : null;
              const countIssue = touched ? limitCountProblem(r.count) : null;
              const patch = (p: Partial<LimitRow>) => set("limits", draft.limits.map((x, j) => (j === i ? { ...x, ...p } : x)));
              return (
                <div key={i} className="flex flex-wrap items-center gap-2" data-limit-row={i}>
                  <span className="w-40 shrink-0">
                    <Combobox options={limitKeys} value={r.key} onChange={(e) => patch({ key: e.target.value })} placeholder="web.search" aria-label={$t("workspace.flows-agent-rules.limitTool", { n: i + 1 })} aria-invalid={!!keyIssue} className={`font-mono ${keyIssue ? "border-danger" : ""}`} />
                  </span>
                  <span className="w-20 shrink-0">
                    <Input value={r.count} onChange={(e) => patch({ count: e.target.value })} inputMode="numeric" placeholder="10" aria-label={$t("workspace.flows-agent-rules.limitCalls", { n: i + 1 })} aria-invalid={!!countIssue} className={countIssue ? "border-danger" : ""} />
                  </span>
                  <IconButton label={$t("workspace.flows-agent-rules.removeLimit", { v0: String(r.key || i + 1) })} onClick={() => set("limits", draft.limits.filter((_, j) => j !== i))}>
                    <X />
                  </IconButton>
                  {(keyIssue || countIssue) && <span className="w-full text-sm font-medium text-danger">{keyIssue ?? countIssue}</span>}
                </div>
              );
            })}
            <button type="button" onClick={() => set("limits", [...draft.limits, { key: "", count: "" }])} className={buttonVariants({ variant: "secondary", size: "xs" })}>
              {$t("workspace.flows-agent-rules.addALimit")}
            </button>
          </div>
        </fieldset>
      </>
    ),
    inputs: () => (
      <>
        <div data-rule="inputs">
          <Field htmlFor={`step-${index}-inputs`} label={$t("workspace.flows-agent-rules.inputs")} hint={$t("workspace.flows-agent-rules.inputsHelp")}>
            <MultiSelect id={`step-${index}-inputs`} value={splitInputs(draft.inputs).filter(Boolean)} options={["none", ...inputs]} onChange={values => set("inputs", (values.at(-1) === "none" ? ["none"] : values.filter(value => value !== "none")).join(", "))} label={$t("workspace.flows-agent-rules.inputs")} removeLabel={removeLabel} addLabel={addLabel} allowCustom />
          </Field>
        </div>
        <Toggle checked={draft.contextInputs} onChange={(v) => set("contextInputs", v)} label={$t("workspace.flows-agent-rules.contextInputs")} help={$t("workspace.flows-agent-rules.contextInputsHelp")} />
      </>
    ),
    output: () => (
      <div data-rule="schema">
        <Field label={$t("workspace.flows-agent-rules.schema")} hint={$t("workspace.flows-agent-rules.schemaHelp")}>
          <SmartTextarea vocabulary={vocab} tenant={tenant ?? "default"} path={`flows/${flow}.md`} flowOption="schema"
            rows={2} value={draft.schema} onChange={value => set("schema", value)} placeholder='{"type": "array"}' />
        </Field>
      </div>
    ),
    reuse: () => <p className="text-sm text-fg-secondary">{$t("workspace.flows-agent-rules.reuseHelp")}</p>,
    run: () => (
      <div data-rule="run">
        <Field label={$t("workspace.flows-agent-rules.run")} hint={$t("workspace.flows-agent-rules.runHelp")}>
          <SmartTextarea vocabulary={vocab} tenant={tenant ?? "default"} path={`flows/${flow}.md`} flowOption="run" rows={2} value={draft.run} onChange={value => set("run", value)} placeholder={$t("workspace.flows-agent-rules.runPlaceholder")} />
        </Field>
      </div>
    ),
    delegate: () => (
      <fieldset data-rule="delegate">
        <legend className={labelClass}>{$t("workspace.flows-agent-rules.delegate")}</legend>
        <MultiSelect options={others} value={draft.delegate} onChange={values => set("delegate", values)} max={5} label={$t("workspace.flows-agent-rules.delegate")} removeLabel={removeLabel} />
        <span className="mt-1 block text-[13px] leading-[18px] text-fg-muted">{$t("workspace.flows-agent-rules.delegateHelp")}</span>
      </fieldset>
    ),
  };

  return (
    <div ref={root} className="text-start" aria-label={$t("workspace.flows-agent-rules.rulesOf", { label })} role="region">
      <div className="flex items-start gap-2 pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base leading-[22px] font-semibold text-fg">{label}</h3>
          <p className="text-[13px] leading-[18px] text-fg-muted">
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
        {onClose && (
          <IconButton label={$t("workspace.flows-agent-rules.close")} onClick={onClose}>
            <X />
          </IconButton>
        )}
      </div>

      <div className="pb-4" data-rule="instruction">
        <Field label={$t("workspace.flows-agent-rules.instruction")}>
          <SmartTextarea vocabulary={vocab} tenant={tenant ?? "default"} path={`agents/${step.agent}/agent.md`} rows={3} value={draft.instruction}
            onChange={value => set("instruction", value)} placeholder={$t("workspace.flows-agent-rules.instructionPlaceholder")} />
        </Field>
      </div>

      <div className="space-y-2">
        {shown.map((id) => (
          <section key={id} data-behavior={id} className="rounded-lg border border-line p-4">
            <div className="mb-2 flex items-center gap-2">
              <h4 className="flex-1 text-[13px] leading-[18px] font-medium text-fg">{BEHAVIOR_LABEL[id]}</h4>
              <IconButton
                label={$t("workspace.flows-agent-rules.removeBehavior", { behavior: BEHAVIOR_LABEL[id] })}
                onClick={() => {
                  setDraft((d) => clearBehavior(d, id));
                  setAdded((a) => a.filter((x) => x !== id));
                }}
              >
                <X />
              </IconButton>
            </div>
            {!(step.subflow && id === "retry") && (
              <div className="space-y-3">{fields[id as Exclude<BehaviorId, "route">]()}</div>
            )}
          </section>
        ))}
      </div>

      <div className="pt-3">
        <BehaviorPicker configured={shown} onPick={add} subflow={!!step.subflow} />
        {step.subflow && <p className="mt-2 text-xs text-fg-muted">{$t("workspace.flows-behaviors.subflowRetryHelp")}</p>}
      </div>

      <div className="sticky bottom-0 mt-4 flex flex-wrap items-center gap-2 border-t border-line bg-surface pt-3">
        <button type="button" onClick={() => void save()} disabled={busy || !dirty || !!gateError || limitIssues.length > 0} className={buttonVariants({ variant: "primary", size: "sm" })}>
          {busy ? $t("workspace.flows-agent-rules.saving") : $t("workspace.flows-agent-rules.save")}
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft(base);
            setAdded([]);
            setError(null);
          }}
          disabled={busy || !dirty}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {$t("workspace.flows-agent-rules.discard")}
        </button>
        {justSaved && !dirty && <span className="text-sm text-success">{$t("workspace.flows-agent-rules.saved")}</span>}
        {dirty && !gateError && !error && <span className="text-sm text-fg-muted">{$t("workspace.flows-agent-rules.unsaved")}</span>}
        {(gateError || error) && <span role="alert" className="w-full text-sm font-medium text-danger">{gateError ?? error}</span>}
      </div>
    </div>
  );
}

