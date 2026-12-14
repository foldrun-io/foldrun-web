"use client";

// A line diff, as every page that shows one draws it: a version against the
// file now (components/versions.tsx), a proposed fix, an assistant's or an
// AI draft's change.

import { $t } from "@/i18n";
import { type DiffRow } from "@/components/flow-history-model";

export function DiffView({ rows, empty }: { rows: DiffRow[]; empty: string }) {
  if (rows.length === 0) return <p className="px-3 py-3 text-xs text-fg-subtle">{empty}</p>;
  return (
    <pre className="overflow-auto py-1 font-mono text-[11px] leading-relaxed" data-testid="diff">
      {rows.map((r, i) =>
        r.kind === "gap" ? (
          <div key={i} className="select-none bg-sunken px-3 py-0.5 text-[11px] text-fg-subtle">
            {$t("components.flow-history.unchangedLine", { count: r.count })}
          </div>
        ) : (
          <div
            key={i}
            className={
              r.kind === "add" ? "bg-green-50 text-green-900" : r.kind === "del" ? "bg-red-50 text-red-900" : "text-fg-tertiary"
            }
          >
            <span className="inline-block w-8 select-none pe-1 text-end text-fg-subtle">{r.oldNo ?? ""}</span>
            <span className="inline-block w-8 select-none pe-1 text-end text-fg-subtle">{r.newNo ?? ""}</span>
            <span className="me-2 inline-block w-3 select-none text-fg-subtle">
              {r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}
            </span>
            {r.text || " "}
          </div>
        ),
      )}
    </pre>
  );
}
