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
  for (const k of ["tools", "hooks", "skills", "knowledge", "memory"] as const) {
    assert.deepEqual(current("/dashboard/w/assets", `kind=${k}`), [k], `assets?kind=${k}`);
  }
});

test("Files is the whole tree: lit on the editor with no kind's scope", () => {
  assert.deepEqual(current("/dashboard/w/edit"), ["files"]);
  assert.deepEqual(current("/dashboard/w/edit", "scope=agents"), ["files"]);
});

test("the cards page with no or an unknown kind shows Skills, and lights Skills", () => {
  assert.deepEqual(current("/dashboard/w/assets"), ["skills"]);
  assert.deepEqual(current("/dashboard/w/assets", "kind=state"), ["skills"]);
});

test("a repeated scope or kind is no scope or kind, as the page reads it", () => {
  assert.deepEqual(current("/dashboard/w/edit", "scope=skills&scope=memory"), ["files"]);
  assert.deepEqual(current("/dashboard/w/assets", "kind=tools&kind=hooks"), ["skills"]);
});

test("the sections after the first carry a title", () => {
  const nav = workspaceNav("w", "/dashboard/w", new URLSearchParams(), "default");
  assert.equal(nav.sections[0].title, undefined);
  assert.deepEqual(nav.sections.slice(1, 4).map((s) => s.title), ["Build", "Capabilities", "Data"]);
  // The last is the product's noun for a project ({@workspace.One}), resolved.
  assert.match(nav.sections[4].title ?? "", /^[^{}]+$/);
});
