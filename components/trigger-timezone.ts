import { isTimezone } from "@/lib/clock";

/** Profile and defaults APIs accept the timezone spellings Intl can format directly. */
export function isIntlZone(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function triggerTimezone(fileZone: string | null | undefined, trigger: string, viewer: string): string {
  return fileZone ?? (trigger !== "schedule" && isTimezone(viewer) ? viewer : "");
}

/** Keep authored zones available even when Intl omits them from its list. */
export function scheduleZoneOptions(known: string[], accepts: (zone: string) => boolean, ...candidates: (string | null)[]): string[] {
  const extra = candidates.filter((zone): zone is string => !!zone && accepts(zone));
  return [...new Set(["", ...extra, ...known])];
}
