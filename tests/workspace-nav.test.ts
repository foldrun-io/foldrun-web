import { test } from "node:test";
import assert from "node:assert/strict";
import { workspaceNav, movedTriggersTab, movedTriggersAnchor } from "../components/nav-model.ts";

// A project's sidebar has one door per kind (owner, 4 Dec 2026); exactly one
// door is current on every page, and it is the one the page shows.
const current = (path: string, query = "") =>
  workspaceNav("w", path, new URLSearchParams(query), "default").sections.flatMap((s) => s.items).filter((i) => i.on).map((i) => i.icon);

test("each kind's editor scope and cards light only its own door", () => {
  for (const k of ["tools", "hooks", "skills", "knowledge", "memory", "state"] as const) {
    assert.deepEqual(current("/dashboard/w/edit", `scope=${k}`), [k], `edit?scope=${k}`);
  }
  for (const k of ["tools", "hooks", "skills", "knowledge", "memory", "state"] as const) {
    assert.deepEqual(current("/dashboard/w/assets", `kind=${k}`), [k], `assets?kind=${k}`);
  }
});

test("every kind's door opens its list page, not the file tree (owner, 5 Dec 2026)", () => {
  const items = workspaceNav("w", "/dashboard/w", new URLSearchParams(), "default").sections.flatMap((s) => s.items);
  for (const k of ["tools", "hooks", "skills", "knowledge", "memory", "state"]) {
    assert.equal(items.find((i) => i.icon === k)?.href, `/dashboard/w/assets?kind=${k}`, k);
  }
});

test("Files is the whole tree: lit on the editor with no kind's scope", () => {
  assert.deepEqual(current("/dashboard/w/edit"), ["files"]);
  assert.deepEqual(current("/dashboard/w/edit", "scope=agents"), ["files"]);
});

test("the cards page with no or an unknown kind shows Skills, and lights Skills", () => {
  assert.deepEqual(current("/dashboard/w/assets"), ["skills"]);
  assert.deepEqual(current("/dashboard/w/assets", "kind=nope"), ["skills"]);
});

test("a repeated scope or kind is no scope or kind, as the page reads it", () => {
  assert.deepEqual(current("/dashboard/w/edit", "scope=skills&scope=memory"), ["files"]);
  assert.deepEqual(current("/dashboard/w/assets", "kind=tools&kind=hooks"), ["skills"]);
});

test("the sections after the first carry a title", () => {
  const nav = workspaceNav("w", "/dashboard/w", new URLSearchParams(), "default");
  assert.equal(nav.sections[0].title, undefined);
  assert.deepEqual(nav.sections.slice(1, 7).map((s) => s.title), ["Build", "Quality", "Capabilities", "Data", "In", "Out"]);
  // The last is the product's noun for a project ({@workspace.One}), resolved.
  assert.match(nav.sections[7].title ?? "", /^[^{}]+$/);
});

// In/Out S1 (FOL-786, plan foldrun-infra docs/in-out-plan.md): direction is
// who starts the call. In holds the project's own ways in, Out what it calls;
// Triggers (schedules, watches) is part of building a flow, under Build.
test("In and Out list the project's doors in the plan's order", () => {
  const nav = workspaceNav("w", "/dashboard/w", new URLSearchParams(), "acme");
  const section = (t: string) => nav.sections.find((s) => s.title === t)!.items.map((i) => [i.name, i.href]);
  assert.deepEqual(section("In"), [
    ["Flow endpoints", "/dashboard/w/endpoints?tenant=acme"],
    ["Service accounts", "/dashboard/w/service-accounts?tenant=acme"],
  ]);
  assert.deepEqual(section("Out"), [
    ["Flow notifications", "/dashboard/w/notifications?tenant=acme"],
    ["MCP servers", "/dashboard/w/connections?tab=mcp&tenant=acme"],
    ["Remote agents", "/dashboard/w/connections?tab=remotes&tenant=acme"],
    ["APIs & services", "/dashboard/w/connections?tab=services&tenant=acme"],
  ]);
  assert.deepEqual(nav.sections.find((s) => s.title === "Build")!.items.map((i) => i.icon), ["flows", "agents", "triggers"]);
  // Owner, 13 Dec 2026: check (static, before running) and evals (scored over time) have a menu of their own.
  assert.deepEqual(nav.sections.find((s) => s.title === "Quality")!.items.map((i) => i.icon), ["checks", "evals"]);
});

test("Flow endpoints lights on every one of its tabs, Triggers on both of its", () => {
  for (const q of ["", "tab=deliveries", "tab=a2a", "tab=nope"]) assert.deepEqual(current("/dashboard/w/endpoints", q), ["endpoints"], q);
  assert.deepEqual(current("/dashboard/w/notifications"), ["outbound"]);
  assert.deepEqual(current("/dashboard/w/triggers"), ["triggers"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=activity"), ["triggers"]);
});

test("every address the earlier layouts used lands where its part lives now", () => {
  assert.equal(movedTriggersTab("w", "deliveries"), "/dashboard/w/endpoints?tab=deliveries");
  assert.equal(movedTriggersTab("w", "a2a", "acme"), "/dashboard/w/endpoints?tab=a2a&tenant=acme");
  assert.equal(movedTriggersTab("w", "outbound"), "/dashboard/w/notifications");
  assert.equal(movedTriggersTab("w", "triggers"), null);
  assert.equal(movedTriggersTab("w", "activity"), null);
  assert.equal(movedTriggersTab("w", null), null);
  // The notify: failure email sent before S1 says /triggers#deliveries.
  assert.equal(movedTriggersAnchor("w", "deliveries"), "/dashboard/w/notifications#deliveries");
  assert.equal(movedTriggersAnchor("w", "filters", "acme"), "/dashboard/w/endpoints?tab=deliveries&tenant=acme#filters");
  assert.equal(movedTriggersAnchor("w", "a2a"), "/dashboard/w/endpoints?tab=a2a");
  assert.equal(movedTriggersAnchor("w", "nope"), null);
});
