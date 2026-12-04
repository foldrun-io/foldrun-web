// Every built-in tool core grants by name has its line on the Tools page,
// in English and Persian (components/builtin-tools.tsx).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { BUILT_IN_TOOLS } from "../../foldrun-core/src/completions.ts";

for (const lang of ["en", "fa"]) {
  test(`every built-in tool has its line (${lang})`, () => {
    const about = JSON.parse(fs.readFileSync(new URL(`../messages/${lang}/components.json`, import.meta.url), "utf8"))["builtin-tools"].about;
    assert.deepEqual(BUILT_IN_TOOLS.filter((g) => !about[g]), []);
    assert.deepEqual(Object.keys(about).filter((g) => !BUILT_IN_TOOLS.includes(g)), [], "a line for a tool core no longer grants");
  });
}
