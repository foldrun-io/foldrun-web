import { $t, currentLocale, localized, figure } from "@/i18n";
import { usdDp } from "./money";
import type { CustomerModelPrice } from "@/platform/billing";
// How the Usage page writes its figures, so the tabs agree (FOL-125).

export const fmtTokens = (n: number) => figure(n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function longPromptPrice(over: NonNullable<CustomerModelPrice["over"]>, usd: (n: number) => string) {
  const values = { tokens: fmtTokens(over.overPromptTokens), input: usd(over.inputPerMTok), output: usd(over.outputPerMTok) };
  return over.cacheReadPerMTok === null ? $t("usage.tabs.overPrompt", values)
    : $t("usage.tabs.overPromptCache", { ...values, cacheRead: usd(over.cacheReadPerMTok) });
}

/** Credits are whole at a glance and exact when small: "12,340", "0.35". */
export function fmtCredits(n: number): string {
  const v = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100;
  if (currentLocale() === "fa") return new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(v);
  const [whole, frac] = String(v).split(".");
  return figure(`${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`);
}

/** A price on screen: three significant digits, two decimals at least
 *  ("$2.40", "$0.133", "$0.00667"). The exact figure is the API's. */
export function usdShown(n: number): string {
  if (!(n > 0)) return usdDp(n, 2);
  const s = Number(n.toPrecision(3));
  return usdDp(s, Math.min(8, Math.max(2, (String(s).includes("e") ? "" : String(s).split(".")[1] ?? "").length)));
}
/** The same price in credits: "240", "13.3", "0.667". */
export const creditsShown = (n: number): string =>
  new Intl.NumberFormat(currentLocale() === "fa" ? "fa-IR" : "en-US", { maximumSignificantDigits: 3 }).format(n);

/** A quantity of a meter: three decimals at most, grouped. */
export function fmtQuantity(n: number | null): string {
  if (n === null) return "—";
  const [whole, frac] = String(Math.round(n * 1000) / 1000).split(".");
  return figure(`${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`);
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

/** The week's cap where the plan has one (plans.week_cap_usd, 21 Dec 2026), or
 *  null: a week that is only counted is not a limit and is not shown. */
export function weekCapLine(a: { windows: { name: string; usedPct: number | null; resetsAt: string; capped?: boolean }[] } | null | undefined): { pct: number; resetsAt: string } | null {
  const week = a?.windows.find((w) => w.name === "week" && w.capped);
  return week && week.usedPct !== null ? { pct: week.usedPct, resetsAt: week.resetsAt } : null;
}

/** The plan tile's figures from the allowance the account sees: the percent
 *  of the month used (null: counted, not limited) and when the month resets.
 *  Null with no allowance or no month window. */
export function allowanceLine(a: { windows: { name: string; usedPct: number | null; resetsAt: string }[] } | null | undefined): { monthPct: number | null; monthResetsAt: string | null } | null {
  const month = a?.windows.find((w) => w.name === "month");
  if (!month) return null;
  return { monthPct: month.usedPct ?? null, monthResetsAt: month.resetsAt ?? null };
}
