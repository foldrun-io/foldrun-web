// The image is built without any `tests` folder (foldrun-infra Dockerfile.dockerignore), and `next build`
// checks every other .ts file there is: one import from tests/ outside it stops the image, after an hour of
// suites, and nothing before it says so (nightly run 51549111113, 24 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

/** Git's list; without a repository (foldrun-admin's check.sh tests an unpacked copy), what is on disk. */
function sources(): string[] {
  if (fs.existsSync(".git")) return execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.mts"], { encoding: "utf8" }).split("\n");
  const under = (dir: string): string[] => fs.readdirSync(dir || ".", { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules" || e.name.startsWith(".") ? [] : e.isDirectory() ? under(`${dir}${e.name}/`) : /\.m?tsx?$/.test(e.name) ? [`${dir}${e.name}`] : []);
  return under("");
}

test("no file outside tests/ imports one inside it", () => {
  const files = sources().filter((f) => f && !/(^|\/)tests\//.test(f) && fs.existsSync(f));
  assert.ok(files.length > 500, `only ${files.length} files read`);
  const importsTests = /(?:from|import)\s*\(?\s*["'`](?:\.{1,2}\/|@\/)(?:[^"'`]*\/)?tests\//;
  assert.deepEqual(files.filter((f) => importsTests.test(fs.readFileSync(f, "utf8"))), []);
});
