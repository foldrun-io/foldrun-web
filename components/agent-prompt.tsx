"use client";

// "Build it with your own coding agent": one prompt to copy, the same on the
// first screen, in the New project dialog and on a project with no flow yet.

import { $t } from "@/i18n";
import { useId, useState } from "react";
import { Bot, Check, Copy } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Disclosure } from "@foldrun/ui/react/disclosure";
import { Textarea, labelClass } from "@foldrun/ui/react/input";
import { Callout, Card, IconBox } from "@foldrun/ui/react/page";
import { agentPrompt, WANT_MAX } from "@/components/agent-prompt-model";
import { useCan } from "@/components/role";
import { useTypedEarly } from "@/components/use-typed-early";

export function AgentPrompt({
  project,
  exists = false,
  names = [],
  className = "",
}: {
  /** The project's name, when it is known. */
  project?: string;
  /** The project is there already; otherwise the prompt makes it. */
  exists?: boolean;
  /** Names the organization's projects have: a new one cannot take them. */
  names?: string[];
  className?: string;
}) {
  const mayWrite = useCan("project:write");
  const mayCreate = useCan("project:manage");
  const off = !mayWrite || (!exists && !mayCreate);
  const [want, setWant] = useState("");
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "copied" | "refused">("idle");
  const id = useId();
  const box = useTypedEarly((v) => setWant((t) => t || v));

  // Made in the browser, when it is asked for: the address is this page's own.
  // A name that is taken is left out, so the coding agent asks for another.
  const taken = exists ? undefined : names.find((n) => n === project?.trim());
  const text = () => agentPrompt({ app: window.location.origin, project: taken ? undefined : project, exists, want });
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

  return (
    <Card data-agent-prompt className={`flex flex-col gap-4 p-5 ${className}`}>
      <div className="flex items-start gap-3">
        <IconBox>
          <Bot />
        </IconBox>
        <div className="min-w-0 space-y-1">
          <h3 className="font-medium text-fg">{$t("agent-prompt.card.title")}</h3>
          <p className="text-sm text-fg-muted">{$t("agent-prompt.card.about")}</p>
        </div>
      </div>
      {off ? (
        <Callout size="sm">{exists ? $t("agent-prompt.card.offHere") : $t("agent-prompt.card.offNew")}</Callout>
      ) : (
        <>
          <div>
            <label htmlFor={id} className={labelClass}>
              {$t("agent-prompt.card.want")}
            </label>
            <Textarea
              id={id}
              ref={box}
              dir="auto"
              rows={2}
              maxLength={WANT_MAX}
              placeholder={$t("agent-prompt.card.placeholder")}
              value={want}
              onChange={(e) => {
                setWant(e.target.value);
                setState("idle");
              }}
              className="mt-1.5 w-full resize-none"
            />
          </div>
          {taken && (
            <Callout size="sm" tone="warning" role="status">
              {$t("agent-prompt.card.taken", { name: taken })}
            </Callout>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="secondary" size="md" onClick={() => void copy()} aria-live="polite">
              {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
              {state === "copied" ? $t("agent-prompt.card.copied") : $t("agent-prompt.card.copy")}
            </Button>
            <span className="text-xs text-fg-muted">{$t("agent-prompt.card.private")}</span>
          </div>
          {state === "refused" && (
            <Callout size="sm" tone="danger" role="alert">
              {$t("agent-prompt.card.noCopy")}
            </Callout>
          )}
          <Disclosure open={open} onOpenChange={setOpen} summary={$t("agent-prompt.card.show")} summaryClassName="text-sm text-fg-muted hover:text-fg">
            {open && (
              // Words, not code: a <pre> is always left to right on a Persian page.
              <div data-prompt-text dir="auto" tabIndex={0} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-sunken p-3 text-[13px] leading-relaxed text-fg">
                {text()}
              </div>
            )}
          </Disclosure>
        </>
      )}
    </Card>
  );
}
