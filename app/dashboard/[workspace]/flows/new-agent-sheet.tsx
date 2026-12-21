"use client";

import { localizedModel } from "@/components/model-key-status";
import { Callout } from "@foldrun/ui/react/page";

// "New agent": create an agent and put it in the flow in one go. Two
// writes — the agent's own file (agents/<name>/agent.md, with its role,
// model and tools), then the line in this flow — each done once: a retry
// after a failure redoes only what has not succeeded, and the draft stays
// until both have. A name that already exists offers that agent instead.

import { $t } from "@/i18n";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Field } from "@foldrun/ui/react/page";
import { Input, Textarea } from "@foldrun/ui/react/input";
import { Select } from "@foldrun/ui/react/select";
import { MultiSelect } from "@foldrun/ui/react/multi-select";
import { SmartTextarea, useVocabulary } from "@/components/smart-textarea";
import { fieldCompletions } from "@/lib/completions";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@foldrun/ui/react/dialog";
import { agentSlug } from "@/components/flow-spine-model";


export interface NewAgentSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: string;
  tenant: string;
  /** "After 2 · writer": where it goes. */
  place: string;
  agents: string[];
  /** The model a new agent runs on when none is picked: the flow's, else the project's. */
  inherited: string | null;
  toolChoices: readonly string[];
  /** Return the agent to a pattern draft with no flow instruction. */
  definitionOnly?: boolean;
  /** Use the agent in the caller; resolves true once the caller accepts it. */
  insert: (name: string, instruction: string) => Promise<boolean>;
}

type Done = { created: string | null; tools: string[]; templateWrite: boolean };
// A new agent's file starts from the template, which names a model and grants
// `write`: the sheet writes exactly what it shows, so both are set or taken away.
const TEMPLATE_TOOLS = ["write"];

