// Hooks as the dashboard and the API see them: which ones a workspace can
// turn on, where each lives, who turned it on, and whether the web tier may
// run one for a Test.
//
// A hook (core hooks.ts) is a folder — hooks/<name>/hook.md beside run.mjs —
// in the workspace or in the account library. The workspace's own shadows
// the library's by name, the same nearest-wins rule resolveHooks uses in a
// run, so what is listed here is what a step would actually run.

import fs from "node:fs";
import path from "node:path";
import { configMatter } from "@/lib/matter";
import { listHookDirs, readHookDef, hookNames, type HookDef } from "@/lib/hooks";
import { isPlatformEvent } from "@/lib/platform-hooks";
import { workspaceDir, accountDir, listAgents, listFlows } from "@/lib/store";
import { libraryDir } from "@/lib/library";
import { resolveOwner } from "@/lib/document-header";
import { readAgentsMdKeys } from "@/lib/agents-md";

export interface HookEntry {
  name: string;
  scope: HookDef["scope"];
  /** Workspace-relative for a workspace hook, library-relative for an account one. */
  path: string;
  on?: HookDef["on"];
  tool?: string;
  timeoutSec?: number;
  description?: string;
  owner?: string | null;
  metadata?: Record<string, unknown>;
  /** Why hook.md is not a hook — set instead of on/tool/timeout. */
  error?: string;
  /** Hidden by a workspace hook of the same name. */
  shadowed?: boolean;
  /** Who turns it on: "account" and "workspace" mean every agent under
   *  that AGENTS.md; `flows/<name>` a flow's own `hooks:` (a webhook.before or
   *  run.before hook); anything else is an agent's own `hooks:`. */
  onFor: string[];
  /** Flows that name it in their own `hooks:` (a webhook.before or run.before hook), apart from onFor's agents (In/Out S3). */
  onFlows: string[];
}

/** Every hook a step in this workspace could name, the workspace's first. */
export function listWorkspaceHooks(tenant: string, workspace: string): HookEntry[] {
  const wsRoot = workspaceDir(tenant, workspace);
  const libRoot = libraryDir(tenant);
  const onFor = turnedOn(tenant, workspace);
  const projectOwner = readAgentsMdKeys(wsRoot).owner;
  const teamOwner = readAgentsMdKeys(accountDir(tenant)).owner;
  const entries: HookEntry[] = [];
  const own = new Set<string>();
  for (const [root, scope] of [[wsRoot, "workspace"], [libRoot, "account"]] as const) {
    for (const dir of listHookDirs(path.join(root, "hooks"))) {
      const name = path.basename(dir);
      const def = readHookDef(dir, scope);
      const who = onFor.get(name) ?? [];
      // A flow runs the project's hook of a name, never a shared one it hides: only the one that runs is used by flows (Codex S3 r4).
      const hidden = scope === "account" && own.has(name);
      const base = { name, scope, path: `hooks/${name}`, onFor: who.filter((w) => !w.startsWith("flows/")), onFlows: hidden ? [] : who.filter((w) => w.startsWith("flows/")).map((w) => w.slice("flows/".length)) };
      if (scope === "workspace") own.add(name);
      const shadowed = scope === "account" && own.has(name) ? { shadowed: true } : {};
      if ("error" in def) {
        entries.push({ ...base, error: def.error, ...shadowed });
      } else {
        entries.push({
          ...base,
          on: def.on,
          ...(def.tool ? { tool: def.tool } : {}),
          timeoutSec: def.timeoutSec,
          ...(def.description ? { description: def.description } : {}),
          owner: resolveOwner(def.owner, scope === "workspace" ? projectOwner : undefined, teamOwner, "hook").owner,
          ...(def.metadata ? { metadata: def.metadata } : {}),
          ...shadowed,
        });
      }
    }
  }
  return entries;
}

/** hook name → who turns it on, from the three `hooks:` a run reads. */
function turnedOn(tenant: string, workspace: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (names: string[], who: string) => {
    for (const n of names) out.set(n, [...(out.get(n) ?? []), who]);
  };
  try {
    add(hookNames(readAgentsMdKeys(accountDir(tenant)).hooks), "account");
  } catch {
    // A flat laptop workspace has no account folder of its own.
  }
  const wsRoot = workspaceDir(tenant, workspace);
  add(hookNames(readAgentsMdKeys(wsRoot).hooks), "workspace");
  // A flow's own hooks: — its webhook.before and run.before hooks (In/Out S3).
  for (const f of listFlows(tenant, workspace)) add(hookNames(f.hooks), `flows/${f.name}`);
  for (const a of listAgents(tenant, workspace)) {
    const file = path.join(wsRoot, "agents", a.name, "agent.md");
    if (!fs.existsSync(file)) continue;
    try {
      add(hookNames((configMatter(fs.readFileSync(file, "utf8")).data ?? {}).hooks), a.name);
    } catch {
      // A frontmatter that does not parse is `foldrun check`'s to report.
    }
  }
  return out;
}

export interface HookTestRefusal {
  ok: false;
  testable: false;
  summary: string;
  detail: string;
}

/**
 * Whether this process may run a hook for the Test button. A hook is the
 * customer's own code; on an install that isolates runs
 * (FOLDRUN_RUN_ISOLATION=container | k8s) it only ever runs inside a step's
 * sandbox, and the web tier is not one — so it is sent there instead of
 * spawned beside the platform's own credentials. A laptop (`foldrun dev`)
 * runs every step in-process anyway, so testing here is no wider than a run.
 */
