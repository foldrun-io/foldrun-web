// The four jobs of running agents (core frontmatter-fields.ts JOBS), as a
// workspace or the account has them set: each AGENTS.md field of each job,
// the account's value, the workspace's, how the two combine, and whether
// this scope's settings can write it. No single "effective" value: fields
// combine differently (network_enforce ORs, budgets both apply, limits merge
// per key), and a value that pretended otherwise would be wrong (Codex
// debate, 21 Oct 2026). What `foldrun jobs` prints and what
// `foldrun account set governance.<field>` checks against.

import { JOBS, fieldsOfJob, type Job } from "@/lib/frontmatter-fields";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { accountDir, workspaceDir } from "@/lib/store";
import { accountFieldFor } from "@/components/defaults-model";
import { ACCOUNT_PATCHABLE, WORKSPACE_PATCHABLE } from "@/server/defaults-patch";

/** How an account's and a workspace's value for a field combine at run time. */
export type Combine = "project replaces" | "either turns it on" | "both apply" | "per key" | "per field" | "level nearest, sites from both" | "organization only";

const COMBINE: Record<string, Combine> = {
  owner: "project replaces",
  budget: "both apply",
  priority: "organization only",
  concurrency: "organization only",
  deploy_block: "project replaces",
  limits: "per key",
  // core network.ts resolveNetwork: level and defaults from the nearest
  // setting, the allow lists of every level together.
  network: "level nearest, sites from both",
  network_enforce: "either turns it on",
  hooks: "both apply",
  alerts: "project replaces",
  telemetry: "project replaces",
  notify: "project replaces",
  capture: "project replaces",
  judge: "per field",
};

export interface JobField {
  key: string;
  account: unknown;
  /** Present when a workspace was asked about. */
  workspace?: unknown;
  combine: Combine;
  /** This scope's settings (PATCH /v1/organization/defaults, or the workspace's) write it;
   *  otherwise it is written in AGENTS.md itself. */
  writable: boolean;
}

export interface JobView {
  name: Job;
  title: string;
  what: string;
  fields: JobField[];
}

/** `scope`: the caller's workspaces (null: all). A caller limited to some
 *  sees that the account's notify: and telemetry: are set, not their URL,
 *  headers or tokens (accountFieldFor, 30 Oct 2026). */
export function jobsView(tenant: string, workspace: string | null, scope: readonly string[] | null = null): JobView[] {
  const account = readAgentsMdKeys(accountDir(tenant));
  const ws = workspace ? readAgentsMdKeys(workspaceDir(tenant, workspace)) : null;
  const writable = new Set<string>(workspace ? WORKSPACE_PATCHABLE : ACCOUNT_PATCHABLE);
  const set = (v: unknown) => (v === undefined ? null : v);
  return JOBS.map((j) => ({
    name: j.name,
    title: j.title,
    what: j.what,
    fields: fieldsOfJob("agents-md", j.name).map((key) => ({
      key,
      account: set(accountFieldFor(key, account[key], scope)),
      ...(ws ? { workspace: set(ws[key]) } : {}),
      combine: COMBINE[key] ?? "project replaces",
      writable: writable.has(key) && !(workspace && COMBINE[key] === "organization only"),
    })),
  }));
}
