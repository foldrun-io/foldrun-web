// The home page opens "New project" when a link says so. The links and the page
// once used different words (18 Dec 2026 rename), and the button did nothing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const page = read("app/dashboard/page.tsx");

test("every link that opens a dialog on the home page uses the word the page reads", () => {
  const reads = (param: string) => page.match(new RegExp(`\\b${param} === "([a-z]+)"`))?.[1];
  assert.equal(reads("create"), "project");
  assert.equal(reads("importing"), "project");
  const links = ["app/dashboard/page.tsx", "components/new-menu.tsx", "components/topbar.tsx"].flatMap((file) =>
    [...read(file).matchAll(/\/dashboard\?create=([a-z]+)/g)].map((m) => ({ file, word: m[1] })),
  );
  assert.equal(new Set(links.map((l) => l.file)).size, 3, "the three places that link here");
  for (const l of links) assert.equal(l.word, reads("create"), l.file);
});
