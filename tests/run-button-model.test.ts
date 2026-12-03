// The Run button: what it posts (the task reaches the agent, a blank one does
// not) and where a started run opens.
//
//   node --import ./tests/register.mjs --test tests/run-button-model.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { runBodyOf, runPageOf } from "../components/run-button-model.ts";

test("a task is sent trimmed, a blank one is not, test only when asked; a started run opens its page", () => {
  assert.deepEqual(runBodyOf("  summarise q4  ", false), { task: "summarise q4" });
  assert.deepEqual(runBodyOf("   ", false), {});
  assert.deepEqual(runBodyOf("x", true), { task: "x", test: true });

  const ep = "/v1/workspaces/testnov17/agents/summarizer/run";
  assert.equal(runPageOf(ep, "run-abc", "default"), "/dashboard/testnov17/runs/run-abc");
  assert.equal(runPageOf(ep, "run-abc", "acme"), "/dashboard/testnov17/runs/run-abc?tenant=acme");
  assert.equal(runPageOf(ep, undefined, "default"), null);
  assert.equal(runPageOf("/v1/other", "run-abc", "default"), null);
});

test("FOL-703: a held agent run sends allowedHosts split on commas and spaces; an empty box is []; no box, no field", () => {
  assert.deepEqual(runBodyOf("x", false, "a.example.com, b.example.com c.example.com"), { task: "x", allowedHosts: ["a.example.com", "b.example.com", "c.example.com"] });
  assert.deepEqual(runBodyOf("x", false, "  "), { task: "x", allowedHosts: [] });
  assert.equal("allowedHosts" in runBodyOf("x", false), false);
});

test("FOL-703: sameHosts compares as the platform keeps a list; not a list is no", async () => {
  const { sameHosts } = await import("../components/run-button-model.ts");
  assert.equal(sameHosts(["a.example.com"], ["A.example.com."]), true);
  assert.equal(sameHosts([], []), true);
  assert.equal(sameHosts(["wide.example.com"], []), false);
  assert.equal(sameHosts(undefined, []), false);
});
