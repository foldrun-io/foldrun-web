"use client";

// An entity's own editor on its own page (an agent's Edit tab, a flow's, the
// project's AGENTS.md on Settings): the shared InlineEditor, and while it
// holds unsaved changes any link on the page asks before leaving. Tab and
// sidebar links are soft navigations, which beforeunload never sees, so the
// click is caught here, as the Files editor's tree does (editor-shell.tsx).

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { $t } from "@/i18n";
import { useConfirm } from "@foldrun/ui/react/confirm";
import { InlineEditor } from "@/components/inline-editor";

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
      }).then((ok) => {
        if (ok) router.push(href);
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, confirm, router]);

  // Back and Forward are history steps inside the page, which neither the
  // click above nor beforeunload sees: undone, asked, and only "Leave" goes
  // on (as the asset browser does).
  const here = useRef<string | null>(null);
  useEffect(() => {
    if (!dirty) return;
    here.current = `${window.location.pathname}${window.location.search}`;
    const onPop = () => {
      const was = here.current;
      if (!was || `${window.location.pathname}${window.location.search}` === was) return;
      const target = `${window.location.pathname}${window.location.search}`;
      window.history.pushState(null, "", was);
      void confirm({
        title: $t("components.editor-shell.leaveWithoutSaving"),
        body: $t("components.editor-shell.thisFileHasUnsavedChangesThey"),
        confirmLabel: $t("components.editor-shell.leave"),
      }).then((ok) => {
        if (ok) router.push(target);
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [dirty, confirm, router]);

  return (
    <>
      {confirmDialog}
      <InlineEditor {...props} onDirtyChange={setDirty} />
    </>
  );
}
