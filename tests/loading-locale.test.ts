// A loading.tsx reads its words like a page does: it asks for the request's locale first, else its label is
// English inside a Persian page (CloudAgent's Billing and Usage pages, 15 Dec 2026).
//
//   node --import ./tests/register.mjs --test tests/loading-locale.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

function loadings(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? loadings(p) : e.name === "loading.tsx" ? [p] : [];
  });
}

test("every loading.tsx that speaks awaits the request's locale", () => {
  // The billing pages are foldrun-admin's (laid over this tree in the hosted build); its repo fixes its own.
  const files = loadings(path.join(import.meta.dirname, "..", "app")).filter((f) => !f.includes(`${path.sep}billing${path.sep}`));
  assert.ok(files.length > 0);
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    if (!src.includes("$t(")) continue;
    assert.match(src, /export default async function/, f);
    assert.match(src, /await requestLocale\(\)/, f);
  }
});
