// The account's issues for one caller (FOL-54 step 3): derived from the runs
// they may see (core issues.ts), with what people did to them (platform
// issues.ts). One function, so Home, the Issues page, the API and the CLI
// list the same issues.

import { listAllRuns, listFlows, listRuns, listWorkspaces } from "@/lib/store";
import { projectOperations } from "@/platform/project-lifecycle";
import { uploadEvents } from "@/lib/storage";
import { missedStarts } from "@/platform/flow-state";
import { foldIssues, type Issue, type IssueRun } from "@/lib/issues";
import { issueStates } from "@/platform/issues";
import { scopeAllows } from "@/platform/scope";
import { runLite } from "@/server/run-lite";
import type { RunLite } from "@/components/mission-model";
import { missedFires } from "@/server/missed";
import { adminState, pauseWindows } from "@/platform/admin";

/** Every issue the runs of the caller's workspaces show. A scoped caller
 *  sees a platform issue only as far as their own desks were hit. */
/** `only`: the workspaces to look at (a workspace's own page passes itself);
 *  unasked, every one the caller may see — from the account, not from the
 *  runs, so a flow that has never started is still checked for missed
 *  schedules (Codex review). */
export async function accountIssues(tenant: string, scope: string[] | null, now = Date.now(), lite?: RunLite[], only?: string[]): Promise<Issue[]> {
  const runs = (lite ?? listAllRuns(tenant).filter((r) => scopeAllows(scope, r.workspace)).map((r) => runLite(r))).filter((r) => scopeAllows(scope, r.workspace));
  const workspaces = (only ?? listWorkspaces(tenant).map((w) => w.name)).filter((w) => scopeAllows(scope, w));
  // FOL-72 step 7: the flows that say `issues: auto-close`, and the fires
  // that started nothing.
  const autoClose = new Set<string>();
  for (const ws of workspaces) {
    try {
      for (const f of listFlows(tenant, ws)) if (f.issues === "auto-close") autoClose.add(`${ws}\u0000${f.name}`);
    } catch {
      /* a workspace that cannot be listed closes nothing on its own */
    }
  }
  const state = await adminState(tenant).catch(() => ({}));
  const missed = missedFires(tenant, workspaces, runs, now, (ws) => pauseWindows(state, ws));
  const operations: IssueRun[] = [];
  function stopped(workspace: string, id: string, what: string, failure: { at: string; reason: string }, operationAction: string) {
    operations.push({ workspace, id, what, outcome: "failed", startedAt: failure.at, headline: failure.reason, operationAction });
  }
  for (const op of projectOperations(tenant)) {
    if (!op.stopped || !scopeAllows(scope, op.project) || (only && !only.includes(op.project))) continue;
    stopped(op.project, op.id, op.to ? "Project rename" : "Project deletion", op.stopped, "Correct the failure and retry the project operation");
  }
  for (const workspace of workspaces) {
    for (const event of uploadEvents(tenant, workspace)) {
      if (event.stopped) stopped(workspace, event.id, "Storage trigger for " + event.path, event.stopped, "Correct the trigger failure and upload the file again");
    }
  }
  const expired = (await missedStarts(tenant)).filter(r => workspaces.includes(r.workspace));
  const occurrenceKey = (r: { workspace: string; what: string; startedAt: string }) => JSON.stringify([r.workspace, r.what, r.startedAt]);
  const recorded = new Set(expired.map(occurrenceKey));
  const inferred = missed.filter(r => !recorded.has(occurrenceKey(r)));
  return foldIssues([...runs, ...inferred, ...operations, ...expired], await issueStates(tenant), now, { autoClose: (ws, what) => autoClose.has(`${ws}\u0000${what}`) });
}

/** One project's issues, grouped from that project's runs alone (its Issues
 *  page and its overview): a platform issue several projects share lists only
 *  this project's runs, so no link or Doctor reaches another project's
 *  (Codex review, 13 Dec 2026). The caller has checked the viewer may see it. */
export async function projectIssues(tenant: string, workspace: string, now = Date.now(), lite?: RunLite[]): Promise<Issue[]> {
  const runs = lite ?? listRuns(tenant, workspace).map((r) => runLite({ ...r, workspace }));
  return accountIssues(tenant, null, now, runs, [workspace]);
}

export const ISSUE_STATUSES = ["active", "open", "acknowledged", "snoozed", "resolved", "all"] as const;
export type IssueFilter = (typeof ISSUE_STATUSES)[number];

/** `active` (the default) is open + acknowledged: what still asks for someone. */
export function filterIssues(issues: Issue[], status: IssueFilter, workspace?: string | null): Issue[] {
  return issues
    .filter((i) => (status === "all" ? true : status === "active" ? i.status === "open" || i.status === "acknowledged" : i.status === status))
    .filter((i) => (workspace ? i.workspaces.includes(workspace) : true));
}