export function hookTestRefusal(env: Record<string, string | undefined> = process.env, cli = "foldrun"): HookTestRefusal | null {
  if (!env.FOLDRUN_RUN_ISOLATION) return null;
  return {
    ok: false,
    testable: false,
    summary: "hooks are tested inside a run's sandbox, not from here",
    detail:
      "A hook is your own code, and on this install your code only runs inside an agent's sandbox.\n\n" +
      `Test it locally with\n  ${cli} hook test <name> --event '{…}'\n` +
      "or with a test run of a flow whose agent has it under hooks:, e.g.\n" +
      `  ${cli} invoke <flow> --to <project> --test --wait`,
  };
}

/** Events whose hooks run in the platform's own sandboxed engine, so a Test
 *  works on every install; any other hook's Test is refused where runs are
 *  isolated (hookTestRefusal), and the page offers no button for it. */
const IN_ENGINE: ReadonlySet<string> = new Set(["webhook.before", "run.before", "run.after", "failure.before"]);
export function hookTestableHere(on: HookDef["on"], env: Record<string, string | undefined> = process.env): boolean {
  return IN_ENGINE.has(on) || isPlatformEvent(on) || hookTestRefusal(env) === null;
}

/** A sample event per kind, for a Test sent with no event — the CLI's own
 *  samples (`foldrun hook test` with no --event), so both test the same. */
export const HOOK_SAMPLE: Record<HookDef["on"], Record<string, unknown>> = {
  "tool.before": { tool: { name: "Bash", input: { command: "ls" } } },
  "tool.after": { tool: { name: "Bash", input: { command: "ls" }, result: "agent.md\n" } },
  "agent.before": { prompt: "Find three sources." },
  "agent.after": { reply: "Done." },
  "webhook.before": { method: "POST", url: "https://example.com/v1/inbound/webhook_example", headers: { "content-type": "application/json" }, body: '{"event":"test"}', secrets: {} },
  "run.before": { door: "rest", account: "acme", project: "sales", target: { kind: "flow", name: "leads" }, caller: { kind: "person", id: "u_1", email: "ana@example.com" }, task: "Find three leads.", taskTruncated: false, inputs: [], test: true },
  "model.before": { call: 2, after_tools: ["Read"] },
  "model.after": { call: 1, model: "claude-sonnet-5-5", stop_reason: "tool_use", text: "Let me read it.", tool_calls: [{ name: "Read", input: { file_path: "notes.md" } }] },
  "subagent.before": { delegation: { agent: "researcher", task: "Find three sources.", sandbox: "shared" } },
  "subagent.after": { delegation: { agent: "researcher", task: "Find three sources.", sandbox: "shared" }, result: "Three sources: …" },
  "memory.before": { memory: { path: "memory/prices.md", tool: "Write", content: "Prices rise in May." } },
  "compaction.before": { trigger: "auto", calls: 40 },
  "run.after": { account: "acme", project: "sales", run_id: "run-test", target: { kind: "flow", name: "leads" }, status: "completed", stopped: false, test: true, summary: "Found three leads.", startedAt: "2026-12-13T09:00:00.000Z", finishedAt: "2026-12-13T09:02:00.000Z", costUsd: 0.12, agents: [{ agent: "researcher", status: "completed", attempts: 1 }] },
  "failure.before": { account: "acme", project: "sales", run_id: "run-test", target: { kind: "flow", name: "leads" }, agent: "researcher", at: 1, attempt: 1, attempts: 3, next: "retry", error: "the API said 401 Unauthorized", test: true },
  "approval.before": { account: "acme", project: "sales", run_id: "run-test", target: { kind: "flow", name: "leads" }, gate: { kind: "approve", agent: "publisher", at: 3 }, decision: "approve", by: { email: "bo@example.com", role: "editor", via: "by a human" }, startedBy: "ana@example.com", note: "Looks right.", test: true },
  "approval.after": { account: "acme", project: "sales", run_id: "run-test", target: { kind: "flow", name: "leads" }, gate: { kind: "approve", agent: "publisher", at: 3 }, decision: "approve", by: { email: "bo@example.com", role: "editor", via: "by a human" }, startedBy: "ana@example.com", note: "Looks right.", test: true },
  "secret.before": { account: "acme", project: "sales", run_id: "run-test", agent: "researcher", target: { kind: "flow", name: "leads" }, test: true, secret: "CRM_TOKEN", host: "api.crm.example", method: "POST", path: "/v1/contacts" },
  "network.before": { account: "acme", project: "sales", run_id: "run-test", agent: "researcher", target: { kind: "flow", name: "leads" }, test: true, host: "api.crm.example", port: 443 },
  "notify.before": { account: "acme", project: "sales", kind: "run", status: "failed", channel: "webhook", to: "hooks.slack.com", run_id: "run-test", flow: "leads", body: { text: "✗ leads failed at researcher — sales/run-test · $0.0400", status: "failed" }, test: true },
  "deploy.before": { account: "acme", project: "sales", door: "deploy", by: { name: "ana@example.com", role: "editor", person: true }, commit: null, isNew: false, files: { added: ["flows/weekly.md"], updated: ["AGENTS.md"], removed: [], truncated: false } },
  "deploy.after": { account: "acme", project: "sales", door: "deploy", by: { name: "ana@example.com", role: "editor", person: true }, commit: null, isNew: false, files: { added: ["flows/weekly.md"], updated: ["AGENTS.md"], removed: [], truncated: false } },
};

/** The whole event a Test hands the hook: the fields every step's event
 *  carries, with no run behind them, under what the caller sent. */
export function testEvent(def: Pick<HookDef, "name" | "on">, workspace: string, sent: Record<string, unknown> | undefined): Record<string, unknown> {
  const given = sent && Object.keys(sent).length ? sent : HOOK_SAMPLE[def.on];
  return { event: def.on, hook: def.name, run_id: null, step: null, agent: null, workspace, ...given };
}
