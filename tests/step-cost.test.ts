// One model call is counted once, however many reruns kept its step.

import { test } from "node:test";
import assert from "node:assert/strict";
import { meteredSteps, type RunRecord, type StepRecord } from "../../foldrun-core/src/store.ts";
import { runCostHere } from "../components/step-cost.ts";

const step = (more: Record<string, unknown> = {}) =>
  ({ index: 1, agent: "writer", status: "completed", costUsd: 0.02, executionId: "e1", executionRun: "r1", executionsHere: ["e1"], tries: [{ attempt: 1, execution: "e1", costUsd: 0.02 }], ...more }) as unknown as StepRecord;
const run = (id: string, s: StepRecord) => ({ id, steps: [s] }) as unknown as RunRecord;

test("a step kept by a rerun costs nothing there; one run again there costs what it did there", () => {
  const first = run("r1", step());
  const kept = run("r2", step({ carriedFrom: "r1" }));
  const answered = run("r3", step({ reusedFrom: "r1" }));
  const again = run("r4", step({ carriedFrom: "r1", costUsd: 0.05, executionRun: "r4", executionId: "e2", executionsHere: ["e2"], tries: [{ attempt: 1, execution: "e1", costUsd: 0.02 }, { attempt: 2, execution: "e2", costUsd: 0.03 }] }));
  assert.deepEqual([first, kept, answered, again].map(runCostHere), [0.02, 0, 0, 0.03]);
  // As core meters them.
  for (const r of [first, kept, again]) {
    assert.equal(meteredSteps(r).filter((s) => !s.carriedFrom && !s.reusedFrom).reduce((n, s) => n + (s.costUsd ?? 0), 0), runCostHere(r));
  }
});
