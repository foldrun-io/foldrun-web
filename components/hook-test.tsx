"use client";

// Test one hook on one event: what a step would hear back. On an install
// that isolates runs the server refuses and says where to test instead —
// a hook is the customer's code and only runs inside a step's sandbox there.
// A webhook.before hook is tested everywhere: it runs in a sandboxed engine, and
// its answer is what the sender would hear (refused, a reply, a run or not).

import { $t, brandWords } from "@/i18n";
import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@foldrun/ui/react/button";
import { Textarea } from "@foldrun/ui/react/input";
import { Callout } from "@foldrun/ui/react/page";
import { CopyBlock } from "@foldrun/ui/react/copy-block";

interface Answer {
  ok: boolean;
  decision?: "allow" | "deny";
  reason?: string;
  input?: Record<string, unknown> | string;
  context?: string;
  /** A webhook.before hook's answer (on: webhook.before). */
  start?: boolean;
  refuse?: { status?: number; hook?: string; reason: string };
  /** A run.before hook's answer (on: run.before): allowed, else refuse names the hook and why. */
  allow?: boolean;
  respond?: { status: number; headers: Record<string, string>; body: string };
  logs?: string[];
  reply?: string;
  /** A memory.before hook's rewrite: what is saved instead. */
  content?: string;
  note?: string;
  failure?: string;
  ms: number;
}

type Result =
  | { kind: "answer"; answer: Answer }
  | { kind: "refused"; summary: string; detail: string }
  | { kind: "error"; message: string };

export function HookTest({
  workspace,
  tenant,
  hook,
  sample,
  initiallyOpen = false,
  testable = true,
}: {
  workspace: string;
  tenant: string;
  hook: string;
  sample: string;
  /** Open with the event box showing — where the test has a pane of its own. */
  initiallyOpen?: boolean;
  /** Whether this server can run the hook (server/hooks.ts hookTestableHere).
   *  False: how to test it is said, and no button that would refuse. */
  testable?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [event, setEvent] = useState(sample);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const run = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(event);
    } catch {
      setResult({ kind: "error", message: $t("components.hook-test.theEventIsNotJson") });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/v1/projects/${encodeURIComponent(workspace)}/hooks/${encodeURIComponent(hook)}/test`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant, "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ event: parsed }),
      });
      const data = await res.json();
      if (!res.ok) setResult({ kind: "error", message: data.error ?? `${res.status}` });
      else if (data.testable === false) setResult({ kind: "refused", summary: data.summary, detail: data.detail });
      else setResult({ kind: "answer", answer: data as Answer });
    } catch (err) {
      setResult({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-fg-muted hover:text-fg">
        {testable ? $t("components.hook-test.test") : $t("components.hook-test.howToTest")}
      </button>
    );
  }
  if (!testable) {
    const { cli } = brandWords();
    return (
      <div className={initiallyOpen ? "space-y-3 text-sm text-fg-muted" : "mt-2 space-y-2 text-start text-xs text-fg-muted"}>
        <p>{$t("components.hook-test.elsewhere")}</p>
        <CopyBlock
          items={[
            { label: $t("components.hook-test.onYourComputer"), value: `${cli} hook test ${hook}` },
            { label: $t("components.hook-test.withATestRun"), value: `${cli} invoke <flow> --to ${workspace} --test --wait` },
          ]}
        />
        {!initiallyOpen && (
          <button type="button" onClick={() => setOpen(false)} className="hover:text-fg">
            {$t("components.hook-test.close")}
          </button>
        )}
      </div>
    );
  }
  const a = result?.kind === "answer" ? result.answer : null;
  const startHook = a?.allow !== undefined;
  const door = !startHook && (a?.start !== undefined || a?.refuse !== undefined || a?.respond !== undefined);
  return (
    <div className={initiallyOpen ? "space-y-3" : "mt-2 space-y-2"}>
      <Textarea
        value={event}
        onChange={(e) => setEvent(e.target.value)}
        rows={initiallyOpen ? 8 : 4}
        spellCheck={false}
        aria-label={$t("components.hook-test.eventFor", { hook: String(hook) })}
        className="font-mono text-xs"
      />
      <div className="flex items-center gap-2">
        <Button variant={initiallyOpen ? "primary" : "secondary"} size={initiallyOpen ? "md" : "sm"} onClick={run} disabled={busy}>
          {initiallyOpen && <Play />} {busy ? $t("components.hook-test.running") : $t("components.hook-test.runIt")}
        </Button>
        {!initiallyOpen && (
          <button type="button" onClick={() => { setOpen(false); setResult(null); }} className="text-xs text-fg-muted hover:text-fg">
            {$t("components.hook-test.close")}
          </button>
        )}
      </div>
      {result?.kind === "error" && <p className="text-xs text-danger">{result.message}</p>}
      {result?.kind === "refused" && (
        <div className="rounded-md border border-line bg-sunken p-2 text-xs text-fg-secondary">
          <p className="font-medium">{result.summary}</p>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-xs text-fg-muted">{result.detail}</pre>
        </div>
      )}
      {a && (
        <Callout tone={!a.ok ? "danger" : a.decision === "deny" ? "warning" : "neutral"} className="p-2 text-xs">
          <p className="font-medium">
            {!a.ok
              ? $t("components.hook-test.failedWith", { failure: a.failure ?? "" })
              : startHook
                ? a.allow
                  ? $t("components.hook-test.startAllowed")
                  : $t("components.hook-test.startRefused", { hook: a.refuse?.hook ?? String(hook), reason: a.refuse?.reason ?? "" })
              : door
                ? a.refuse
                  ? $t("components.hook-test.refused", { status: String(a.refuse.status ?? ""), reason: a.refuse.reason })
                  : $t("components.hook-test.startsRun", { start: a.start ? "yes" : "no" })
                : $t("components.hook-test.decision", { decision: a.decision === "deny" || a.decision === "allow" ? a.decision : "ok" })}
            <span className="ms-2 font-normal text-fg-muted">{$t("components.hook-test.ms", { ms: a.ms })}</span>
          </p>
          {a.reason && <p>{$t("components.hook-test.reason", { reason: a.reason })}</p>}
          {a.input !== undefined && <p className="break-all font-mono">{$t("components.hook-test.input", { stringify: typeof a.input === "string" ? a.input : JSON.stringify(a.input) })}</p>}
          {a.respond && (
            <div>
              <p>{$t("components.hook-test.answers", { status: String(a.respond.status), type: a.respond.headers["content-type"] ?? "" })}</p>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-fg-muted">{a.respond.body}</pre>
            </div>
          )}
          {a.logs && a.logs.length > 0 && <pre className="whitespace-pre-wrap break-all font-mono text-xs text-fg-muted">{a.logs.join("\n")}</pre>}
          {a.context && <p>{$t("components.hook-test.context", { context: a.context })}</p>}
          {a.reply !== undefined && <p>{$t("components.hook-test.reply", { reply: a.reply })}</p>}
          {a.content !== undefined && (
            <div>
              <p>{$t("components.hook-test.savesInstead")}</p>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-fg-muted">{a.content}</pre>
            </div>
          )}
          {a.note && <p>{$t("components.hook-test.note", { note: a.note })}</p>}
        </Callout>
      )}
    </div>
  );
}
