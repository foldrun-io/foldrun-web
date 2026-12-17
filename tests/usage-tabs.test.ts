// The Usage page's four tabs (7 Nov 2026, FOL-125): Overview, Tokens, Compute
// and Rates. The figures' formatting is tested for real; the page's shape is
// read from its source, like the other dashboard pages' tests, because JSX is
// not loadable here.
//
//   node --import ./tests/register.mjs --test tests/usage-tabs.test.ts
import { english } from "./i18n-source";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fmtCredits, fmtQuantity, fmtTokens, rateUnit, periodQuery, METER_NAMES, allowanceLine } from "../components/usage-format.ts";

const root = path.join(import.meta.dirname, "..");
// The words are in messages/en: read each $t() as its English.
const read = (f: string) => english(fs.readFileSync(path.join(root, f), "utf8"));

test("credits are whole at a glance, exact when small, grouped", () => {
  assert.equal(fmtCredits(12340.4), "12,340");
  assert.equal(fmtCredits(0.356), "0.36");
  assert.equal(fmtCredits(0), "0");
  assert.equal(fmtCredits(16), "16");
  assert.equal(fmtQuantity(null), "—");
  assert.equal(fmtQuantity(1.23456), "1.235");
  assert.equal(fmtQuantity(12345.5), "12,345.5");
  assert.equal(fmtTokens(1_500_000), "1.5M");
  assert.equal(fmtTokens(2_400), "2.4k");
  assert.equal(fmtTokens(12), "12");
});

test("storage is priced per GB-month; every other meter per its own unit", () => {
  assert.equal(rateUnit("storage", "GB"), "GB-month");
  assert.equal(rateUnit("vcpu", "vCPU-hour"), "vCPU-hour");
  for (const m of ["vcpu", "ram", "disk", "storage", "network_in", "network_out", "search", "browser", "warm"]) assert.ok(METER_NAMES[m], `${m} has a name`);
});

test("the tab links keep the tenant and the period, and the overview is the bare page", () => {
  assert.equal(periodQuery("default", "overview"), "/dashboard/usage");
  assert.equal(periodQuery("default", "tokens"), "/dashboard/usage?tab=tokens");
  assert.equal(periodQuery("acme", "compute", "2026-10-01", "2026-10-31"), "/dashboard/usage?tenant=acme&tab=compute&from=2026-10-01&to=2026-10-31");
});

test("the page has Overview, Tokens, Compute and Rates, drawn by the kit", () => {
  const page = read("app/dashboard/usage/page.tsx");
  for (const t of ["overview", "tokens", "compute", "rates"]) assert.match(page, new RegExp(`key: "${t}"`), t);
  assert.match(page, /<PageTabs\b/);
  assert.match(page, /<Segmented\b/, "the period is chosen with the kit's switch, not a native date input");
  assert.match(page, /<CreditsBlock\b/, "the two credit pots are on the overview");
  assert.match(page, /<CollapsibleCard\b/, "the per-workspace tables are still there");
  assert.ok(fs.existsSync(path.join(root, "app/dashboard/usage/loading.tsx")), "a loading state");
  assert.ok(fs.existsSync(path.join(root, "app/dashboard/usage/error.tsx")), "an error state");
});

test("Tokens lists your own key at 0 credits, with the supply named; empty periods say so", () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /r\.supply === "own"/);
  assert.match(tabs, /0 credits/);
  assert.match(tabs, /No model calls in this period/);
  assert.match(tabs, /"By provider and model"/);
});

test("Compute shows meters with quantity, rate and credits, the plan fee on its own, and sizes", () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  for (const col of ["Quantity", "Rate", "Credits"]) assert.match(tabs, new RegExp(`label: "${col}"`));
  assert.match(tabs, /title="Plan fee"/);
  assert.match(tabs, /title="By sandbox size"/);
  assert.match(tabs, /No compute in this period/);
});

