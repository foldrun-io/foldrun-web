// cloudhost's and cloudagent's old routes keep answering what they read
// today (owner, 20 Dec 2026: prove the R1 aliases change nothing for them).
//
// tests/fixtures/legacy-prod-shapes.json is what production's code
// (v2026.12.15.3) answered to the 54 old operations those two accounts called
// in production (6-19 Dec), for their pins (2026-11-22, 2026-11-30), no pin,
// and the two headers our CLIs send (tests/legacy-shapes.mjs). This build is
// held to it two ways:
//   - its old paths against the recording: the same status, Foldrun-Version
//     and content type, and no field gone or changed in type. Fields this
//     release added and values it changed are allowed (the additive rule);
//   - its old paths against its own new paths, byte for byte once ids and
//     times are numbered: the alias itself adds or renames nothing.
// Starts two servers on fresh stores.
//
//   cd web && npx next build && FOLDRUN_API_E2E=1 node --test --test-timeout=1500000 tests/legacy-shapes-e2e.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { captureAll, differences, OPERATIONS, structural } from "./legacy-shapes.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const enabled = process.env.FOLDRUN_API_E2E === "1";
const opts = { skip: enabled ? false : "set FOLDRUN_API_E2E=1 to run (starts a server)" };
const recorded = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/legacy-prod-shapes.json"), "utf8"));

/** Where old and new path answer differently on purpose: API keys → API
 *  (and observe's copy of it, `usage`) count the old paths a key calls,
 *  the point of the alias. */
const ALIAS_ONLY = new Set(["GET /v1/account/api"]);
const withoutUsage = (r: { op: string; body: string }) => {
  if (r.op !== "GET /v1/workspaces/{workspace}/observe") return r;
  try { const { usage: _usage, ...rest } = JSON.parse(r.body); return { ...r, body: JSON.stringify(rest) }; } catch { return r; }
};

type Cases = Record<string, unknown[]>;
let answers: Promise<[Cases, Cases]> | null = null;
function both(): Promise<[Cases, Cases]> {
  if (!fs.existsSync(path.join(ROOT, ".next"))) throw new Error("the dashboard is not built — run `npx next build` first");
  // legacy-shapes.mjs is plain JavaScript: next build's checker reads its answers as {}.
  answers ??= Promise.all([captureAll(ROOT), captureAll(ROOT, { newPaths: true })]) as Promise<[Cases, Cases]>;
  return answers;
}

test("the recording covers every operation cloudhost and cloudagent called", () => {
  assert.equal(OPERATIONS.length, 54);
  assert.deepEqual(recorded.operations, OPERATIONS);
});

test("the old paths answer what v2026.12.15.3 did: no field a caller reads is gone", opts, async () => {
  const [old] = await both();
  assert.deepEqual(structural(recorded.cases, old), []);
});

test("an old path answers byte for byte as its new path does", opts, async () => {
  const [old, now] = await both();
  const keep = (cases: Record<string, unknown[]>) =>
    Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, (v as { op: string; body: string }[]).filter((r) => !ALIAS_ONLY.has(r.op)).map(withoutUsage)]));
  assert.deepEqual(differences(keep(now), keep(old)), []);
});
