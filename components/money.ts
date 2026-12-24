import { creditsRateOf, usdToCredits } from "@/lib/credits";
import { $t, currentLocale } from "@/i18n";
// Dollars, formatted one way everywhere.
//
// Not toLocaleString: that reads the BOX's locale on the server, and the
// consistency suite reserves locale formatting for the one place that knows
// which clock and calendar the viewer chose. Money is not localised here —
// the ledger is in US dollars and every figure says so — so a fixed
// grouping is the honest rendering, and it is the same on the server as in
// the browser.

/** "$1,234.56". Two decimals always: a statement column has to line up. */
export function usd(n: number): string {
  return usdDp(n, 2);
}

/**
 * The same format with the decimals the caller needs: two for an account
 * amount, four for what one run cost. The sign, the commas and "no minus on
 * a zero" do not change with the decimals.
 */
export function usdDp(n: number, dp: number): string {
  const fixed = Math.abs(n).toFixed(dp);
  const [whole, frac] = fixed.split(".");
  const sign = n < 0 && /[1-9]/.test(fixed) ? "−" : "";
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac === undefined ? "" : `.${frac}`}`;
}

/**
 * A ledger line's amount, carrying exactly one sign.
 *
 * `usd()` already renders the minus for a negative, so a caller prefixing
 * its own produced "−−$0.18" on the statement. Only money coming IN gets a
 * "+"; zero gets neither, because a run that was waived is not a payment
 * and showing it as `+$0.00` in credit-green said it was.
 */
export function signedUsd(n: number): string {
  return n > 0 ? `+${usd(n)}` : usd(n);
}

/** The exact figure, for a hover: every micro-dollar the ledger holds. */
export function usdExact(n: number): string {
  const s = Math.abs(n).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `${n < 0 ? "−" : ""}$${s}`;
}

/** Short, for chrome: "$142", "$1.2k". */
export function usdShort(n: number): string {
  if (n >= 10_000) return `$${(n / 1000).toFixed(1)}k`;
  if (n >= 100) return `$${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
  return `$${n.toFixed(2)}`;
}

// ---------------------------------------------------------------- credits

/** An amount at the console's rate (`billing.credits_per_usd`, as a budget
 *  gate carries it — FOL-669): "240 credits"; no rate, "$2.40". The rate is
 *  never written here. */
export function moneyAt(usd: number, rate: number | null | undefined, opts: { dp?: number; tenths?: boolean } = {}): string {
  const r = creditsRateOf(rate);
  if (r === null) return usdDp(usd, opts.dp ?? 2);
  // `tenths` (FOL-660, a step's share of a run): under ten credits keep a
  // tenth, so a small amount does not read as nothing.
  const n = opts.tenths && Math.abs(usd * r) < 10 ? Math.round(usd * r * 10) / 10 : usdToCredits(usd, r);
  if (currentLocale() === "fa") {
    return $t("components.money.credits", { amount: new Intl.NumberFormat("fa-IR").format(n === 0 ? 0 : n), n: Math.abs(n) });
  }
  const [whole, frac] = String(Math.abs(n)).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
  return $t("components.money.credits", { amount: `${n < 0 ? "−" : ""}${grouped}`, n: Math.abs(n) });
}

/** Credits already counted as credits (the wallet's own figures), as moneyAt
 *  writes them: "1,240 credits". */
export const creditsSaid = (n: number): string => moneyAt(n, 1);
/** The same without the word, for a pair: "1,240" of "2,500 credits". */
export const creditsFigure = (n: number): string =>
  new Intl.NumberFormat(currentLocale() === "fa" ? "fa-IR" : "en-US", { maximumFractionDigits: 1 }).format(n);

/** Short, for chrome, at the console's rate: "12.3k credits", "840
 *  credits"; no rate, "$142". */
export function moneyShortAt(usd: number, rate: number | null | undefined): string {
  const r = creditsRateOf(rate);
  if (r === null) return usd < 0 ? `−${usdShort(-usd)}` : usdShort(usd);
  const n = usdToCredits(usd, r);
  const sign = n < 0 ? "−" : "";
  const a = Math.abs(n);
  const fa = currentLocale() === "fa";
  if (a >= 10_000) return $t("components.money.kCredits", { sign: String(sign), v1: fa ? new Intl.NumberFormat("fa-IR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(a / 1000) : (a / 1000).toFixed(1) });
  if (fa) return $t("components.money.credits", { amount: `${sign}${new Intl.NumberFormat("fa-IR").format(a)}`, n: a });
  return $t("components.money.credits", { amount: `${sign}${String(a).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`, n: a });
}

// ---------------------------------------------------------------- counts

/** "12,340" — a whole number with the same grouping as the money. */
export function grouped(n: number): string {
  const r = Math.round(n);
  return `${r < 0 ? "−" : ""}${String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}