export function NewAgentSheet({ open, onOpenChange, workspace, tenant, place, agents, inherited, toolChoices, definitionOnly = false, insert }: NewAgentSheetProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  // What it runs on, written into its file: the flow's (or project's) model to begin with.
  const vocab = useVocabulary(open ? workspace : undefined, tenant);
  const path = "agents/new/agent.md";
  const firstModel = inherited ?? "";
  const availableTools = fieldCompletions(path, "tools", vocab, { list: true }).map(item => item.label);
  const [model, setModel] = useState(firstModel);
  const hints = new Map(vocab.models?.map(m => [m.id, localizedModel(m).hint]));
  const models = [...new Set([model, firstModel, ...hints.keys()])].filter(Boolean);
  const [tools, setTools] = useState<string[]>([]);
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What has already been written, so Retry does only the rest.
  const done = useRef<Done>({ created: null, tools: [], templateWrite: true });
  // The same name, for what the sheet draws.
  const [created, setCreated] = useState<string | null>(null);
  const slug = agentSlug(name);
  const exists = !!slug && agents.includes(slug) && created !== slug;
  const headers = { "content-type": "application/json", "x-foldrun-organization": tenant };

  const reset = () => {
    setName("");
    setRole("");
    setModel(firstModel);
    setTools([]);
    setInstruction("");
    setError(null);
    done.current = { created: null, tools: [], templateWrite: true };
    setCreated(null);
  };

  const finish = async (agent: string) => {
    if (!(await insert(agent, instruction.trim()))) {
      setError($t("workspace.flows-new-agent.insertFailed", { agent }));
      return;
    }
    reset();
    onOpenChange(false);
  };

  const create = async () => {
    if (!slug) return setError($t("workspace.flows-new-agent.nameNeeded"));
    if (!role.trim()) return setError($t("workspace.flows-new-agent.roleNeeded"));
    setBusy(true);
    setError(null);
    try {
      if (done.current.created !== slug) {
        // The same route CreateForm uses: the server writes the agent's
        // file from these fields, as `foldrun init` would.
        const fields = { name: slug, description: role.trim(), model };
        const res = await fetch(`/v1/projects/${workspace}/agents`, { method: "POST", headers, body: JSON.stringify(fields) });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? String(res.status));
        done.current = { created: slug, tools: [], templateWrite: true };
        setCreated(slug);
      }
      for (const t of tools) {
        if (done.current.tools.includes(t)) continue;
        const res = await fetch(`/v1/projects/${workspace}/agents/${slug}`, { method: "PATCH", headers, body: JSON.stringify({ list: { key: "tools", name: t, action: "add" } }) });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? String(res.status));
        done.current.tools.push(t);
      }
      for (const t of TEMPLATE_TOOLS) {
        if (tools.includes(t) || !done.current.templateWrite) continue;
        const res = await fetch(`/v1/projects/${workspace}/agents/${slug}`, { method: "PATCH", headers, body: JSON.stringify({ list: { key: "tools", name: t, action: "remove" } }) });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? String(res.status));
        done.current.templateWrite = false;
      }
      await finish(slug);
    } catch (err) {
      setError($t("workspace.flows-new-agent.createFailed", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <SheetContent side="end" hideClose={definitionOnly} className="w-[min(30rem,100vw)] overflow-y-auto p-6">
        {definitionOnly && <SheetClose asChild>
          <Button variant="ghost" size="xs" disabled={busy} aria-label={$t("workspace.flows-new-agent.cancel")} className="absolute end-3 top-3">
            <X aria-hidden className="size-4" />
          </Button>
        </SheetClose>}
        <SheetTitle className="text-base font-semibold">{$t("workspace.flows-new-agent.title")}</SheetTitle>
        <SheetDescription>{place}</SheetDescription>
        <form
          className="mt-5 space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <section className="space-y-4" aria-labelledby="new-agent-definition">
            <h3 id="new-agent-definition" className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-new-agent.definition")}</h3>
            <Field
              label={$t("workspace.flows-new-agent.name")}
              hint={slug ? <span className="font-mono" dir="ltr">{`agents/${slug}/agent.md`}</span> : $t("workspace.flows-new-agent.nameHelp")}
            >
              <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="researcher" dir="ltr" />
            </Field>
            {exists && (
              <Callout
                role="status"
                tone="warning"
                size="sm"
                actions={
                  <button type="button" disabled={busy} onClick={() => void finish(slug)} className={buttonVariants({ variant: "secondary", size: "xs" })}>
                    {$t("workspace.flows-new-agent.useExisting")}
                  </button>
                }
              >
                {$t("workspace.flows-new-agent.exists", { agent: slug })}
              </Callout>
            )}
            <Field label={$t("workspace.flows-new-agent.role")} hint={$t("workspace.flows-new-agent.roleHelp")}>
              <Textarea rows={2} value={role} onChange={(e) => setRole(e.target.value)} placeholder={$t("workspace.flows-new-agent.rolePlaceholder")} />
            </Field>
            <Field label={$t("workspace.flows-new-agent.model")}>
              <Select className="w-full" searchable value={model} onChange={(e) => setModel(e.target.value)} size="sm">
                <option value="">{$t("workspace.flows-agent-definition.inheritedModel")}</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {[m, hints.get(m)].filter(Boolean).join(" · ")}
                  </option>
                ))}
              </Select>
            </Field>
            <Field htmlFor="new-agent-tools" label={$t("workspace.flows-new-agent.tools")}>
              <MultiSelect id="new-agent-tools"
                label={$t("workspace.flows-new-agent.tools")}
                options={availableTools.length ? availableTools : toolChoices}
                value={tools}
                onChange={setTools}
                removeLabel={name => $t("settings.webhook-subscriptions.removeChoice", { name })}
              />
            </Field>
          </section>
          {!definitionOnly && <section className="space-y-4" aria-labelledby="new-agent-here">
            <h3 id="new-agent-here" className="text-[13px] leading-[18px] font-medium text-fg-muted">{$t("workspace.flows-new-agent.inThisFlow")}</h3>
            <Field label={$t("workspace.flows-new-agent.instruction")}>
              <SmartTextarea vocabulary={vocab} tenant={tenant} path={path} rows={3} value={instruction} onChange={setInstruction}
                placeholder={$t("workspace.flows-new-agent.instructionPlaceholder")} />
            </Field>
          </section>}
          {error && (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <button type="button" disabled={busy} onClick={() => onOpenChange(false)} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              {$t("workspace.flows-new-agent.cancel")}
            </button>
            <button type="submit" disabled={busy || exists} className={buttonVariants({ variant: "primary", size: "sm" })}>
              {busy ? $t("workspace.flows-new-agent.creating") : error && created ? $t("workspace.flows-new-agent.retry") : definitionOnly ? $t("workspace.flows-new-agent.createOnly") : $t("workspace.flows-new-agent.create")}
            </button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
