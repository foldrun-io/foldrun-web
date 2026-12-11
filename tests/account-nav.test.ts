import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNav } from "../components/nav-model.ts";

// The account's sidebar names the pages a new user looks for first (UX audit,
// 30 Nov 2026): Settings, its API keys tab, and on the hosted edition Billing.
const items = (nav: ReturnType<typeof accountNav>) => nav.sections.flatMap((s) => s.items);
const find = (nav: ReturnType<typeof accountNav>, name: string) => items(nav).find((i) => i.name === name);

test("the sidebar ends with the team's Usage and Settings; Billing only on the hosted edition", () => {
  const community = accountNav("/dashboard", "default");
  assert.deepEqual(items(community).map((i) => i.name).slice(-2), ["Usage", "Settings"]);
  assert.equal(find(community, "Billing"), undefined, "a community install has no Billing page");
  const hosted = accountNav("/dashboard", "default", { hosted: true });
  assert.deepEqual(items(hosted).map((i) => i.name).slice(-3), ["Usage", "Billing", "Settings"]);
  assert.equal(find(hosted, "Billing")?.href, "/dashboard/billing");
});

// The team's ways in and out (In/Out S1, FOL-786): In — API keys, Connected
// apps (MCP setup folded in, owner 10 Dec 2026), API endpoints (the shared
// addresses); Out — Event subscriptions (the team's own events), then what
// agents call. Each keeps its old address.
test("In and Out list the team's doors, each on its Settings address, keeping the team in the link", () => {
  const nav = accountNav("/dashboard", "acme");
  const section = (title: string) => nav.sections.find((s) => s.title === title)?.items.map((i) => [i.name, i.href]);
  assert.deepEqual(section("In"), [
    ["API keys", "/dashboard/settings?tab=api&tenant=acme"],
    ["Connected apps", "/dashboard/settings?tab=apps&tenant=acme"],
    ["API endpoints", "/dashboard/library/connections?tab=in&tenant=acme"],
  ]);
  assert.deepEqual(section("Out"), [
    ["Event subscriptions", "/dashboard/settings?tab=subscriptions&tenant=acme"],
    ["MCP servers", "/dashboard/library/connections?tab=mcp&tenant=acme"],
    ["Remote agents", "/dashboard/library/connections?tab=remotes&tenant=acme"],
    ["APIs & services", "/dashboard/library/connections?tab=services&tenant=acme"],
  ]);
  assert.equal(find(nav, "Settings")?.href, "/dashboard/settings?tenant=acme");
});

test("on Settings' address exactly one door is current: the part shown, else Settings", () => {
  const on = (q: string) => items(accountNav("/dashboard/settings", "default", { params: new URLSearchParams(q) })).filter((i) => i.on).map((i) => i.name);
  assert.deepEqual(on(""), ["Settings"]);
  assert.deepEqual(on("tab=secrets"), ["Settings"]);
  assert.deepEqual(on("tab=api"), ["API keys"]);
  // The old MCP address opens Connected apps, so that door is current.
  assert.deepEqual(on("tab=mcp"), ["Connected apps"]);
  assert.deepEqual(on("tab=apps"), ["Connected apps"]);
  assert.deepEqual(on("tab=subscriptions"), ["Event subscriptions"]);
  // A repeated tab is none, as the page reads it: Settings, General.
  assert.deepEqual(on("tab=api&tab=mcp"), ["Settings"]);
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

test("an old Settings anchor leads to the door its section now lives on", async () => {
  const { settingsHref } = await import("../app/dashboard/settings/tabs.ts");
  assert.equal(settingsHref("api-keys"), "/dashboard/settings?tab=api#api-keys");
  assert.equal(settingsHref("mcp"), "/dashboard/settings?tab=mcp#mcp");
  assert.equal(settingsHref("mcp-connections", "acme"), "/dashboard/settings?tenant=acme&tab=apps#mcp-connections");
  assert.equal(settingsHref("webhook-subscriptions"), "/dashboard/settings?tab=subscriptions#webhook-subscriptions");
  assert.equal(settingsHref("customers"), "/dashboard/settings?tab=api#customers");
});

test("Out's team webhooks are offered only to an admin over every project; its read-only doors to everyone", () => {
  const out = (c: Parameters<typeof accountNav>[2]) => accountNav("/dashboard", "default", c).sections.find((s) => s.title === "Out")?.items.map((i) => i.name) ?? [];
  assert.ok(out({}).includes("Event subscriptions"));
  assert.ok(!out({ manages: false }).includes("Event subscriptions"));
  assert.ok(!out({ accountWide: false }).includes("Event subscriptions"));
  assert.deepEqual(out({ manages: false }), ["MCP servers", "Remote agents", "APIs & services"]);
});

test("the team's shared kinds are a door each, lit by ?kind=", () => {
  const doors = (path: string, q = "") => accountNav(path, "default", { params: new URLSearchParams(q) }).sections.flatMap((s) => s.items);
  const on = (path: string, q = "") => doors(path, q).filter((d) => d.on).map((d) => d.name);
  assert.deepEqual(on("/dashboard/library", "kind=hooks"), ["Hooks"]);
  assert.deepEqual(on("/dashboard/library"), ["Skills"]);
  assert.deepEqual(on("/dashboard/library/edit", "kind=memory"), ["Memory"]);
  assert.deepEqual(on("/dashboard/library/files"), ["Files"]);
  assert.ok(!doors("/dashboard").some((d) => d.name === "Library"));
});

test("an unknown or repeated kind on the list page lights Skills, which it shows", () => {
  const on = (q: string) => accountNav("/dashboard/library", "default", { params: new URLSearchParams(q) }).sections.flatMap((s) => s.items).filter((d) => d.on).map((d) => d.name);
  assert.deepEqual(on("kind=nope"), ["Skills"]);
  assert.deepEqual(on("kind=tools&kind=hooks"), ["Skills"]);
});
