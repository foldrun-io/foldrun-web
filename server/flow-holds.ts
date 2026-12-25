// Which flows the scheduler is holding back for a secret nobody has set
// (platform trigger-gate.ts missingSecrets, log event
// scheduler.due_not_started), so no page promises a run that will not start.
// The same two reads the gate makes: what the flow's agents declare and the
// vault lacks, and whether the flow has ever worked (one that has still starts).

import { listFlows, type FlowInfo } from "@/lib/store";
import { flowSecretsReader } from "@/lib/runner";
import { flowStanding } from "@/platform/flow-proof";
import type { FlowHold } from "@/components/workspace-overview-model";

/** The flows of a project with a secret not set, by name. */
export async function flowHolds(tenant: string, workspace: string, flows: FlowInfo[] = listFlows(tenant, workspace)): Promise<Map<string, FlowHold>> {
  const read = flowSecretsReader(tenant, workspace);
  const out = new Map<string, FlowHold>();
  for (const f of flows) {
    const missing = read(f)?.missing ?? [];
    if (!missing.length) continue;
    const startsItself = !["manual", "once"].includes(f.trigger || "manual");
    out.set(f.name, { missing, held: startsItself && !(await flowStanding(tenant, workspace, f.name)).proven });
  }
  return out;
}

/** The next fires, the held ones marked with what they wait for and last. */
export async function markHeld<T extends { workspace: string; flow: string }>(tenant: string, upcoming: T[]): Promise<(T & { waitsFor?: string[] })[]> {
  const holds = new Map<string, Map<string, FlowHold>>();
  for (const w of new Set(upcoming.map((u) => u.workspace))) {
    const due = new Set(upcoming.filter((u) => u.workspace === w).map((u) => u.flow));
    holds.set(w, await flowHolds(tenant, w, listFlows(tenant, w).filter((f) => due.has(f.name))));
  }
  const marked = upcoming.map((u) => {
    const hold = holds.get(u.workspace)?.get(u.flow);
    return hold?.held ? { ...u, waitsFor: hold.missing } : u;
  });
  return [...marked.filter((u) => !("waitsFor" in u)), ...marked.filter((u) => "waitsFor" in u)];
}
