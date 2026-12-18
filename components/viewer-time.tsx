"use client";

// The one clock the dashboard reads times in.
//
// Precedence, and it is the whole rule:
//
//   1. the person's saved zone, if they set one on their profile
//   2. otherwise their browser's own zone
//
// Nothing else formats a timestamp for a viewer. The provider is mounted once
// in the dashboard layout with the saved preference (usually null), so every
// client component below it agrees — one place decides, and "8:26 AM" means
// the same thing on every page of a session.
//
// A flow's `timezone:` is deliberately NOT this. That says when work should
// HAPPEN and belongs to the schedule; this says how a person reads a moment
// that already passed.

import { createContext, useContext, type ReactNode } from "react";
import { useBrowserValue } from "./browser-value";
import { $t, currentLocale } from "@/i18n";

const ViewerTimeZone = createContext<string | null>(null);

export function ViewerTimeZoneProvider({
  timezone,
  children,
}: {
  timezone: string | null;
  children: ReactNode;
}) {
  return <ViewerTimeZone.Provider value={timezone}>{children}</ViewerTimeZone.Provider>;
}

/**
 * The zone to format in, or undefined for "let the browser decide".
 *
 * undefined rather than a detected string, so it can be handed straight to
 * Intl as `{ timeZone }` — omitting the option is exactly what "automatic"
 * means, and resolving it ourselves would only invent a value to pass back.
 */
export function useViewerTimeZone(): string | undefined {
  return useContext(ViewerTimeZone) ?? undefined;
}

/**
 * The viewer's zone as a concrete string — their choice, or what the browser
 * reports. Use this where a real zone name has to be WRITTEN somewhere (a new
 * flow's `timezone:`), as opposed to merely formatted, where undefined already
 * means "the browser decides".
 */
export function useResolvedTimeZone(): string {
  const chosen = useViewerTimeZone();
  const detected = useDetectedTimeZone();
  return chosen ?? detected;
}

/** What the browser reports, for showing a person what automatic resolves to. */
export function useDetectedTimeZone(): string {
  return useBrowserValue(detectedTimeZone, "");
}

function detectedTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Use the viewer's calendar and zone when deciding whether to show the year or time. */
export function shortViewerTime(date: Date, now: Date, locale?: string, timeZone?: string): string {
  if (!Number.isFinite(date.getTime())) return "";
  const day = { day: "numeric", month: "short", timeZone } as const;
  let dayAndYear: Intl.DateTimeFormat;
  try {
    dayAndYear = new Intl.DateTimeFormat(locale, { ...day, year: "numeric" });
  } catch (error) {
    if (!(error instanceof RangeError) || timeZone === undefined) throw error;
    return shortViewerTime(date, now, locale);
  }
  const fullDate = dayAndYear.format(date);
  if (fullDate === dayAndYear.format(now)) {
    return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(date);
  }
  const year = new Intl.DateTimeFormat(locale, { year: "numeric", timeZone });
  return year.format(date) === year.format(now)
    ? new Intl.DateTimeFormat(locale, day).format(date)
    : fullDate;
}

/** Recheck on minute boundaries, including midnight in the viewer's zone. */
export function subscribeToViewerClock(notify: () => void): () => void {
  const minute = 60_000;
  const schedule = () => setTimeout(tick, minute - Date.now() % minute);
  const tick = () => {
    timer = schedule();
    notify();
  };
  let timer = schedule();
  document.addEventListener("visibilitychange", notify);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", notify);
  };
}

/**
 * Format an instant for the viewer. Rendered empty on the server and filled
 * after hydration, so the HTML the server sends never disagrees with what the
 * client computes — the server has no business guessing a viewer's clock.
 */
export function useViewerTime(iso: string, opts?: Intl.DateTimeFormatOptions | "short"): string {
  const timeZone = useViewerTimeZone();
  return useBrowserValue(() => {
    // A Persian page reads the Persian calendar in Persian digits; any other
    // page keeps the browser's own way of writing a date.
    const locale = currentLocale() === "fa" ? "fa-IR-u-ca-persian" : undefined;
    const date = new Date(iso);
    if (opts === "short") return shortViewerTime(date, new Date(), locale, timeZone);
    try {
      return date.toLocaleString(locale, { ...opts, timeZone });
    } catch {
      return date.toLocaleString();
    }
  }, "", opts === "short" ? subscribeToViewerClock : undefined);
}

export function timezoneLabels(automatic?: string) {
  return {
    search: $t("components.timezone-picker.search"),
    noMatches: $t("components.timezone-picker.noMatches"),
    suggested: $t("components.timezone-picker.suggested"),
    automatic,
  };
}
