"use client";

import { withLearnMore } from "@/components/learn-more";
// "Edit agent definition…": the agent's own file, not this flow — its role,
// model, tools, skills, sub-agents and the agents it consults — with its own "Save agent".
// The agent is the project's: when other flows use it the sheet says so
// before anything is written. Each change is the agents route's PATCH
// ({ set } or { list }), so the file keeps every other line as it was.

import { $t } from "@/i18n";
import { useState } from "react";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Callout, Field } from "@foldrun/ui/react/page";
import { Link } from "@foldrun/ui/react/link";
import { Textarea, labelClass } from "@foldrun/ui/react/input";
import { CompletingInput } from "@foldrun/ui/react/completing-input";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { useVocabulary } from "@/components/smart-textarea";
import { fieldCompletions } from "@/lib/completions";
import { modelWordProblem } from "@/lib/model-names";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@foldrun/ui/react/dialog";
import type { AgentTeam } from "@/components/flow-canvas-model";

type Change = { set: { key: string; value: string } } | { list: { key: "tools" | "subagents" | "agents" | "skills"; name: string; action: "add" | "remove" } };

type Definition = Pick<AgentTeam, "description" | "tools" | "subagents" | "consults" | "skills"> & { model?: string };

/** The writes that turn `from` into `to`, one per change. An emptied model
 *  is no change: the agent keeps the one its file names, or inherits. */
export function agentChanges(from: Definition, to: Definition): Change[] {
  const out: Change[] = [];
  if (to.description.trim() && to.description.trim() !== from.description.trim()) out.push({ set: { key: "description", value: to.description.trim() } });
  const model = (to.model ?? "").trim();
  if (model && model !== (from.model ?? "").trim()) out.push({ set: { key: "model", value: model } });
  const lists: ["tools" | "subagents" | "agents" | "skills", string[], string[]][] = [
    ["tools", from.tools, to.tools],
    ["subagents", from.subagents, to.subagents],
    ["agents", from.consults, to.consults],
    ["skills", from.skills ?? [], to.skills ?? []],
  ];
  for (const [key, a, b] of lists) {
    for (const n of b) if (!a.includes(n)) out.push({ list: { key, name: n, action: "add" } });
    for (const n of a) if (!b.includes(n)) out.push({ list: { key, name: n, action: "remove" } });
  }
  return out;
}

