// Which places in a run send something outside the project: the agent there
// grants a tool marked `outward: true`. A reader that wants what a run WROTE
// (the dashboard's Preview) looks before them: a sender's own answer is
// "sent 1 message", not the message.

import path from "node:path";
import { libraryTools } from "@/lib/library";
import { isOneSegment, readFrontmatter, workspaceDir, workspaceTools } from "@/lib/store";
import { grantedOwnToolNames } from "@/lib/tool-names";

/** Index-aligned with `steps`, read from the project as it is now. */
export function sendingSteps(tenant: string, workspace: string, steps: { agent: string }[]): boolean[] {
  let tools: ReturnType<typeof workspaceTools> | null = null;
  const known = new Map<string, boolean>();
  return steps.map(({ agent }) => {
    let sends = known.get(agent);
    if (sends === undefined) {
      try {
        const names = isOneSegment(agent) ? grantedOwnToolNames(readFrontmatter(path.join(workspaceDir(tenant, workspace), "agents", agent, "agent.md"))) : [];
        if (names.length) tools ??= { ...libraryTools(tenant), ...workspaceTools(tenant, workspace) };
        sends = names.some((n) => (tools?.[n] as { outward?: boolean } | undefined)?.outward === true);
      } catch {
        sends = false; // an agent since deleted or unreadable: nothing is claimed of it
      }
      known.set(agent, sends);
    }
    return sends;
  });
}
