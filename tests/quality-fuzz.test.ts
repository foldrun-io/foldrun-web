// The nightly fuzz (quality/fuzz.sh) leaves out the routes that would destroy
// its own footing, by path. A rename of those routes left the old names
// matching nothing (18 to 24 Dec 2026): the fuzz paused its organization and
// pinned it to an older API version. Each name is held to the document here,
// and so is each body type to the serializers fuzz-hooks.py adds.
//
//   node --import ./tests/register.mjs --test tests/quality-fuzz.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.FOLDRUN_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-quality-fuzz-"));
const quality = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../quality");
const { openapiDocument } = await import("../server/openapi.ts");
type Op = { requestBody?: { content?: Record<string, unknown> } };
const paths = (openapiDocument() as { paths: Record<string, Record<string, Op>> }).paths;
const sh = fs.readFileSync(path.join(quality, "fuzz.sh"), "utf8");

/** `a|b/(c|d)` as its single names: a, b/c, b/d. */
function names(alternatives: string): string[] {
  return alternatives.split(/\|(?![^(]*\))/).flatMap((one) => {
    const group = one.match(/^(.*)\(([^)]*)\)$/);
    return group ? group[2].split("|").map((x) => group[1] + x) : [one];
  });
}

test("every route the fuzz leaves out is in the document", () => {
  const footing = sh.match(/^FOOTING='([^']+)'/m)?.[1];
  const more = sh.match(/^MORE=\$\{QUALITY_FUZZ_EXCLUDE-([^}]*)\}/m)?.[1];
  assert.ok(footing && more, "fuzz.sh names what it leaves out");
  // The operator's API is not in the public document.
  const gone = names(`${footing}|${more}`).filter((n) => n !== "admin" && n !== "billing" && !Object.keys(paths).some((p) => new RegExp(`^/v1/${n}`).test(p)));
  assert.deepEqual(gone, []);
});

test("the fuzz never pauses, closes, renames or pins the organization it runs in", () => {
  const footing = new RegExp(`^/v1/(${sh.match(/^FOOTING='([^']+)'/m)?.[1]})`);
  for (const p of ["/v1/organization", "/v1/organization/api", "/v1/organization/pause", "/v1/organization/close", "/v1/organization/transfer", "/v1/organization/members/{id}"]) {
    assert.ok(paths[p], `${p} is in the document`);
    assert.match(p, footing);
  }
  // The shelves and the settings stay in.
  for (const p of ["/v1/organization/knowledge", "/v1/organization/model", "/v1/organization/telemetry/test"]) assert.doesNotMatch(p, footing);
});

test("every operation the fuzz leaves out by name is in the document", () => {
  const left = [...sh.matchAll(/--exclude-name "(\w+) ([^"]+)"/g)];
  assert.ok(left.length);
  for (const [, method, p] of left) assert.ok(paths[p]?.[method.toLowerCase()], `${method} ${p}`);
});

test("the fuzz can send every body type the document names", () => {
  const hooks = fs.readFileSync(path.join(quality, "fuzz-hooks.py"), "utf8");
  const aliased = [...hooks.matchAll(/serializer\.alias\("([^"]+)"/g)].map((m) => m[1]);
  // What Schemathesis sends without help.
  const own = /^(application\/(.+\+)?json|application\/octet-stream|application\/x-www-form-urlencoded|multipart\/form-data|text\/.+|application\/(.+\+)?xml|application\/(x-)?yaml|\*\/\*)$/;
  const types = new Set(Object.values(paths).flatMap((ops) => Object.values(ops).flatMap((op) => Object.keys(op.requestBody?.content ?? {}))));
  assert.deepEqual([...types].filter((t) => !own.test(t) && !aliased.includes(t)), []);
});

test("a 431 Node answers itself is counted, one with a body is a failure", () => {
  const parse = sh.match(/^python3 - "\$log" <<'PY'\n([\s\S]*?)\nPY$/m)?.[1];
  assert.ok(parse, "fuzz.sh reads its log with python");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-fuzz-431-"));
  const run = (body: string) => {
    fs.writeFileSync(path.join(dir, "fuzz.log"), `=== FAILURES ===
1. Test Case ID: 9a9yt6

- ST103 Undocumented status code

    Received: 431
    Documented: 200, 400

[431] Request Header Fields Too Large:

    ${body}

Reproduce with:

    curl -X GET 'http://127.0.0.1:3900/v1/files?ids=x'

=== SUMMARY ===
  Tested: 1
  ❌ ST103 Undocumented status code: 1
  1 generated
`);
    return spawnSync("python3", ["-", path.join(dir, "fuzz.log")], { input: parse, encoding: "utf8" });
  };
  const own = run("<EMPTY>");
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.match(own.stdout, /TOO LARGE ×1/);
  const ours = run('`{"type":"error"}`');
  assert.equal(ours.status, 1, ours.stdout + ours.stderr);
  assert.match(ours.stdout, /UNDOCUMENTED ×1 .*431/);
  fs.rmSync(dir, { recursive: true, force: true });
});