export function AgentDefinitionSheet({
  open,
  onOpenChange,
  workspace,
  tenant,
  agent,
  agents,
  toolChoices,
  usedBy,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: string;
  tenant: string;
  agent: AgentTeam;
  agents: string[];
  toolChoices: readonly string[];
  /** Other flows that use this agent. */
  usedBy: string[];
  onSaved: () => void;
}) {
  const [role, setRole] = useState(agent.description);
  // What the file names, as text: absent is inherited (agent.model is then
  // the default it runs on, not something to edit).
  const declared = agent.declaredModel !== undefined ? String(agent.declaredModel) : "";
  const [model, setModel] = useState(declared);
  const [tools, setTools] = useState(agent.tools);
  const [subagents, setSubagents] = useState(agent.subagents);
  const [consults, setConsults] = useState(agent.consults);
  const [skills, setSkills] = useState(agent.skills ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changes = agentChanges({ ...agent, model: declared }, { description: role, model, tools, subagents, consults, skills });
  // Checked as the agents route checks it, before anything is sent.
  const modelBad = model.trim() !== "" && model.trim() !== declared.trim() && modelWordProblem(model) !== null;
  const vocab = useVocabulary(open ? workspace : undefined, tenant);
  const path = `agents/${agent.name}/agent.md`;
  const others = (vocab.agents.length ? vocab.agents : agents).filter(a => a !== agent.name);
  const availableTools = fieldCompletions(path, "tools", vocab, { list: true }).map(item => item.label);
  const q = tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : "";

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const c of changes) {
        const res = await fetch(`/v1/projects/${workspace}/agents/${agent.name}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
          body: JSON.stringify(c),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? String(res.status));
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError($t("workspace.flows-agent-definition.saveFailed", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const pick = (label: string, choices: readonly string[], value: string[], setValue: (v: string[]) => void, help?: string) => (
    <fieldset>
      <legend className={labelClass}>{label}</legend>
      <MultiSelect
        label={label}
        options={choices}
        value={value}
        onChange={setValue}
        removeLabel={name => $t("settings.webhook-subscriptions.removeChoice", { name })}
      />
      {help && <span className="mt-1 block text-[13px] leading-[18px] text-fg-muted">{help}</span>}
    </fieldset>
  );

  return (
    <Sheet open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <SheetContent side="end" className="w-[min(30rem,100vw)] overflow-y-auto p-6">
        <SheetTitle className="text-base font-semibold">{$t("workspace.flows-agent-definition.title", { agent: agent.name })}</SheetTitle>
        <SheetDescription>
          <span className="font-mono" dir="ltr">{`agents/${agent.name}/agent.md`}</span>
        </SheetDescription>
        {usedBy.length > 0 && (
          <Callout role="note" tone="warning" size="sm" className="mt-4">
            {$t("workspace.flows-agent-definition.sharedWith", { flows: usedBy.join(", "), n: usedBy.length })}
          </Callout>
        )}
        <div className="mt-5 space-y-5">
          <Field label={$t("workspace.flows-agent-definition.role")} hint={$t("workspace.flows-agent-definition.roleHelp")}>
            <Textarea rows={2} value={role} onChange={(e) => setRole(e.target.value)} />
          </Field>
          <Field label={$t("workspace.flows-agent-definition.model")} hint={modelBad ? undefined : withLearnMore($t("workspace.flows-agent-definition.modelHelp"), "flows")}>
            <CompletingInput
              source={fieldCompletions(path, "model", vocab).map(item => ({ label: item.label, hint: item.hint }))}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={declared ? $t("workspace.flows-agent-definition.keepsModel", { model: declared }) : $t("workspace.flows-agent-definition.inheritedModel")}
              aria-label={$t("workspace.flows-agent-definition.model")}
              aria-invalid={modelBad}
              className={`font-mono ${modelBad ? "border-danger" : ""}`}
              dir="ltr"
            />
          </Field>
          {modelBad && (
            <p role="alert" className="-mt-3 text-[13px] leading-[18px] text-danger">
              {$t("workspace.flows-agent-definition.modelInvalid")}
            </p>
          )}
          <p className="-mt-3 text-sm">
            <Link className="text-info hover:underline" href={`/dashboard/${workspace}/agents/${encodeURIComponent(agent.name)}${q}`}>
              {$t("workspace.flows-agent-definition.openAgent")}
            </Link>
          </p>
          {pick($t("workspace.flows-agent-definition.tools"), availableTools.length ? availableTools : toolChoices, tools, setTools)}
          {pick($t("workspace.flows-agent-definition.skills"), fieldCompletions(path, "skills", vocab, { list: true }).map(item => item.label), skills ?? [], setSkills,
            skills === null ? $t("workspace.flows-agent-definition.inheritedSkills") : undefined)}
          {pick($t("workspace.flows-agent-definition.subagents"), others, subagents, setSubagents, $t("workspace.flows-agent-definition.subagentsHelp"))}
          {pick($t("workspace.flows-agent-definition.consults"), others, consults, setConsults, $t("workspace.flows-agent-definition.consultsHelp"))}
          {error && (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button type="button" disabled={busy} onClick={() => onOpenChange(false)} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              {$t("workspace.flows-agent-definition.cancel")}
            </button>
            <button type="button" disabled={busy || !changes.length || modelBad} onClick={() => void save()} className={buttonVariants({ variant: "primary", size: "sm" })}>
              {busy ? $t("workspace.flows-agent-definition.saving") : $t("workspace.flows-agent-definition.save")}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
