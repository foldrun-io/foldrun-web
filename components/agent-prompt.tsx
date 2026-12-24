"use client";

// "Build it with your own coding agent": one prompt to copy, the same on the
// first screen (beside its box), in the New project dialog and on a project
// with no flow yet (one line each).

import { $t } from "@/i18n";
import { useState } from "react";
import { Bot, Check, Copy } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Callout } from "@foldrun/ui/react/page";
import { agentPrompt } from "@/components/agent-prompt-model";
import { useCan } from "@/components/role";
import { useResolvedTimeZone } from "@/components/viewer-time";

interface Facts {
  /** The project's name, when it is known. */
  project?: string;
  /** The project is there already; otherwise the prompt makes it. */
  exists?: boolean;
  /** Names the organization's projects have: a new one cannot take them. */
  names?: string[];
  /** What was typed in the box beside it. */
  want?: string;
}

/** Whether this person may do what the prompt tells their agent to. */
export function useMayPrompt(exists = false): boolean {
  const mayWrite = useCan("project:write");
  const mayCreate = useCan("project:manage");
  return mayWrite && (exists || mayCreate);
}

/** The copy button, "See the prompt", and what they show under them. */
export function usePromptCopy({ project, exists = false, names = [], want }: Facts) {
  const zone = useResolvedTimeZone();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "copied" | "refused">("idle");

  // Made in the browser, when it is asked for: the address is this page's own.
  // A name that is taken is left out, so the coding agent asks for another.
  const taken = exists ? undefined : names.find((n) => n === project?.trim());
  const text = () => agentPrompt({ app: window.location.origin, project: taken ? undefined : project, exists, want, zone });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setState("copied");
      setTimeout(() => setState((s) => (s === "copied" ? "idle" : s)), 2000);
    } catch {
      setState("refused");
      setOpen(true);
    }
  };

  return {
    button: (label: string, variant: "secondary" | "ghost", size: "xs" | "md") => (
      <Button type="button" variant={variant} size={size} onClick={() => void copy()} aria-live="polite">
        {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
        {state === "copied" ? $t("agent-prompt.card.copied") : label}
      </Button>
    ),
    see: (
      <Button type="button" variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? $t("agent-prompt.card.hide") : $t("agent-prompt.card.show")}
      </Button>
    ),
    below: (
      <>
        {taken && (
          <Callout size="sm" tone="warning" role="status">
            {$t("agent-prompt.card.taken", { name: taken })}
          </Callout>
        )}
        {state === "refused" && (
          <Callout size="sm" tone="danger" role="alert">
            {$t("agent-prompt.card.noCopy")}
          </Callout>
        )}
        {open && (
          // Words, not code: a <pre> is always left to right on a Persian page.
          <div data-prompt-text dir="auto" tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-sunken p-3 text-[13px] leading-relaxed text-fg">
            {text()}
          </div>
        )}
      </>
    ),
  };
}

/** The prompt in one line: what it is, see it, copy it. */
export function AgentPrompt({ project, exists = false, names }: Omit<Facts, "want">) {
  const may = useMayPrompt(exists);
  const prompt = usePromptCopy({ project, exists, names });
  return (
    <div data-agent-prompt className="space-y-3">
      <div className="flex flex-wrap items-center gap-1">
        <span className="me-auto flex items-center gap-2 text-[13px] text-fg-secondary">
          <Bot className="size-4 shrink-0 text-fg-muted" aria-hidden />
          {$t("agent-prompt.card.title")}
        </span>
        {may && (
          <span className="flex flex-wrap items-center gap-1">
            {prompt.see}
            {prompt.button($t("agent-prompt.card.copy"), "secondary", "xs")}
          </span>
        )}
      </div>
      {may ? prompt.below : <Callout size="sm">{exists ? $t("agent-prompt.card.offHere") : $t("agent-prompt.card.offNew")}</Callout>}
    </div>
  );
}
