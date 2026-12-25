"use client";

// Text mode: the flow file itself, in the code editor — the flow grammar
// highlighted, line numbers, `foldrun check`'s findings on their lines.
// Saved through the same checked write as every file (refused, nothing
// written, when the file would not check out, or changed since it was
// read), and recorded in the builder's undo, so Visual and Text share one
// history.

import { $t } from "@/i18n";
import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { buttonVariants } from "@foldrun/ui/react/button";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { CodeEditor } from "@/components/code-editor";
import { useCan } from "@/components/role";
import { useVocabulary } from "@/components/smart-textarea";
import { fieldCompletions } from "@/lib/completions";
import { approvalDraft } from "@/components/flow-approvers";
import { Email } from "@/components/email";
import { Field } from "@foldrun/ui/react/page";
import { MultiSelect } from "@foldrun/ui/react/multi-select";

export function FlowText({
  workspace,
  tenant,
  file,
  base,
  baseSha,
  draft,
  onDraft,
  diagnostics,
  goToLine,
  onCursorLine,
  onSaved,
}: {
  workspace: string;
  tenant: string;
  /** "weekly.md", under flows/. */
  file: string;
  /** The file the draft was started from, and its sha256 (from the server:
   *  no Web Crypto needed, so plain-HTTP installs save too). */
  base: string;
  baseSha: string;
  /** The text being edited: held by the builder, so switching modes keeps it. */
  draft: string;
  onDraft: (text: string) => void;
  diagnostics: { line: number; message: string; level: "error" | "warn" }[];
  goToLine: { line: number; nonce: number } | null;
  onCursorLine: (line: number) => void;
  /** The file either side of the save, as the server stored it, with its
   *  sha256 and the text that was sent for it. */
  onSaved: (saved: { before: string; after: string; sha: string; sent: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mayWrite = useCan("project:write");
  const dirty = draft !== base;
  const approverId = useId();
  const vocab = useVocabulary(mayWrite ? workspace : undefined, tenant);
  const approval = mayWrite ? approvalDraft(draft) : null;
  const router = useRouter();
  const [confirm, confirmDialog] = useConfirm();
  // Unsaved text: a link on the page asks first (soft navigations never
  // reach beforeunload), and a reload or a closed tab is warned.
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a");
      const href = a?.getAttribute("href");
      if (!a || !href || a.target === "_blank" || a.hasAttribute("download") || href.startsWith("#")) return;
      e.preventDefault();
      e.stopPropagation();
      void confirm({
        title: $t("components.editor-shell.leaveWithoutSaving"),
        body: $t("components.editor-shell.thisFileHasUnsavedChangesThey"),
        confirmLabel: $t("components.editor-shell.leave"),
        cancelLabel: $t("components.guarded-editor.stay"),
      }).then((ok) => {
        if (!ok) return;
        onDraft(base);
        router.push(href);
      });
    };
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [dirty, confirm, router, base, onDraft]);

  const save = async () => {
    if (!dirty || busy || !mayWrite) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/v1/projects/${workspace}/source`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-foldrun-organization": tenant },
        body: JSON.stringify({ path: `flows/${file}`, content: draft, check: true, ifMatch: baseSha, message: `flows/${file} edited as text` }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; sha256?: string; content?: string };
      if (res.status === 409) throw new Error($t("workspace.flows-text.changedOutside"));
      if (!res.ok) throw new Error(body.error ?? String(res.status));
      onSaved({ before: base, after: body.content ?? draft, sha: body.sha256 ?? baseSha, sent: draft });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {confirmDialog}
      <CodeEditor
        workspace={workspace}
        tenant={tenant}
        path={`flows/${file}`}
        flow
        value={draft}
        onChange={(v) => mayWrite && onDraft(v)}
        readOnly={!mayWrite}
        onSave={() => void save()}
        rows={24}
        diagnostics={diagnostics}
        goToLine={goToLine}
        onCursorLine={onCursorLine}
      />
      {approval && (
        <Field className="mt-3 max-w-md" htmlFor={approverId} label={$t("workspace.flows-text.approvers")} hint={$t("workspace.flows-text.approversHelp")}>
          <MultiSelect
            id={approverId}
            options={fieldCompletions(`flows/${file}`, "approvers", vocab, { list: true }).map(item => item.label)}
            value={approval.values}
            chipLabel={name => <Email value={name} />}
            onChange={names => onDraft(approval.set(names))}
            removeLabel={name => $t("settings.webhook-subscriptions.removeChoice", { name })}
          />
        </Field>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!dirty || busy || !mayWrite} onClick={() => void save()} className={buttonVariants({ variant: "primary", size: "sm" })}>
          {busy ? $t("workspace.flows-text.saving") : $t("workspace.flows-text.save")}
        </button>
        <button
          type="button"
          disabled={!dirty || busy}
          onClick={() => {
            onDraft(base);
            setError(null);
          }}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {$t("workspace.flows-text.discard")}
        </button>
        <span className="text-sm text-fg-muted">{!mayWrite ? $t("components.inline-editor.yourRoleIsViewerSavingNeeds") : dirty ? $t("workspace.flows-text.unsaved") : $t("workspace.flows-text.findingsNote")}</span>
        {error && (
          <p role="alert" className="w-full text-sm font-medium text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
