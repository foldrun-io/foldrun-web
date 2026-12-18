import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNav } from "../components/nav-model.ts";

// The account's sidebar names the pages a new user looks for first (UX audit,
// 30 Nov 2026): Settings, its API keys tab, and on the hosted edition Billing.
const items = (nav: ReturnType<typeof accountNav>) => nav.sections.flatMap((s) => s.items);
const find = (nav: ReturnType<typeof accountNav>, name: string) => items(nav).find((i) => i.name === name);

test("the sidebar ends with the team's section; Billing only on the hosted edition", () => {
  const community = accountNav("/dashboard", "default");
  assert.deepEqual(items(community).map((i) => i.name).slice(-4), ["Usage", "Files", "Graph", "Organization"]);
  assert.equal(find(community, "Billing"), undefined, "a community install has no Billing page");
  const hosted = accountNav("/dashboard", "default", { hosted: true });
  assert.deepEqual(items(hosted).map((i) => i.name).slice(-5), ["Usage", "Billing", "Files", "Graph", "Organization"]);
  assert.equal(find(hosted, "Billing")?.href, "/dashboard/billing");
});

// Owner, 13 Dec 2026: the team's menu, no tabs anywhere, every page one door.
// Memory and State belong to a project: not in the team's menu (their pages still open).
test("the team's menu, in the owner's order and words", () => {
  const nav = accountNav("/dashboard", "default", { hosted: true });
  assert.deepEqual(
    nav.sections.map((s) => [s.title ?? "", s.items.map((i) => i.name)]),
    [
      ["", ["Projects", "My Inbox"]],
      ["Monitor", ["Issues", "Runs", "Monitor", "Model calls"]],
      ["Shared library", ["Tools", "Skills", "Hooks", "Knowledge"]],
      ["", ["Storage"]],
      ["In", ["API keys", "Connected apps", "API endpoints"]],
      ["Out", ["Event subscriptions", "MCP servers", "Remote agents", "APIs & services", "Secrets & connections"]],
      ["Organization", ["Usage", "Billing", "Files", "Graph", "Organization"]],
    ],
  );
  assert.equal(find(nav, "My Inbox")?.href, "/dashboard/inbox");
  assert.equal(find(nav, "Monitor")?.href, "/dashboard/observe");
  assert.equal(find(nav, "Model calls")?.href, "/dashboard/diagnostics");
  assert.equal(find(nav, "Storage")?.href, "/dashboard/storage");
  for (const gone of ["Memory", "State", "Scripts"]) assert.equal(find(nav, gone), undefined, gone);
});

// The team's ways in and out (In/Out S1, FOL-786): In — API keys, Connected
// apps (MCP setup folded in, owner 10 Dec 2026), API endpoints (the shared
// addresses); Out — Event subscriptions (the team's own events), then what
// agents call. Each keeps its old address.
test("In and Out list the team's doors, keeping the team in the link", () => {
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
    ["Secrets & connections", "/dashboard/library/oauth?tenant=acme"],
  ]);
  assert.equal(find(nav, "Organization")?.href, "/dashboard/settings?tenant=acme");
});

test("on Settings' address exactly one door is current: the part shown, else Settings", () => {
  const on = (q: string) => items(accountNav("/dashboard/settings", "default", { params: new URLSearchParams(q) })).filter((i) => i.on).map((i) => i.name);
  assert.deepEqual(on(""), ["Organization"]);
  assert.deepEqual(on("tab=secrets"), ["Organization"]);
  assert.deepEqual(on("tab=api"), ["API keys"]);
  // The old MCP address opens Connected apps, so that door is current.
  assert.deepEqual(on("tab=mcp"), ["Connected apps"]);
  assert.deepEqual(on("tab=apps"), ["Connected apps"]);
  assert.deepEqual(on("tab=subscriptions"), ["Event subscriptions"]);
  // A repeated tab is none, as the page reads it: Settings, General.
  assert.deepEqual(on("tab=api&tab=mcp"), ["Organization"]);
});

test("the standalone Connections page marks the sidebar item current", () => {
  const nav = accountNav("/dashboard/library/oauth", "acme");
  assert.deepEqual(items(nav).filter((i) => i.on).map((i) => i.name), ["Secrets & connections"]);
});

test("Billing is current on the billing and wallet pages", () => {
  for (const p of ["/dashboard/billing", "/dashboard/billing/plans", "/dashboard/wallet"]) {
    assert.equal(find(accountNav(p, "default", { hosted: true }), "Billing")?.on, true, p);
  }
});

test("Model calls is left out of the menu for a member limited to some projects (FOL-650)", () => {
  assert.ok(find(accountNav("/dashboard", "default"), "Model calls"));
  assert.ok(find(accountNav("/dashboard", "default", { accountWide: true }), "Model calls"));
  assert.equal(find(accountNav("/dashboard", "default", { accountWide: false }), "Model calls"), undefined);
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
  assert.deepEqual(out({ manages: false }), ["MCP servers", "Remote agents", "APIs & services", "Secrets & connections"]);
});

test("the team's shared kinds are a door each, lit by ?kind=", () => {
  const doors = (path: string, q = "") => accountNav(path, "default", { params: new URLSearchParams(q) }).sections.flatMap((s) => s.items);
  const on = (path: string, q = "") => doors(path, q).filter((d) => d.on).map((d) => d.name);
  assert.deepEqual(on("/dashboard/library", "kind=hooks"), ["Hooks"]);
  assert.deepEqual(on("/dashboard/library"), ["Skills"]);
  assert.deepEqual(on("/dashboard/library/edit", "kind=knowledge"), ["Knowledge"]);
  // Memory is no longer a team door: its page still opens and lights nothing.
  assert.deepEqual(on("/dashboard/library", "kind=memory"), []);
  assert.deepEqual(on("/dashboard/library/state"), []);
  assert.deepEqual(on("/dashboard/library/files"), ["Files"]);
  assert.ok(!doors("/dashboard").some((d) => d.name === "Library"));
});

test("an unknown or repeated kind on the list page lights Skills, which it shows", () => {
  const on = (q: string) => accountNav("/dashboard/library", "default", { params: new URLSearchParams(q) }).sections.flatMap((s) => s.items).filter((d) => d.on).map((d) => d.name);
  assert.deepEqual(on("kind=nope"), ["Skills"]);
  assert.deepEqual(on("kind=tools&kind=hooks"), ["Skills"]);
});
