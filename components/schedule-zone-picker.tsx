"use client";

import { useMemo, useState } from "react";
import { currentLocale } from "@/i18n";
import { timezoneLabels } from "./viewer-time";
import { scheduleZoneOptions } from "./trigger-timezone";
import { normalizeZone } from "@/lib/clock";
import { Tooltip } from "@foldrun/ui/react/tooltip";
import { Combobox } from "@foldrun/ui/react/combobox";
import { zones, offsetLabel, matchZone } from "@foldrun/ui/react/timezone-picker";

export function ScheduleZonePicker({ value, saved, viewer = "", onChange, disabled, accepts, label, defaultLabel, className, tooltip }: {
  value: string; saved: string | null; viewer?: string; onChange: (zone: string) => void; disabled?: boolean;
  accepts: (zone: string) => boolean; label: string; defaultLabel: string; className: string; tooltip?: string;
}) {
  const [typed, setTyped] = useState("");
  const known = useMemo(() => zones(), []);
  const options = useMemo(() => scheduleZoneOptions(known, accepts, typed, viewer, saved, value), [known, accepts, typed, viewer, saved, value]);
  const labels = timezoneLabels();
  const locale = currentLocale();
  const offsets = useMemo(() => {
    const cache = new Map<string, string>();
    return {
      clear: () => cache.clear(),
      get(zone: string) {
        const cached = cache.get(zone);
        if (cached) return cached;
        const name = normalizeZone(zone)?.name ?? zone;
        const label = /^[+-]/.test(name) ? `UTC${name}` : offsetLabel(name, undefined, locale);
        cache.set(zone, label);
        return label;
      },
    };
  }, [locale]);
  return (
    <Tooltip label={tooltip}>
      <Combobox options={options} value={value} disabled={disabled} className={className}
        aria-label={label} placeholder={labels.search}
        onInput={(e) => setTyped(e.currentTarget.value.trim())} onBlur={() => setTyped("")}
        onChange={(e) => { onChange(e.target.value); setTyped(""); }}
        selection={{
          onOpen: () => offsets.clear(),
          display: (zone) => zone || defaultLabel,
          label: (zone) => zone ? [zone, offsets.get(zone), zone === viewer && labels.suggested].filter(Boolean).join(" · ") : defaultLabel,
          matches: (zone, query) => zone
            ? zone === query.trim() || matchZone(zone, query, /^(utc|gmt)[+-]/i.test(query.trim()) ? offsets.get(zone) : undefined)
            : !accepts(query) && defaultLabel.toLowerCase().includes(query.trim().toLowerCase()),
          empty: labels.noMatches,
        }}
      />
    </Tooltip>
  );
}
