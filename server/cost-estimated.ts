/** Beside a run's costUsd in an answer: `costEstimated: true` when a step's
 *  cost in it is an estimate (its model is not in the price list), else nothing. */
export const costEstimatedOf = (run: { steps: { costEstimated?: true }[] }): { costEstimated?: true } =>
  run.steps.some((s) => s.costEstimated) ? { costEstimated: true } : {};
