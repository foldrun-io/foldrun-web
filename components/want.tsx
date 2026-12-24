"use client";

// "What do you want done?": the first screen of an organization with nothing
// in it, on the welcome page and on the empty home page. A ready-made job is
// one press away, and one box takes anything else: Start gives it to the
// assistant, which makes the project by itself (nobody has to know what one is
// before the first result), and a quieter button copies it as a prompt for the
// person's own coding agent. The ways that need a developer wait behind one link.

import { $t } from "@/i18n";
import { useState } from "react";
import { ArrowRight, MessageSquareText, Newspaper, Terminal } from "lucide-react";
import Link from "@foldrun/ui/react/link";
import { Button, buttonVariants } from "@foldrun/ui/react/button";
import { Textarea } from "@foldrun/ui/react/input";
import { Callout, Card, IconBox } from "@foldrun/ui/react/page";
import { useMayPrompt, usePromptCopy } from "@/components/agent-prompt";
import { WANT_MAX } from "@/components/agent-prompt-model";
import { askNow, openStarter } from "@/components/assistant-model";
import { refusalOf, type Refusal } from "@/components/refusal-model";
import { useCan } from "@/components/role";
import { useRunSupply } from "@/components/run-supply";
import { useTypedEarly } from "@/components/use-typed-early";

export function Want({ tenant, hasProjects, heading = true }: { tenant: string; hasProjects: boolean; /** The welcome page's own header already asks the question. */ heading?: boolean }) {
  const mayWrite = useCan("project:write");
  const mayCreate = useCan("project:manage");
  const supply = useRunSupply();
  const [text, setText] = useState("");
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const mayPrompt = useMayPrompt();
  const prompt = usePromptCopy({ want: text });

  const box = useTypedEarly((v) => setText((t) => t || v));

  const ask = () => {
    const words = text.trim();
    if (!words) return;
    // Nothing could answer: said here, with the words still in the box.
    if (supply) return setRefusal(refusalOf({ status: 402, tenant, supply }));
    askNow(words);
    setText("");
  };

  return (
    <section aria-label={$t("first-result.want.title")} className="space-y-6">
      {heading && (
        <div className="space-y-1">
          <h2 className="text-2xl font-semibold tracking-tight text-fg">{$t("first-result.want.title")}</h2>
          <p className="text-fg-muted">{$t("first-result.want.about")}</p>
        </div>
      )}
      {!mayWrite || (!hasProjects && !mayCreate) ? (
        <Callout>{$t("first-result.want.noRights")}</Callout>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col gap-4 p-5">
              <div className="flex items-start gap-3">
                <IconBox>
                  <Newspaper />
                </IconBox>
                <div className="min-w-0 space-y-1">
                  <h3 className="font-medium text-fg">{$t("first-result.want.news")}</h3>
                  <p className="text-sm text-fg-muted">{$t("first-result.want.newsAbout")}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button data-walk="news" variant="primary" size="md" onClick={() => openStarter(mayCreate ? "new" : "here")}>
                  {$t("first-result.want.newsOpen")}
                </Button>
                <span className="text-xs text-fg-muted">{$t("first-result.want.newsHint")}</span>
              </div>
            </Card>
            <Card className="p-5">
              <form
                className="flex h-full flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  ask();
                }}
              >
                <div className="flex items-start gap-3">
                  <IconBox>
                    <MessageSquareText />
                  </IconBox>
                  <div className="min-w-0 space-y-1">
                    <h3 className="font-medium text-fg">{$t("first-result.want.own")}</h3>
                    <p className="text-sm text-fg-muted">{$t("first-result.want.ownAbout")}</p>
                  </div>
                </div>
                <Textarea
                  ref={box}
                  dir="auto"
                  rows={3}
                  maxLength={WANT_MAX}
                  aria-label={$t("first-result.want.own")}
                  placeholder={$t("first-result.want.placeholder")}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      ask();
                    }
                  }}
                  className="w-full resize-none"
                />
                {refusal && (
                  <Callout
                    size="sm"
                    tone="danger"
                    role="alert"
                    actions={
                      refusal.fix && (
                        <Link href={refusal.fix.href} className={buttonVariants({ size: "xs" })}>
                          {refusal.fix.label}
                        </Link>
                      )
                    }
                  >
                    {refusal.text}
                  </Callout>
                )}
                <div className="mt-auto space-y-3" data-agent-prompt={mayPrompt || undefined}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="submit" variant="primary" size="md" disabled={!text.trim()}>
                      {$t("first-result.want.start")}
                    </Button>
                    {mayPrompt && prompt.button($t("agent-prompt.card.copyTyped"), "ghost", "md")}
                  </div>
                  {mayPrompt && (
                    <>
                      <p className="text-xs text-fg-muted">{$t("agent-prompt.card.who")}</p>
                      <div className="-ms-2">{prompt.see}</div>
                      {prompt.below}
                    </>
                  )}
                </div>
              </form>
            </Card>
          </div>
          <Link href={`/dashboard/welcome?step=start${tenant !== "default" ? `&tenant=${encodeURIComponent(tenant)}` : ""}`} className="group inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-secondary">
            <Terminal className="size-4 text-fg-muted" aria-hidden />
            <span className="font-medium group-hover:underline group-hover:underline-offset-2">{$t("first-result.want.developers")}</span>
            <span className="text-fg-muted">{$t("first-result.want.developersHint")}</span>
            <ArrowRight className="size-3.5 text-fg-muted max-sm:hidden rtl:rotate-180" aria-hidden />
          </Link>
        </>
      )}
    </section>
  );
}
