import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNav } from "../components/nav-model.ts";

// The account's sidebar names the pages a new user looks for first (UX audit,
// 30 Nov 2026): Settings, its API keys tab, and on the hosted edition Billing.
const items = (nav: ReturnType<typeof accountNav>) => nav.sections.flatMap((s) => s.items);
const find = (nav: ReturnType<typeof accountNav>, name: string) => items(nav).find((i) => i.name === name);

test("the sidebar lists Usage, Settings and API keys; Billing only on the hosted edition", () => {
  const community = accountNav("/dashboard", "default");
  assert.deepEqual(items(community).map((i) => i.name).slice(-3), ["Usage", "Settings", "API keys"]);
  assert.equal(find(community, "Billing"), undefined, "a community install has no Billing page");
  const hosted = accountNav("/dashboard", "default", { hosted: true });
  assert.deepEqual(items(hosted).map((i) => i.name).slice(-4), ["Usage", "Billing", "Settings", "API keys"]);
  assert.equal(find(hosted, "Billing")?.href, "/dashboard/billing");
});

test("API keys opens Settings on its API keys tab, and keeps the account in the link", () => {
  assert.equal(find(accountNav("/dashboard", "default"), "API keys")?.href, "/dashboard/settings?tab=api#api-keys");
  assert.equal(find(accountNav("/dashboard", "acme"), "API keys")?.href, "/dashboard/settings?tab=api&tenant=acme#api-keys");
  assert.equal(find(accountNav("/dashboard", "acme"), "Settings")?.href, "/dashboard/settings?tenant=acme");
});

test("on Settings exactly one of Settings and API keys is current", () => {
  const general = accountNav("/dashboard/settings", "default", { params: new URLSearchParams("tab=general") });
  assert.equal(find(general, "Settings")?.on, true);
  assert.equal(find(general, "API keys")?.on, false);
  const keys = accountNav("/dashboard/settings", "default", { params: new URLSearchParams("tab=api") });
  assert.equal(find(keys, "Settings")?.on, false);
  assert.equal(find(keys, "API keys")?.on, true);
  assert.equal(keys.current?.name, "API keys");
});

test("Billing is current on the billing and wallet pages", () => {
  for (const p of ["/dashboard/billing", "/dashboard/billing/plans", "/dashboard/wallet"]) {
    assert.equal(find(accountNav(p, "default", { hosted: true }), "Billing")?.on, true, p);
  }
});

test("Diagnostics is left out of the menu for a member limited to some projects (FOL-650)", () => {
  assert.ok(find(accountNav("/dashboard", "default"), "Diagnostics"));
  assert.ok(find(accountNav("/dashboard", "default", { accountWide: true }), "Diagnostics"));
  assert.equal(find(accountNav("/dashboard", "default", { accountWide: false }), "Diagnostics"), undefined);
});
