// The page of a tool, hook, skill or document has no tabs (owner, 13 Dec
// 2026: "no tabs anywhere"). The owner opened a Python tool and could not
// find where its code goes: the folder's files and "+ Add file" sat behind
// a Source tab. Now a folder tool's page lists its files, offers Add file
// and the Settings / Test it / Used by sections on the same page.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/tool-page.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-tool-page-"));

mock.module(import.meta.resolve("@foldrun/ui/react/tooltip"), {
  namedExports: {
    Tooltip: ({ label, children }: { label?: string; children: React.ReactNode }) => React.createElement("span", { "data-tip": label ?? "" }, children),
  },
});
let search = new URLSearchParams();
mock.module(import.meta.resolve("next/navigation.js"), {
  namedExports: {
    useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }),
    useSearchParams: () => search,
    usePathname: () => "/dashboard/demo/assets",
    useParams: () => ({}),
  },
});

const { AssetBrowser, folderOf } = await import("@/components/asset-drawer");
type Item = Parameters<typeof AssetBrowser>[0]["items"][number];

const tool: Item = {
  path: "tools/weather/tool.md",
  name: "weather",
  description: "Today's weather for a city.",
  kind: "tools",
  transport: "script",
  files: ["tools/weather/run.py", "tools/weather/tool.md", "tools/weather/requirements.txt"],
  overrides: "team",
};

const page = (item: Item, tab?: string) => {
  search = new URLSearchParams({ open: item.path, ...(tab ? { tab } : {}) });
  return renderToStaticMarkup(
    React.createElement(AssetBrowser, { items: [item], workspace: "demo", tenant: "default", backLabel: "Tools", children: React.createElement("p", null, "the list") }),
  );
};

test("a folder tool's page lists its files, the definition first, with Add file — and no tabs", () => {
  const html = page(tool);
  assert.ok(!html.includes("the list"), "the item page replaces the list");
  assert.ok(!/role="tab(list)?"/.test(html), "no tab or tablist anywhere");
  for (const word of [">Overview<", ">Source<"]) assert.ok(!html.includes(word), `no ${word} tab`);
  const files = ["tool.md", "run.py", "requirements.txt"].map((f) => html.indexOf(`>${f}<`));
  assert.ok(files.every((i) => i > 0), "every file of the folder is listed");
  assert.ok(files[0] < files[1] && files[0] < files[2], "tool.md comes first");
  assert.match(html, /Add file/);
  assert.match(html, /Files in .*tools\/weather\//);
  // The rest of the page, stacked under one another rather than behind tabs.
  for (const title of ["Settings", "Test it", "Used by"]) assert.match(html, new RegExp(`<h2[^>]*>${title}`), title);
  assert.match(html, /id="asset-test"/);
  assert.match(html, /id="asset-used-by"/);
  // The header says what it is and where it lives.
  assert.match(html, /Your code · Python/);
  assert.match(html, /This project/);
  assert.match(html, /overrides the organization&#x27;s weather/);
});

test("old ?tab= links still land: source opens the definition in the editor", () => {
  const html = page(tool, "source");
  assert.match(html, /aria-current="true"[^>]*>.*?tool\.md/s);
  assert.ok(!/role="tab/.test(html));
});

test("a single file (knowledge) is the same page: its file on the left, Settings and Used by on the right (one pattern for all)", () => {
  const html = page({ path: "knowledge/prices.md", name: "prices", description: "", kind: "knowledge" });
  assert.ok(!/role="tab/.test(html));
  assert.match(html, />prices\.md</);
  assert.match(html, /Settings/);
  assert.ok(!/Edit source|What it says|More settings/.test(html), "no second way to the same text");
  assert.match(html, /Used by/);
  assert.ok(!html.includes("Add file"), "a single file has no folder to add to");
});

test("folderOf puts the definition first and is null for one file", () => {
  assert.deepEqual(folderOf(tool)?.files, ["tools/weather/tool.md", "tools/weather/run.py", "tools/weather/requirements.txt"]);
  assert.equal(folderOf(tool)?.folder, "tools/weather");
  assert.equal(folderOf({ path: "tools/flat.md" }), null);
});
