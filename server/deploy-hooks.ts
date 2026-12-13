// deploy.before / deploy.after (core platform-hooks.ts) at every door that
// replaces a project's files as a whole: `foldrun deploy` (POST …/deploy),
// a project replaced through POST /v1/workspaces, an import of a project
// .zip, and a restore. The editor's single-file saves are edits, not
// deploys, and ask nobody — which is also how a project whose deploy.before
// hook refuses everything is mended.
//
// deploy.before reads the hooks of the copy already live (the account's
// AGENTS.md and the project's), so a deploy cannot switch off the hook that
// judges it; its refusal is said to the deployer (403). deploy.after reads
// the new copy's, once it is live, and only watches: what it says comes back
// in the answer and in the audit log.

import fs from "node:fs";
import { askDeployAfter, askDeployBefore, deployInput, type DeployHookInput, type PlatformHookResult } from "@/lib/platform-hooks";
import { workspaceDir } from "@/lib/store";
import { ApiError } from "./api.ts";
import { audit } from "./audit.ts";
import type { Actor } from "./auth.ts";

export interface DeployHookOutcome {
  input: DeployHookInput;
  /** What the hooks said, for the answer: lines a deployer reads. */
  lines: string[];
}

/** One hook result as a line the deployer reads. */
function lineOf(r: PlatformHookResult, on: string): string | null {
  if (r.did === "note") return `hook ${r.hook} (${on}): ${r.text}`;
  if (r.did === "refuse") return `hook ${r.hook} refused the deploy: ${r.text}`;
  if (r.did === "error") return `hook ${r.hook} failed on ${on}: ${r.text}`;
  return null;
}

/**
 * deploy.before, before anything is written. Throws a 403 ApiError with the
 * hook's words when it refuses (or fails, held closed). The paths are what
 * the door will change: added, updated, removed.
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
  const input = deployInput({
    account: args.tenant,
    project: args.workspace,
    door: args.door,
    by: { name: args.actor.name, role: args.actor.role ?? null, person: args.actor.kind === "user" || !args.actor.name.startsWith("key:") },
    commit: args.commit ?? null,
    isNew: !fs.existsSync(workspaceDir(args.tenant, args.workspace)),
    added: args.added,
    updated: args.updated,
    removed: args.removed,
  });
  const v = await askDeployBefore(args.tenant, args.workspace, input);
  const lines = [...v.notes, ...v.results.map((r) => lineOf(r, "deploy.before")).filter((x): x is string => !!x)];
  if (!v.allow) {
    await audit("workspace.deploy_refused", {
      actor: args.actor.name,
      tenant: args.tenant,
      subject: args.workspace,
      detail: { workspace: args.workspace, door: args.door, hook: v.refuse?.hook ?? null, failed: v.refuse?.failed === true },
    }).catch(() => {});
    const why = v.refuse?.failed
      ? `the deploy.before hook ${v.refuse.hook} failed (${v.refuse.reason}), so nothing was deployed — mend it by deploying a change to hooks/${v.refuse.hook}/, or in the editor`
      : `hook ${v.refuse?.hook} refused this deploy: ${v.refuse?.reason ?? ""} — nothing was deployed`;
    throw new ApiError(why, 403);
  }
  return { input, lines };
}

/** deploy.after, once the deploy is live: never throws; its lines come back. */
export async function deployAfter(tenant: string, workspace: string, outcome: DeployHookOutcome, actor: string): Promise<string[]> {
  const results = await askDeployAfter(tenant, workspace, outcome.input);
  const lines = results.map((r) => lineOf(r, "deploy.after")).filter((x): x is string => !!x);
  if (lines.length) {
    await audit("workspace.deploy_hooks", { actor, tenant, subject: workspace, detail: { workspace, door: outcome.input.door, lines: lines.slice(0, 20) } }).catch(() => {});
  }
  return [...outcome.lines, ...lines];
}
