// The docs' brand marks (foldrun-docs src/lib/brand.ts: HTML comments that
// say what docs.cloudagent.ir shows instead) are for the docs site's build.
// This dashboard's renderer has no HTML path, so a mark it was handed would
// show as text: every page that reads a doc raw takes them out first.
//
//   node --import ./tests/register.mjs --test tests/docs-brand-marks.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { docsDir, withoutBrandMarks } from "@/docs-index";
import { withoutMarks } from "../scripts/gen-openapi.mjs";

test("no doc the dashboard shows keeps a brand mark", () => {
  for (const name of fs.readdirSync(docsDir()).filter((n) => n.endsWith(".md"))) {
    const text = withoutBrandMarks(fs.readFileSync(path.join(docsDir(), name), "utf8"));
    assert.doesNotMatch(text, /<!--\s*(?:brand:|\/brand)/, `${name} keeps a brand mark`);
  }
});

test("every page that reads a doc raw takes the marks out", () => {
  const pages = ["app/dashboard/docs/[doc]/page.tsx", "app/dashboard/docs/page.tsx", "app/dashboard/help/notes/[doc]/page.tsx", "app/dashboard/help/page.tsx"];
  for (const p of pages) {
    const src = fs.readFileSync(p, "utf8");
    for (const m of src.matchAll(/(\S*)\(?fs\.readFileSync\(path\.join\(docsDir\(\)/g)) assert.equal(m[1], "withoutBrandMarks(", `${p} reads a doc without withoutBrandMarks`);
  }
  for (const f of fs.readdirSync("app", { recursive: true }).map(String).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"))) {
    const src = fs.readFileSync(path.join("app", f), "utf8");
    if (/readFileSync\(path\.join\(docsDir\(\)/.test(src)) assert.ok(pages.includes(path.posix.join("app", f.split(path.sep).join("/"))), `app/${f} reads a doc raw: add it here and strip its marks`);
  }
});

test("the OpenAPI route summaries read api.md without its marks, as the docs do", () => {
  const api = fs.readFileSync(path.join(docsDir(), "api.md"), "utf8");
  assert.equal(withoutMarks(api), withoutBrandMarks(api));
  assert.equal(withoutMarks(api.replace(/\n/g, "\r\n")), withoutBrandMarks(api.replace(/\n/g, "\r\n")));
});
