"use client";

// The list both pickers share: a search box, then sections of entries — a
// title and what it does — moved through with ↑/↓, chosen with Enter.
// Entries are buttons, so a click, a tap and a screen reader all work.

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Input } from "@foldrun/ui/react/input";
import { cn } from "@foldrun/ui/react/cn";
import { entryMatches } from "@/components/flow-spine-model";

export interface PickerEntry {
  key: string;
  title: string;
  help?: string;
  /** Other words it is found by (router, fan-out…, in both languages). */
  aliases?: string;
  /** Shown beside the title: "set" for a behavior already on the line. */
  badge?: string;
  onPick: () => void;
  disabled?: string | null;
}

export interface PickerSection {
  key: string;
  title: string;
  entries: PickerEntry[];
  /** Collapsed until expanded or a search matches one of its entries. */
  collapsed?: { label: string };
  /** Entries already filtered by the caller (the agents): shown as given. */
  prefiltered?: boolean;
}

export function PickerPanel({ placeholder, label, sections, footer }: { placeholder: string; label: string; sections: (q: string) => PickerSection[]; footer?: ReactNode }) {
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const shown = sections(q)
    .map((s) => ({ ...s, entries: s.prefiltered ? s.entries : s.entries.filter((e) => entryMatches(q, e.title, e.help, e.aliases)) }))
    .filter((s) => s.entries.length || (s.collapsed && !q.trim()));
  const move = (e: KeyboardEvent, from: HTMLElement | null) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[data-picker-item]:not([disabled])") ?? [])];
    if (!items.length) return;
    const at = from ? items.indexOf(from) : -1;
    const next = e.key === "ArrowDown" ? items[(at + 1) % items.length] : items[(at - 1 + items.length) % items.length];
    next.focus();
  };
  return (
    <div className="flex max-h-[min(32rem,var(--radix-popover-content-available-height,70dvh))] min-h-[min(12rem,50dvh)] flex-col" role="group" aria-label={label}>
      <div className="border-b border-line p-2">
        <Input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-controls={id}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const first = list.current?.querySelector<HTMLElement>("[data-picker-item]:not([disabled])");
              if (first) {
                e.preventDefault();
                first.click();
              }
            } else move(e, null);
          }}
        />
      </div>
      <div id={id} ref={list} data-picker-list className="min-h-0 flex-1 overflow-y-auto p-1">
        {shown.map((s) => {
          const shut = s.collapsed && !q.trim() && !expanded.includes(s.key);
          return (
            <section key={s.key} aria-label={s.title} className="py-1">
              <p className="px-2 pb-1 text-[13px] leading-[18px] font-medium text-fg-muted">{s.title}</p>
              {shut ? (
                <button type="button" data-picker-item onKeyDown={(e) => move(e, e.currentTarget)} onClick={() => setExpanded((x) => [...x, s.key])} aria-expanded={false} className="w-full rounded-md px-2 py-1.5 text-start text-sm text-fg-secondary hover:bg-muted focus-visible:bg-muted focus-visible:outline-none">
                  {s.collapsed!.label}
                </button>
              ) : (
                s.entries.map((e) => (
                  <button
                    key={e.key}
                    type="button"
                    data-picker-item
                    disabled={!!e.disabled}
                    onKeyDown={(ev) => move(ev, ev.currentTarget)}
                    onClick={e.onPick}
                    className={cn("flex w-full flex-col items-start rounded-md px-2 py-1.5 text-start hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-50")}
                  >
                    <span className="flex w-full items-center gap-2 text-sm font-medium text-fg">
                      <span className="min-w-0 flex-1 truncate">{e.title}</span>
                      {e.badge && <span className="text-[13px] font-medium text-fg-muted">{e.badge}</span>}
                    </span>
                    {(e.disabled || e.help) && <span className="text-[13px] leading-[18px] text-fg-muted">{e.disabled || e.help}</span>}
                  </button>
                ))
              )}
            </section>
          );
        })}
      </div>
      {footer && <div className="border-t border-line p-2">{footer}</div>}
    </div>
  );
}
