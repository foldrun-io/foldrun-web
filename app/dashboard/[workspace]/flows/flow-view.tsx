"use client";

// One page for a flow, no tabs (owner, 13 Dec 2026: "NO TABS anywhere"):
// the canvas is the page; the file opens in place under "Edit flows/x.md";
// a narrow screen, where a left-to-right drawing has no room, gets the same
// flow as a list instead — chosen by the width, never a switch to find.

import { $t } from "@/i18n";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { FileCode2 } from "lucide-react";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Tooltip } from "@foldrun/ui/react/tooltip";

const NARROW = "(max-width: 767px)";

function subscribe(cb: () => void) {
  const m = window.matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}

export function FlowView({
  canvas,
  list,
  file,
  fileName,
  toolbar,
  startEditing,
  version = "",
}: {
  canvas: ReactNode;
  list: ReactNode;
  /** The flow file's editor, opened in place. */
  file: ReactNode;
  /** "weekly.md": what the button names, so it reads as a file to open. */
  fileName: string;
  toolbar?: ReactNode;
  /** An old Edit-tab link (`?tab=edit`) opens the file. */
  startEditing?: boolean;
  /** The file's text as the page last read it: a closed editor reopens on
   *  this, never on text an edit on the canvas has since replaced. */
  version?: string;
}) {
  // null on the server and the first client render: nothing is drawn until
  // the width is known, so neither view flashes in place of the other.
  const narrow = useSyncExternalStore<boolean | null>(subscribe, () => window.matchMedia(NARROW).matches, () => null);
  const [editing, setEditing] = useState(!!startEditing);
  // Once opened the editor stays mounted (hidden when closed): closing it
  // never drops unsaved text, and neither does the width changing. Reopened
  // after the file changed elsewhere, it starts again from the new text.
  const [opened, setOpened] = useState(!!startEditing);
  const [editorKey, setEditorKey] = useState(version);
  if (editing && !opened) setOpened(true);
  const toggle = () => {
    if (!editing && editorKey !== version) setEditorKey(version);
    setEditing((e) => !e);
  };
  // Each view mounts when first shown and then stays (hidden at the other
  // width): crossing the breakpoint never drops a rules draft.
  const [seen, setSeen] = useState<{ canvas: boolean; list: boolean }>({ canvas: false, list: false });
  if (narrow !== null && !seen[narrow ? "list" : "canvas"]) setSeen((v) => ({ ...v, [narrow ? "list" : "canvas"]: true }));
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tooltip
          label={
            editing
              ? $t("workspace.flows-flow-canvas.closeFlows", { file: fileName })
              : $t("workspace.flows-flow-canvas.editFlowsHereFrontmatterAgentsThe", { file: fileName })
          }
        >
          <button type="button" onClick={toggle} aria-expanded={editing} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            <FileCode2 aria-hidden />
            {editing ? $t("workspace.flows-flow-canvas.close") : $t("workspace.flows-flow-canvas.edit")}{" "}
            <span className="font-mono">{$t("workspace.flows-flow-canvas.flows", { file: fileName })}</span>
          </button>
        </Tooltip>
        {toolbar && <div className="ms-auto flex flex-wrap items-center gap-2">{toolbar}</div>}
      </div>
      {opened && (
        <div key={editorKey} hidden={!editing} className="mb-4">
          {file}
        </div>
      )}
      {narrow === null && <div className="h-[300px]" />}
      {seen.canvas && <div hidden={narrow !== false}>{canvas}</div>}
      {seen.list && <div hidden={narrow !== true}>{list}</div>}
    </div>
  );
}
