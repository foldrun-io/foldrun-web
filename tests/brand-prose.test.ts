// The dashboard's docs pages on CloudAgent's hosts: the product's name in
// prose is the brand's; code, commands and addresses stay as written; on
// foldrun's hosts nothing changes (components/brand-prose.ts).
//
//   node --import ./tests/register.mjs --test tests/brand-prose.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { brandProse } from "@/components/brand-prose";

function onBrand<T>(brand: string | undefined, run: () => T): T {
  const g = globalThis as { document?: unknown };
  g.document = { documentElement: { lang: "en", dataset: brand ? { brand } : {} } };
  try {
    return run();
  } finally {
    delete g.document;
  }
}

const DOC = [
  "# Introduction",
  "foldrun is the platform that runs them. See https://docs.foldrun.io/agents or [the guide](https://foldrun.io/guide).",
  "Sign in with `foldrun login`, or run foldrun deploy, or install the foldrun CLI with npm i -g foldrun.",
  "Set FOLDRUN_TOKEN and the Foldrun-Version header; mail hello@foldrun.io.",
  "```sh",
  "foldrun check  # foldrun is code here",
  "```",
  "    foldrun run indented code",
  "Why foldrun? Because foldrun's runs are folders.",
].join("\n");

test("on foldrun's hosts the docs are exactly as written", () => {
  assert.equal(onBrand(undefined, () => brandProse(DOC)), DOC);
  assert.equal(brandProse(DOC), DOC); // outside a page (a test, a job): foldrun
});

test("on CloudAgent's hosts only the name in prose changes", () => {
  const out = onBrand("cloudagent", () => brandProse(DOC)).split("\n");
  assert.equal(out[0], "# Introduction");
  assert.equal(out[1], "CloudAgent is the platform that runs them. See https://docs.foldrun.io/agents or [the guide](https://foldrun.io/guide).");
  assert.equal(out[2], "Sign in with `foldrun login`, or run foldrun deploy, or install the foldrun CLI with npm i -g foldrun.");
  assert.equal(out[3], "Set FOLDRUN_TOKEN and the Foldrun-Version header; mail hello@foldrun.io.");
  assert.deepEqual(out.slice(4, 8), ["```sh", "foldrun check  # foldrun is code here", "```", "    foldrun run indented code"]);
  assert.equal(out[8], "Why CloudAgent? Because CloudAgent's runs are folders.");
});
