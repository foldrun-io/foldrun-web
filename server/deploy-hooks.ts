// deploy.before / deploy.after (core deploy-project.ts) at every door that
// replaces a project's files as a whole: `foldrun deploy` (POST …/deploy),
// a project replaced through POST /v1/workspaces, an import of a project
// .zip, and a restore. The editor's single-file saves are edits, not
// deploys, and ask nobody — which is also how a project whose deploy.before
// hook refuses everything is mended.
//
// deploy.before reads the hooks of the copy already live (the account's
// AGENTS.md and the project's), so a deploy cannot switch off the hook that
// judges it; its refusal is said to the deployer (403). The write then goes
// through deployWorkspace with `expectChanges` (the plan the hooks were asked
// about), so a project that changed meanwhile is not written. deploy.after
// reads the new copy's, once it is live, and only watches: what it says
// comes back in the answer and in the audit log.

import { askAfterDeploy, askBeforeDeploy, deployRefusalMessage } from "@/lib/deploy-project";
import type { DeployHookInput } from "@/lib/platform-hooks";
import { ApiError } from "./api.ts";
import { audit } from "./audit.ts";
import type { Actor } from "./auth.ts";

export interface DeployHookOutcome {
  input: DeployHookInput;
  /** What the hooks said, for the answer: lines a deployer reads. */
  lines: string[];
  /** The plan the hooks were asked about: deployWorkspace's expectChanges. */
  expect: { added: string[]; updated: string[]; removed: string[] };
}

/**
 * deploy.before, before anything is written. Throws a 403 ApiError with the
 * hook's words when it refuses (or fails, held closed). The paths are the
 * whole plan the door will write: added, updated, removed.
 */
export async function deployBefore(args: {
  tenant: string;
  workspace: string;
  actor: Pick<Actor, "kind" | "name" | "role">;
  door: DeployHookInput["door"];
  commit?: string | null;
  added: string[];
  updated: string[];
  removed: string[];
}): Promise<DeployHookOutcome> {
  const expect = { added: args.added, updated: args.updated, removed: args.removed };
  const asked = await askBeforeDeploy(args.tenant, args.workspace, {
    door: args.door,
    by: { name: args.actor.name, role: args.actor.role ?? null, person: args.actor.kind === "user" || !args.actor.name.startsWith("key:") },
    commit: args.commit ?? null,
  }, expect);
  if (asked.refusedBy) {
    await audit("workspace.deploy_refused", {
      actor: args.actor.name,
      tenant: args.tenant,
      subject: args.workspace,
      detail: { workspace: args.workspace, door: args.door, hook: asked.refusedBy.hook, failed: asked.refusedBy.failed },
    }).catch(() => {});
    throw new ApiError(deployRefusalMessage(asked.refusedBy), 403);
  }
  return { input: asked.input, lines: asked.hooks, expect };
}

/** deploy.after, once the deploy is live: never throws; its lines come back. */
export async function deployAfter(tenant: string, workspace: string, outcome: DeployHookOutcome, actor: string): Promise<string[]> {
  const lines = await askAfterDeploy(tenant, workspace, outcome.input);
  if (lines.length) {
    await audit("workspace.deploy_hooks", { actor, tenant, subject: workspace, detail: { workspace, door: outcome.input.door, lines: lines.slice(0, 20) } }).catch(() => {});
  }
  return [...outcome.lines, ...lines];
}
