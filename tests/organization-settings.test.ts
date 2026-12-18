import test from "node:test";
import assert from "node:assert/strict";
import { legacyTab, resolveSettingsTab, settingsHref, settingsSection, settingsTabs } from "../app/dashboard/settings/tabs.ts";

test("Organization Settings exposes one canonical URL per tab", () => {
  const tabs = settingsTabs("team & co", { team: true, active: "models" });
  assert.deepEqual(tabs.map((tab) => new URL(tab.href, "http://localhost").searchParams.get("tab")), [
    "general", "members", "policies", "models", "secrets", "security", "advanced",
  ]);
  assert.ok(tabs.every((tab) => new URL(tab.href, "http://localhost").searchParams.get("tenant") === "team & co"));
  assert.deepEqual(tabs.filter((tab) => tab.active).map((tab) => tab.label), ["Models"]);
});

test("legacy tabs and section links resolve to the current locations", () => {
  const opts = { team: true, oauthResult: false };
  assert.equal(resolveSettingsTab("team", opts), "members");
  assert.equal(resolveSettingsTab("team", { ...opts, team: false }), "general");
  assert.equal(resolveSettingsTab("schedules", opts), "advanced");
  assert.deepEqual(legacyTab("git"), { tab: "advanced", anchor: "git" });
  assert.equal(resolveSettingsTab(undefined, { ...opts, oauthResult: true }), "secrets");
  assert.equal(resolveSettingsTab("mcp", opts), "mcp");
  assert.equal(settingsHref("provider-check", "acme"), "/dashboard/settings?tenant=acme&tab=secrets#provider-check");
  assert.equal(settingsSection("part-models"), "models");
  assert.equal(settingsHref("part-policies", "acme"), "/dashboard/settings?tenant=acme&tab=policies#policies");
  assert.equal(settingsHref("part-git"), "/dashboard/settings?tab=advanced#git");
  assert.equal(settingsHref("flags"), "/dashboard/settings?tab=advanced#flags");
  assert.equal(settingsHref("audit"), "/dashboard/settings/audit");
  assert.equal(settingsHref("__proto__"), "/dashboard/settings");
});

test("hosted billing sends admins to Customers under the API keys door in both languages", async (t) => {
  const { MESSAGES } = await import("@/i18n");
  if (!("plans-limits" in MESSAGES.billing)) return t.skip("billing overlay is absent");

  const { CATALOG_FA } = await import("@/i18n/persian");
  for (const [catalog, separator] of [[MESSAGES, " → "], [CATALOG_FA, " ← "]] as const) {
    const hint = (catalog.billing as Record<string, Record<string, string>>)["plans-limits"].customersEnforced;
    const { sectionIn, apiKeys } = catalog.components["nav-model"];
    const customers = catalog.settings.customers.customers;
    assert.ok(hint.includes([sectionIn, apiKeys, customers].join(separator)), hint);
  }
  assert.equal(settingsHref("customers"), "/dashboard/settings?tab=api#customers");
});
