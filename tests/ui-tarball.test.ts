import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the pinned UI tarball has a SHA-512 integrity check", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.match(lock.packages["node_modules/@foldrun/ui"].integrity ?? "", /^sha512-[A-Za-z0-9+/]{86}==$/);
});
