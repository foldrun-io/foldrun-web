// What a run's steps cost in that run (25 Dec 2026). A rerun keeps the steps
// it did not do again, their figures with them: summing those counts one
// model call once per rerun. A kept answer (`reuse: true`) ran elsewhere too.
// A carried step that did run again here (a loop went back to it) costs the
// tries made here. The browser's copy of core's meteredSteps, which reads the
// disk's modules; tests/step-cost.test.ts holds the two together.

import type { RunRecord, StepRecord } from "@/lib/store";

export function stepCostHere(step: StepRecord, runId: string): number {
  if (step.reusedFrom) return 0;
  if (!step.carriedFrom) return step.costUsd ?? 0;
  if (step.executionRun !== runId) return 0;
  const here = step.executionsHere ?? (step.executionId ? [step.executionId] : []);
  return (step.tries ?? []).reduce((n, t) => n + (t.execution && here.includes(t.execution) ? t.costUsd ?? 0 : 0), 0);
}

export const runCostHere = (run: Pick<RunRecord, "id" | "steps">): number => run.steps.reduce((n, s) => n + stepCostHere(s, run.id), 0);
