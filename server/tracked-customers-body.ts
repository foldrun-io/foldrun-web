// The body of an add or forget of tracked end customers (plan limits slice
// 1b): `{ customers: [id, …] }`, 1–1000 ids, each a FOL-168 id. Ids travel
// in the body, never the path: `.` and `..` are valid ids and do not survive
// a URL path (Codex s1b d1).

import { ApiError } from "@/server/api";
import { customerProblem } from "@/lib/customer";

export const TRACKED_BATCH_MAX = 1000;

export function trackedIds(body: unknown): string[] {
  const list = (body as { customers?: unknown } | null)?.customers;
  if (!Array.isArray(list) || list.length === 0 || list.length > TRACKED_BATCH_MAX) {
    throw new ApiError(`expected { customers: [id, …] } with 1 to ${TRACKED_BATCH_MAX} ids`, 400);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of list) {
    const problem = customerProblem(id);
    if (problem) throw new ApiError(`${typeof id === "string" ? `${id.slice(0, 40)}: ` : ""}${problem}`, 400);
    if (!seen.has(id as string)) {
      seen.add(id as string);
      out.push(id as string);
    }
  }
  return out;
}
