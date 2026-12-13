"use client";

// Canvas or List — the same flow, two ways to edit it. The canvas is the
// default; the choice is remembered per viewer (this browser), and a phone
// width starts on the list, where a left-to-right canvas has no room.

import { $t } from "@/i18n";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { FileText, ListOrdered, Network } from "lucide-react";
import { Segmented } from "@foldrun/ui/react/segmented";

type View = "canvas" | "list" | "file";
const KEY = "foldrun.flows.view";
const EVENT = "foldrun:flows-view";
// When storage is refused (a private window, blocked site data) the choice
// still holds for this page's life.
let memory: View | null = null;

function read(): View {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "canvas" || v === "list" || v === "file") return v;
  } catch {
    // storage unavailable — fall through to memory and the width rule
  }
  if (memory) return memory;
  return window.matchMedia($t("workspace.flows-flow-view.maxWidth639px")).matches ? "list" : "canvas";
}

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENT, cb);
  };
}

function choose(v: View) {
  memory = v;
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // remembered in memory only
  }
  window.dispatchEvent(new Event(EVENT));
}

export function FlowView({ canvas, list, file, toolbar, start }: { canvas: ReactNode; list: ReactNode; file?: ReactNode; toolbar?: ReactNode; start?: View }) {
  // null on the server and the first client render: the choice lives in the
  // browser, so nothing is drawn until it is known — no flash of the wrong tab.
  const view = useSyncExternalStore<View | null>(subscribe, read, () => null);
  useEffect(() => {
    if (start) choose(start);
  }, [start]);
  // Once opened, the file's editor stays mounted (hidden when another view
  // shows): switching views never drops its unsaved text (Codex, 13 Dec 2026).
  const [fileOpened, setFileOpened] = useState(false);
  if (view === "file" && file && !fileOpened) setFileOpened(true);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          role="tablist"
          label={$t("workspace.flows-flow-view.howToShowThisFlow")}
          value={view ?? ""}
          onChange={(v) => choose(v as View)}
          items={[
            { key: "canvas", label: $t("workspace.flows-flow-view.canvas"), icon: <Network aria-hidden /> },
            { key: "list", label: $t("workspace.flows-flow-view.list"), icon: <ListOrdered aria-hidden /> },
            ...(file ? [{ key: "file", label: $t("workspace.flows-flow-view.file"), icon: <FileText aria-hidden /> }] : []),
          ]}
        />
        {toolbar && <div className="ms-auto flex flex-wrap items-center gap-2">{toolbar}</div>}
      </div>
      {view === null ? <div className="h-[300px]" /> : view === "canvas" ? canvas : view === "file" && file ? null : list}
      {file && fileOpened && <div hidden={view !== "file"}>{file}</div>}
    </div>
  );
}