test("Rates shows the rates, the subscription's sizes (price and model allowance, no old plan) and the models; empty says nothing is billed", () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /title="What you are charged"/);
  assert.match(tabs, /title="The subscription"/);
  assert.match(tabs, /catalogue\.subscriptions/, "the sizes come from the catalogue, every figure the console's");
  assert.match(tabs, /Model usage a month/);
  assert.doesNotMatch(tabs, /Model usage a week/, "no weekly allowance (FOL-752)");
  // A size with no monthly allowance set up has its plan-covered calls refused (FOL-780): never "not limited".
  assert.match(tabs, /monthUsd === null \? [^\n]*not configured/);
  assert.doesNotMatch(tabs, /monthUsd === null \? [^\n]*not limited/);
  // The plan tile the same (FOL-780): the server's monthUnset, before a null month reads as "no limit".
  assert.match(tabs, /c\.allowance\?\.monthUnset \? [^\n]*Not configured/);
  // …and its heading says nothing of plan credits paying first (Codex): one credit is one cent, no more.
  assert.match(tabs, /bars && c\.allowance\?\.monthUnset \? [^\n]*One credit is one cent\./);
  assert.match(tabs, /Nothing is billed here/);
  assert.doesNotMatch(tabs, /runs at once|concurrency/i, "runs at once is not sold");
  assert.doesNotMatch(tabs, /catalogue\.plans/, "the old platform plans are not shown (27 Nov 2026)");
});

test("Rates lists the platform tools at the console's prices, extract by page, scanned page and media minute; a unit unpriced reads not for sale (FOL-569)", async () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /"Platform tools"/);
  assert.match(tabs, /catalogue\.tools/);
  assert.match(tabs, /t\.forSale === false/);
  assert.match(tabs, /Not for sale/);
  assert.match(tabs, /toolUnitLabel\(t\.unit\)/);
  assert.match(tabs, /t\.usd \/ catalogue\.creditUsd/, "in credits at the catalogue's credit");
  const { toolUnitLabel } = await import("../components/value-labels.ts");
  assert.equal(toolUnitLabel("minute of audio or video"), "minute of audio or video");
  assert.equal(toolUnitLabel("scanned page"), "scanned page (read by OCR)");
  assert.equal(toolUnitLabel("parsec"), "parsec", "a unit the page does not know yet, as sent");
});

test("the credits block shows both parts of one wallet: plan credits first, on anything, tokens included (FOL-384)", () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /label="Plan credits"/);
  assert.match(tabs, /label="Bought credits"/);
  // The sentence follows the account's terms: one wallet once it is on, the two pots before.
  assert.match(tabs, /plan\?\.paysForTokens \? "One credit is one cent\. One wallet: plan credits are spent first, on anything/);
  assert.match(tabs, /plan\?\.paysForTokens \? "Tokens on foldrun's models are the provider's price with the platform's margin, paid from the wallet/);
});

test("a subscriber's plan tile is the plan's allowance, not an old grant's 0 (30 Nov 2026, a Max account read \"Plan credits 0\")", () => {
  const bars = { windows: [
    { name: "month" as const, usedPct: 3, resetsAt: "2026-12-15T00:00:00.000Z" },
    { name: "week" as const, usedPct: 12, resetsAt: "2026-12-07T00:00:00.000Z" },
  ], storageGb: 25, extraUsage: false, room: true, freeAt: null };
  // The month alone: a plan has no weekly limit (FOL-752).
  const month = bars.windows.find((w) => w.name === "month")!;
  assert.deepEqual(allowanceLine(bars), { monthPct: 3, monthResetsAt: month.resetsAt });
  assert.deepEqual(allowanceLine({ ...bars, windows: bars.windows.map((w) => ({ ...w, usedPct: null })) }), { monthPct: null, monthResetsAt: month.resetsAt }, "counted, not limited");
  assert.equal(allowanceLine({ windows: bars.windows.filter((w) => w.name === "week") }), null, "a week alone is not shown");
  assert.equal(allowanceLine(null), null, "no live plan");
  assert.equal(allowanceLine(undefined), null, "a build that does not give it");
  assert.equal(allowanceLine({ windows: [] }), null);
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /label="Plan allowance"/);
  assert.match(tabs, /allowanceLine\(c\.allowance\)/);
  assert.doesNotMatch(tabs, /label="Plan credits"/, "plan credit is no longer a pot (platform #275): no plan-credits tile");
});

test("Compute lists the pods and storage as meters of their own: sessions, GB moved, who pays, and where storage was measured (8 Nov 2026)", () => {
  const tabs = read("app/dashboard/usage/tabs.tsx");
  assert.match(tabs, /m\.sessions !== undefined/, "a pod meter says its sessions and the GB it moved");
  assert.match(tabs, /m\.note/, "and who pays");
  assert.match(tabs, /m\.meter === "storage" &&/, "storage keeps its allowance line");
  assert.match(tabs, /Your files and run history/, "and says what it counts");
  for (const m of ["search", "browser", "warm"]) assert.match(read("components/usage-format.ts"), new RegExp(`${m}: "`), `${m} has a name`);
  assert.doesNotMatch(read("components/usage-format.ts"), /\bpods: "/, "the one 'pods' line is split into the three");
});
