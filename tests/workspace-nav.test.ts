import { test } from "node:test";
import assert from "node:assert/strict";
import { workspaceNav } from "../components/nav-model.ts";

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
  assert.deepEqual(nav.sections.slice(1, 6).map((s) => s.title), ["Build", "Capabilities", "Data", "In", "Out"]);
  // The last is the product's noun for a project ({@workspace.One}), resolved.
  assert.match(nav.sections[6].title ?? "", /^[^{}]+$/);
});

test("the Triggers page's parts each light their own door, In or Out", () => {
  assert.deepEqual(current("/dashboard/w/triggers"), ["triggers"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=activity"), ["triggers"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=deliveries"), ["deliveries"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=a2a"), ["a2a"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=outbound"), ["outbound"]);
  // A repeated or unknown tab is the page's own fallback: Triggers.
  assert.deepEqual(current("/dashboard/w/triggers", "tab=a2a&tab=outbound"), ["triggers"]);
  assert.deepEqual(current("/dashboard/w/triggers", "tab=nope"), ["triggers"]);
});

test("moving between the Triggers page's doors keeps the chosen window", () => {
  const items = workspaceNav("w", "/dashboard/w/triggers", new URLSearchParams("tab=activity&since=30"), "acme").sections.flatMap((s) => s.items);
  const href = (icon: string) => items.find((i) => i.icon === icon)?.href;
  assert.equal(href("triggers"), "/dashboard/w/triggers?since=30&tenant=acme");
  assert.equal(href("deliveries"), "/dashboard/w/triggers?tab=deliveries&since=30&tenant=acme");
  assert.equal(href("outbound"), "/dashboard/w/triggers?tab=outbound&since=30&tenant=acme");
  // Elsewhere there is no window to keep.
  const away = workspaceNav("w", "/dashboard/w/runs", new URLSearchParams("since=30"), "default").sections.flatMap((s) => s.items);
  assert.equal(away.find((i) => i.icon === "a2a")?.href, "/dashboard/w/triggers?tab=a2a");
});
