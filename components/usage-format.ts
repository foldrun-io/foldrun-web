import { $t, localized } from "@/i18n";
// How the Usage page writes its figures, so the tabs agree (FOL-125).

export const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Credits are whole at a glance and exact when small: "12,340", "0.35". */
export function fmtCredits(n: number): string {
  const v = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100;
  const [whole, frac] = String(v).split(".");
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

/** A quantity of a meter: three decimals at most, grouped. */
export function fmtQuantity(n: number | null): string {
  if (n === null) return "—";
  const [whole, frac] = String(Math.round(n * 1000) / 1000).split(".");
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

/** What a meter's rate is per: stored files are priced over a month. */
export const rateUnit = (meter: string, unit: string) => (meter === "storage" ? $t("components.usage-format.gbMonth") : unit);

export const METER_NAMES: Record<string, string> = localized(() => ({
  vcpu: "vCPU",
  ram: "RAM",
  disk: $t("components.usage-format.stepDisk"),
  storage: $t("components.usage-format.storage"),
  network_in: $t("components.usage-format.networkIn"),
  network_out: $t("components.usage-format.networkOut"),
  search: $t("components.usage-format.searchPods"),
  browser: $t("components.usage-format.browserPods"),
  warm: $t("components.usage-format.warmBuilds"),
  code: $t("components.usage-format.codeSandboxes"),
}));

export const SUPPLY_NAMES: Record<string, string> = localized(() => ({
  foldrun: $t("components.usage-format.foldrunSModels"),
  operator: $t("components.usage-format.operatorSKey"),
  own: $t("components.usage-format.yourOwnKey"),
}));

/** "2026-11-01" → the query the tabs share. */
export function periodQuery(tenant: string, tab: string, from?: string, to?: string): string {
  const q = new URLSearchParams();
  if (tenant !== "default") q.set("tenant", tenant);
  if (tab !== "overview") q.set("tab", tab);
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const s = q.toString();
  return `/dashboard/usage${s ? `?${s}` : ""}`;
}

/** The plan tile's figures from the allowance the account sees: the percent
 *  used in each window (null: counted, not limited) and when the week resets.
 *  Null with no allowance, or none of the two windows. */
export function allowanceLine(a: { windows: { name: string; usedPct: number | null; resetsAt: string }[] } | null | undefined): { weekPct: number | null; monthPct: number | null; weekResetsAt: string | null } | null {
  const week = a?.windows.find((w) => w.name === "week");
  const month = a?.windows.find((w) => w.name === "month");
  if (!week && !month) return null;
  return { weekPct: week?.usedPct ?? null, monthPct: month?.usedPct ?? null, weekResetsAt: week?.resetsAt ?? null };
}
