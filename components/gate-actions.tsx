"use client";

// What a person can do at a step that waits for them, on the run page. A
// question takes an answer, from whoever started the run too. An approval
// takes a yes or a no, and the yes is a second person's: the one who started
// the run is told so instead of being given a button the server refuses.

import { $t } from "@/i18n";
import { Button } from "@foldrun/ui/react/button";

export function GateActions({ asks, startedByViewer, answered, busy, onDecide }: {
  asks: "answer" | "approval";
  startedByViewer: boolean;
  /** Something is typed: a question is not answered with nothing. */
  answered: boolean;
  busy: boolean;
  onDecide: (decision: "approve" | "reject") => void;
}) {
  if (asks === "answer") {
    return (
      <span className="flex items-center justify-end gap-2">
        <Button size="md" variant="primary" onClick={() => onDecide("approve")} disabled={busy || !answered}>
          {$t("workspace.live-run.answer")}
        </Button>
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {startedByViewer && <span className="me-auto text-[13px] text-fg-secondary">{$t("workspace.live-run.someoneElseMustApprove")}</span>}
      <Button size="md" variant="danger-outline" onClick={() => onDecide("reject")} disabled={busy}>
        {$t("workspace.live-run.reject")}
      </Button>
      {!startedByViewer && (
        <Button size="md" variant="primary" onClick={() => onDecide("approve")} disabled={busy}>
          {$t("workspace.live-run.approve")}
        </Button>
      )}
    </span>
  );
}
