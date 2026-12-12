"use client";

// An entity's own editor on its own page (an agent's Edit tab, a flow's, the
// project's AGENTS.md on Settings): the shared InlineEditor, and while it
// holds unsaved changes any link on the page asks before leaving. Tab and
// sidebar links are soft navigations, which beforeunload never sees, so the
// click is caught here, as the Files editor's tree does (editor-shell.tsx).

import { useEffect, useState, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { $t } from "@/i18n";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { InlineEditor, draftKeyFor } from "@/components/inline-editor";

export function GuardedEditor(props: Omit<ComponentProps<typeof InlineEditor>, "onDirtyChange">) {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const [confirm, confirmDialog] = useConfirm();

  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a");
      const href = a?.getAttribute("href");
      // A download (an Export .zip) does not leave the page.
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
        // Leaving on purpose drops the kept text (Back and Forward keep it).
        try {
          sessionStorage.removeItem(draftKeyFor({ tenant: props.tenant, workspace: props.workspace, libraryKind: props.libraryKind, accountFile: props.accountFile, path: props.path }));
        } catch {
          /* nothing kept */
        }
        router.push(href);
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, confirm, router, props.tenant, props.workspace, props.libraryKind, props.accountFile, props.path]);

  // Back and Forward are left to the browser (undoing them scrambles
  // history, Codex): the editor keeps the unsaved text and gives it back
  // when the page opens again (keepDraft).

  return (
    <>
      {confirmDialog}
      <InlineEditor key={draftKeyFor({ tenant: props.tenant, workspace: props.workspace, libraryKind: props.libraryKind, accountFile: props.accountFile, path: props.path })} keepDraft {...props} onDirtyChange={setDirty} />
    </>
  );
}
