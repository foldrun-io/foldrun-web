// A workspace's policy keys — what its AGENTS.md frontmatter sets for the
// whole workspace: the budget, where to notify, network_enforce, telemetry…
// — are an admin's to change (project:manage), on every way into the file.
//
// PATCH /v1/projects/<ws> always asked for project:manage. But an editor
// may write AGENTS.md itself — PUT /source, a deploy, an import, a restore —
// and until 30 Oct 2026 each of those took the same keys with
// project:write alone: an editor lifted the budget, turned network_enforce
// off, or pointed notify:/telemetry: (whose ${NAME} placeholders the platform
// fills from the vault) at a host of their own. Every path that writes a
// workspace's AGENTS.md now compares the keys before and after through this
// one check, so the rule is the same whichever door is used.
//
// The prose too, since 7 Dec 2026 (owner: "org/team and project locked by
// permission management, they can't overwrite it"; engineering-governance
// plan, Instruction levels I1): the body of a workspace's AGENTS.md is the
// project's instructions — every agent and every coding agent on the
// project reads it — so changing one sentence of it is an admin's, as a
// policy key is. Compared as the runner reads it (runner.ts readAgentsMd):
// the CLI's managed block for coding tools is not part of it, and a file
// that is missing or does not parse has none. Every other key stays an
// editor's.
//
// The account's AGENTS.md has two writers, PATCH /v1/organization/defaults (its keys) and
// PUT /v1/organization/agents-md (the whole file), both needing project:manage
// over every workspace (requireAccountWide).

import { opsLog } from "@/lib/ops-log.ts";
import fs from "node:fs";
import path from "node:path";
import { configMatter } from "@/lib/matter";
import { withoutAgentRules } from "@/lib/runner";
import { accountDir, listWorkspaces, workspaceDir } from "@/lib/store";
import { libraryDir } from "@/lib/library";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { secretSites } from "@/lib/secrets";
import { a2aTree, a2aWriteEffect, flowSecretCode, secretCodeSentence, type A2aTree, type TreeFile } from "@/lib/a2a-reach";
import { audit, type AuditAction } from "./audit.ts";
import { can } from "@/platform/permissions.ts";
import { refuseInternalUrl } from "@/platform/ssrf";
import { guardsUntrustedUrls } from "@/lib/platform";
import { schemaKindOf } from "@/lib/frontmatter-fields";
import { readRemotes } from "@/lib/a2a-remotes";
import { ApiError } from "./api.ts";
import { PlanLimitRefused, assertSwitch, cronShortestGapMinutes, enforcedLimits, minScheduleMinutes, allowedOf, countHasRoom } from "@/platform/plan-limits";
import { parseCron } from "@/lib/cron";
import { snapshotFiles } from "@/lib/workspace-revisions";
import { db } from "@/platform/db";
import type { Actor } from "./auth.ts";

/** Project-wide policy protected on every file-write route. Editors may
 *  change model and effort defaults. Keys grouped under job blocks such as
 *  `governance: { budget }` count too: configMatter folds them. */
export const WORKSPACE_POLICY_KEYS: readonly string[] = ["timezone", "budget", "compute", "notify", "network_enforce", "owner", "alerts", "judge", "telemetry"];

/** The two names the workspace's config is read from, in the runtime's
 *  order (core agents-md.ts readAgentsMdKeys): AGENTS.md, else project.md. */
const CONFIG_FILES = ["AGENTS.md", "project.md"] as const;

/** Frontmatter as the runtime reads it: a file that is missing or does not
 *  parse configures nothing ({}), so a broken file that drops a budget is a
 *  change to the budget. */
function keysOf(text: string | null): Record<string, unknown> {
  if (text === null) return {};
  try {
    const data = configMatter(text).data;
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The project's instructions as the runner reads them (runner.ts
 *  readAgentsMd): the body without the CLI's managed block, trimmed; none
 *  for a file that is missing or does not parse. Line endings do not count. */
export function instructionsOf(text: string | null): string {
  if (text === null) return "";
  try {
    return withoutAgentRules(configMatter(text.replace(/\r\n/g, "\n")).content).trim();
  } catch {
    return "";
  }
}

/** Does a write change the project's instructions (the AGENTS.md prose)? */
export function instructionsChanged(before: string | null, after: string | null): boolean {
  return instructionsOf(before) !== instructionsOf(after);
}

/** Same value, whatever order a mapping's keys were written in. */
function stable(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}

/** Which policy keys differ between two texts of a workspace's AGENTS.md
 *  (null: no file). Added, removed and changed all count. */
export function changedPolicyKeys(before: string | null, after: string | null, keys: readonly string[] = WORKSPACE_POLICY_KEYS): string[] {
  const a = keysOf(before);
  const b = keysOf(after);
  return keys.filter((k) => stable(a[k]) !== stable(b[k]));
}

/** Is `rel` the path `removed` names, or inside it (a folder removed)? */
function isUnder(rel: string, removed: string): boolean {
  const g = path.normalize(removed).replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return g === "." || g === "" || rel === g || rel.startsWith(`${g}/`);
}

/** A file list as a deploy writes it: paths normalised, the last of two
 *  entries for one path winning. */
function shippedMap(files: { path: string; content: string }[]): Map<string, string> {
  return new Map(files.map((f) => [path.normalize(f.path).replaceAll("\\", "/"), f.content]));
}

/**
 * The workspace's config text now and after a write.
 *
 *   replace  the files ARE the new tree (a deploy, a restore): an AGENTS.md
 *            they do not carry is removed.
 *   merge    the files are written over the tree (a save, an import): one
 *            they do not carry stays as it is.
 */
export function configBeforeAfter(
  tenant: string,
  workspace: string,
  files: { path: string; content: string }[],
  mode: "replace" | "merge",
  removed: string[] = [],
): { before: string | null; after: string | null } {
  const dir = workspaceDir(tenant, workspace);
  const onDisk = (rel: string): string | null => {
    try {
      return fs.readFileSync(path.join(dir, rel), "utf8");
    } catch {
      return null;
    }
  };
  const shipped = shippedMap(files);
  const pick = (get: (rel: string) => string | null | undefined): string | null => {
    for (const name of CONFIG_FILES) {
      const text = get(name);
      if (typeof text === "string") return text;
    }
    return null;
  };
  const before = pick(onDisk);
  // A path a delete or a rename removes is gone in a merge, as a deploy's
  // missing file is in a replace (5 Nov 2026: DELETE /source had no check).
  const gone = (rel: string) => removed.some((r) => isUnder(rel, r));
  const after = mode === "replace" ? pick((rel) => shipped.get(rel)) : pick((rel) => shipped.get(rel) ?? (gone(rel) ? null : onDisk(rel)));
  return { before, after };
}

/**
 * Refuse (403) a write that would change a policy key of the workspace's
 * AGENTS.md when the caller may not manage the workspace. The sentence names
 * each key, so the editor knows what to leave alone or whom to ask.
 */
export function assertMayChangeWorkspacePolicy(
  actor: Pick<Actor, "role">,
  tenant: string,
  workspace: string,
  files: { path: string; content: string }[],
  mode: "replace" | "merge",
  opts: { removed?: string[] } = {},
): PolicyEvent[] {
  assertRemoteCardsAllowed(tenant, workspace, files);
  const admin = can(actor.role, "project:manage");
  // A flow's `a2a:` — whether outside agents may call it — is the
  // workspace's policy too (1 Nov 2026): publishing a flow opens it to every
  // A2A key that names it, an admin's decision, by every door into the file.
  if (!admin) {
    const published = changedFlowPublications(tenant, workspace, files, mode);
    if (published.length) {
      throw new ApiError(
        `this would change a2a: in ${published.join(", ")} — whether outside agents may call ${published.length === 1 ? "that flow" : "those flows"} over A2A is the project's policy, ` +
          `and changing it needs the admin role (project:manage); your role is ${actor.role}. Leave a2a: as it is and the rest of the change goes through, or ask an admin to make it.`,
        403,
      );
    }
  }
  // What the agents behind published flows may reach (FOL-112, 5 Nov 2026):
  // an editor may not widen them, and nobody may make a published flow
  // whose agent holds a secret and runs code without an admin's accept_risk.
  const events = assertPublishedFlowsKept(actor, tenant, workspace, files, mode, opts.removed ?? []);
  // The keys are project:manage, the text instructions:write: both admin
  // today, and permissions.ts is the one place that says who.
  const mayInstruct = can(actor.role, "instructions:write");
  if (admin && mayInstruct) return events;
  const { before, after } = configBeforeAfter(tenant, workspace, files, mode, opts.removed ?? []);
  const changed = admin ? [] : changedPolicyKeys(before, after);
  const textChanged = !mayInstruct && instructionsChanged(before, after);
  if (!changed.length && !textChanged) return events;
  const list = changed.map((k) => `${k}:`).join(", ");
  if (textChanged) {
    throw refusal(
      changed.length
        ? `this would change ${list} and the instructions (the text below the frontmatter) in ${workspace}'s AGENTS.md — both are the project's to set, ` +
            `and changing them needs the admin role; your role is ${actor.role}. Leave those keys and that text as they are and the rest of the change goes through, or ask an admin to make it.`
        : `this would change ${workspace}'s instructions (the text of its AGENTS.md, below the frontmatter) — every agent and every coding agent on the project reads them, ` +
            `so changing them needs the admin role (instructions:write), and your role is ${actor.role}. ` +
            `Leave the text of AGENTS.md as it is and the rest of the change goes through, or ask an admin to make it.`,
      403,
      "instructions_locked",
    );
  }
  throw new ApiError(
    `this would change ${list} in ${workspace}'s AGENTS.md, and ${changed.length === 1 ? "that is" : "those are"} the project's policy — ` +
      `changing ${changed.length === 1 ? "it" : "them"} needs the admin role (project:manage), and your role is ${actor.role}. ` +
      `Leave ${changed.length === 1 ? "that key" : "those keys"} as ${changed.length === 1 ? "it is" : "they are"} and the rest of the change goes through, or ask an admin to make it.`,
    403,
  );
}

// ── flows published over A2A: what their agents may reach (FOL-112) ────────

/** Something an admin's write did that the audit log records: an agent of a
 *  published flow widened, a risk accepted. The caller writes them once its
 *  write has gone through (auditPolicyEvents). */
export interface PolicyEvent {
  action: Extract<AuditAction, "a2a.agent_widened" | "a2a.risk_accepted">;
  subject: string;
  detail: Record<string, unknown>;
}

/** A refusal a program can branch on: `code` rides the answer beside the
 *  sentence (api.ts refusalFields). */
function refusal(message: string, status: number, code: string): ApiError {
  return Object.assign(new ApiError(message, status), { code });
}

/** The files A2A reads of a workspace: its config, flows, agents (both
 *  layouts) and tools. Everything else is prose to this check. */
export function isA2aRelevant(rel: string): boolean {
  return (
    rel === "AGENTS.md" ||
    rel === "project.md" ||
    /^flows\/[^/]+\.md$/.test(rel) ||
    /^agents\/[^/]+\/agent\.md$/.test(rel) ||
    /^\.(?:claude|agents)\/agents\/[^/]+\.md$/.test(rel) ||
    /^tools\/(?:[^/]+\/tool|[^/]+)\.md$/.test(rel)
  );
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * The secrets of `names` that reach a sandbox: one bound to sites in the
 * vault (`foldrun secrets sites`) never does — the egress proxy fills it for
 * those sites alone — so it is no secret the answer can carry. Read from
 * the vault at each check: core's pure tree cannot see binding and counts
 * every secret, and an unbinding later goes through no write door, which
 * is why the serve path asks again before every task it starts.
 */
export function sandboxSecrets(tenant: string, workspace: string, names: string[]): string[] {
  let bound: Record<string, string[]> = {};
  try {
    bound = secretSites(tenant, names, workspace);
  } catch {
    bound = {}; // a vault that cannot be read binds nothing: count them all
  }
  return names.filter((n) => !bound[n]?.length);
}

/** The A2A-relevant files under `dir`, workspace-relative. Bounded: a
 *  folder, not a recursive walk. */
function relevantOnDisk(dir: string, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  const add = (rel: string) => {
    const t = readText(path.join(dir, rel));
    if (t !== null) out.set(prefix + rel, t);
  };
  const names = (sub: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(path.join(dir, sub), { withFileTypes: true });
    } catch {
      return [];
    }
  };
  if (!prefix) {
    add("AGENTS.md");
    add("project.md");
    for (const e of names("flows")) if (e.isFile() && e.name.endsWith(".md")) add(`flows/${e.name}`);
    for (const e of names("agents")) if (e.isDirectory()) add(`agents/${e.name}/agent.md`);
    for (const sub of [".claude/agents", ".agents/agents"]) for (const e of names(sub)) if (e.isFile() && e.name.endsWith(".md")) add(`${sub}/${e.name}`);
  }
  for (const e of names("tools")) {
    if (e.isFile() && e.name.endsWith(".md")) add(`tools/${e.name}`);
    else if (e.isDirectory()) add(`tools/${e.name}/tool.md`);
  }
  return out;
}

/** A workspace's A2A facts as they stand, with the account's library tools
 *  and network — what the serve path and the dashboard read. */
export function workspaceA2aTree(tenant: string, workspace: string): A2aTree {
  return a2aTree(a2aTreeFiles(tenant, relevantOnDisk(workspaceDir(tenant, workspace))), { accountNetwork: readAgentsMdKeys(accountDir(tenant)).network });
}

function a2aTreeFiles(tenant: string, ws: Map<string, string>): TreeFile[] {
  let lib = new Map<string, string>();
  try {
    lib = relevantOnDisk(libraryDir(tenant), "library/");
  } catch {
    // no library: nothing shared
  }
  return [...lib, ...ws].map(([p, content]) => ({ path: p, content }));
}

/**
 * The published-flow half of the policy check. Before and after are the
 * whole workspace as A2A reads it — so a change elsewhere (AGENTS.md's
 * network: or hooks:, a tool's secrets:, a Claude Code agent file that
 * becomes the one in use) counts as much as one to the agent's own file.
 *
 *   403 a2a_widening      a caller who is not an admin widens an agent of a
 *                         flow that was published (more tools, secrets,
 *                         network, a new agent behind it…);
 *   400 a2a_secret_code   anyone makes a published flow whose agent holds a
 *                         secret and runs code, with no accept_risk for it;
 *   400 a2a_accept_risk   accept_risk gains a name no agent of the flow has.
 *
 * An admin's widening and every new accept_risk come back as audit events.
 */
export function assertPublishedFlowsKept(
  actor: Pick<Actor, "role">,
  tenant: string,
  workspace: string,
  files: { path: string; content: string }[],
  mode: "replace" | "merge",
  removed: string[] = [],
): PolicyEvent[] {
  const shipped = shippedMap(files);
  // Nothing A2A reads is touched, and nothing is removed: the common save
  // (knowledge, a skill, prose) costs no reading.
  if (mode === "merge" && !removed.length && ![...shipped.keys()].some(isA2aRelevant)) return [];
  const dir = workspaceDir(tenant, workspace);
  const disk = relevantOnDisk(dir);
  const isGone = (rel: string) => removed.some((r) => isUnder(rel, r));
  const next = new Map<string, string>();
  if (mode === "merge") for (const [rel, text] of disk) if (!isGone(rel)) next.set(rel, text);
  for (const [rel, text] of shipped) if (isA2aRelevant(rel)) next.set(rel, text);
  const accountNetwork = readAgentsMdKeys(accountDir(tenant)).network;
  const effect = a2aWriteEffect(a2aTree(a2aTreeFiles(tenant, disk), { accountNetwork }), a2aTree(a2aTreeFiles(tenant, next), { accountNetwork }));

  if (effect.widened.length && !can(actor.role, "project:manage")) {
    const said = effect.widened.slice(0, 3).map((w) => `${w.agent} behind ${w.flow} (${w.what.join("; ")})`);
    opsLog("warn", "a2a.widening_refused", { tenant, workspace, count: effect.widened.length });
    throw refusal(
      `this would widen what ${said.join(", ")}${effect.widened.length > 3 ? `, and ${effect.widened.length - 3} more` : ""} may reach — ` +
        `${effect.widened.length === 1 ? "that flow is" : "those flows are"} published over A2A, and an admin approved what ${effect.widened.length === 1 ? "its agents" : "their agents"} could do when publishing. ` +
        `Widening that needs the admin role (project:manage); your role is ${actor.role}. Leave those agents' tools, secrets, network, hooks and flow lines as they are and the rest of the change goes through, or ask an admin to make it.`,
      403,
      "a2a_widening",
    );
  }
  if (effect.stale.length) {
    const s = effect.stale[0]!;
    throw refusal(
      `a2a: accept_risk in ${s.flow} names ${s.agents.join(", ")}, which ${s.flow} never calls — an acceptance names an agent of the flow, so it never waits to cover whatever is given that name next. Take ${s.agents.length === 1 ? "it" : "them"} out`,
      400,
      "a2a_accept_risk",
    );
  }
  effect.unaccepted = effect.unaccepted.map((e) => ({ ...e, secrets: sandboxSecrets(tenant, workspace, e.secrets) })).filter((e) => e.secrets.length);
  if (effect.unaccepted.length) {
    const said = effect.unaccepted.slice(0, 3).map((e) => secretCodeSentence(e.flow, e));
    const first = effect.unaccepted[0]!;
    throw refusal(
      `${said.join("; ")}${effect.unaccepted.length > 3 ? `; and ${effect.unaccepted.length - 3} more` : ""}. ` +
        `Take Bash away from ${first.agent} (disallowedTools: [Bash]) or the secret (or bind it to its sites so it never enters the sandbox), ` +
        `or have an admin accept the risk: a2a: accept_risk: [${first.agent}] in ${first.flow} — \`foldrun a2a publish ${first.flow} --accept-risk ${first.agent}\`, or the flow's Publish over A2A control.`,
      400,
      "a2a_secret_code",
    );
  }
  const events: PolicyEvent[] = [];
  for (const w of effect.widened) events.push({ action: "a2a.agent_widened", subject: `${workspace}/${w.flow}`, detail: { workspace, flow: w.flow, agent: w.agent, widened: w.what } });
  for (const a of effect.accepted) events.push({ action: "a2a.risk_accepted", subject: `${workspace}/${a.flow}`, detail: { workspace, flow: a.flow, agent: a.agent, secrets: a.secrets, runsCode: true } });
  return events;
}

/** The secret-and-code exposures of one published flow as it stands — what
 *  the serve path refuses new tasks for until an admin accepts them. */
export function unacceptedExposures(tenant: string, workspace: string, flow: string) {
  return flowSecretCode(workspaceA2aTree(tenant, workspace), flow)
    .filter((e) => !e.accepted)
    .map((e) => ({ ...e, secrets: sandboxSecrets(tenant, workspace, e.secrets) }))
    .filter((e) => e.secrets.length);
}

/** Write what an admin's write did to the audit log — after the write, so
 *  the log never says something happened that did not. Best-effort like
 *  every audit() line: the durable record is the flow and agent files'
 *  own revisions (who, when, the diff), which the write itself made. */
export async function auditPolicyEvents(events: PolicyEvent[], by: string, tenant: string): Promise<void> {
  for (const e of events) await audit(e.action, { actor: by, tenant, subject: e.subject, detail: e.detail });
}

/** A flow file, workspace-relative: flows/<name>.md, the one place a flow
 *  is read from (core schemaKindOf). */
const FLOW_FILE = /^flows\/[^/]+\.md$/;

/** A flow's `a2a:` as the runtime would read it: absent, or a file that
 *  does not parse, publishes nothing. */
function a2aOf(text: string | null): unknown {
  return keysOf(text).a2a;
}

/**
 * The flow files whose `a2a:` a write would change. A flow file the write
 * removes is not one: removing the flow unpublishes it — less open, never
 * more — which an editor may do, as DELETE /source lets them. Every other
 * change counts, publishing and unpublishing alike, as a policy key's does.
 */
export function changedFlowPublications(
  tenant: string,
  workspace: string,
  files: { path: string; content: string }[],
  _mode: "replace" | "merge",
): string[] {
  const dir = workspaceDir(tenant, workspace);
  const out: string[] = [];
  for (const [rel, content] of shippedMap(files)) {
    if (!FLOW_FILE.test(rel)) continue;
    let before: string | null = null;
    try {
      before = fs.readFileSync(path.join(dir, rel), "utf8");
    } catch {
      before = null;
    }
    if (stable(a2aOf(before)) !== stable(a2aOf(content))) out.push(rel);
  }
  return out.sort();
}

/**
 * Refuse (400) a write that adds or changes a `remotes:` card at a private,
 * loopback or cluster address on an install that guards untrusted URLs — the
 * same early refusal Settings → Models gives a provider's base URL. Whoever
 * writes it: no role makes such a card callable. A card the file already had
 * is left to the run, which refuses it too (platform checkUntrustedUrl), so a
 * workspace saved before this check still deploys.
 */
export function assertRemoteCardsAllowed(tenant: string, workspace: string, files: { path: string; content: string }[]): void {
  if (!guardsUntrustedUrls()) return;
  const dir = workspaceDir(tenant, workspace);
  const refused: string[] = [];
  for (const [rel, content] of shippedMap(files)) {
    if (schemaKindOf(rel) !== "agent") continue;
    let before: string | null = null;
    try {
      before = fs.readFileSync(path.join(dir, rel), "utf8");
    } catch {
      before = null;
    }
    const had = new Set(readRemotes(keysOf(before).remotes).remotes.map((r) => r.card));
    for (const r of readRemotes(keysOf(content).remotes).remotes) {
      if (had.has(r.card)) continue;
      const why = refuseInternalUrl(r.card);
      if (why) refused.push(`${rel}: ${r.name} — ${why}`);
    }
  }
  if (!refused.length) return;
  opsLog("warn", "a2a.remotes_refused", { tenant, workspace, count: refused.length });
  throw new ApiError(
    `this platform does not call private or internal addresses — remotes: ${refused.join("; ")}. Point card: at the remote agent's public https address`,
    400,
  );
}

// ── plan limits on a write: schedules and A2A (FOL-713 step 6) ──────────────

/** A flow's schedule as the scheduler reads it: its cron when `trigger:
 *  schedule` names one, else null. */
function scheduleOf(text: string | null): string | null {
  const k = keysOf(text);
  return k.trigger === "schedule" && typeof k.schedule === "string" && k.schedule.trim() ? k.schedule.trim() : null;
}
const publishes = (text: string | null): boolean => {
  const a = keysOf(text).a2a;
  return Boolean(a && typeof a === "object" && (a as { publish?: unknown }).publish === true);
};

/** The account's scheduled flows and the ones published over A2A, on this
 *  pod's copy (GET /v1/organization/limits). */
export function flowCounts(tenant: string): { scheduled: number; published: number } {
  let scheduled = 0;
  let published = 0;
  for (const w of listWorkspaces(tenant)) {
    const dir = path.join(workspaceDir(tenant, w.name), "flows");
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of names) {
      let text: string | null = null;
      try {
        text = fs.readFileSync(path.join(dir, f), "utf8");
      } catch {
        continue;
      }
      if (scheduleOf(text)) scheduled++;
      if (publishes(text)) published++;
    }
  }
  return { scheduled, published };
}

/** The scheduled flows of the account's other projects, on this pod's copy. */
function scheduledElsewhere(tenant: string, workspace: string): number {
  let n = 0;
  for (const w of listWorkspaces(tenant)) {
    if (w.name === workspace) continue;
    const dir = path.join(workspaceDir(tenant, w.name), "flows");
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of names) {
      try {
        if (scheduleOf(fs.readFileSync(path.join(dir, f), "utf8"))) n++;
      } catch {
        // unreadable: not a schedule the scheduler could read either
      }
    }
  }
  return n;
}

/**
 * Refuse (402 plan_limit) a write that would, under the account's plan:
 * add a scheduled flow past its count, give a flow a schedule closer than
 * its shortest gap, or publish a flow over A2A on a plan without it. Every
 * door that writes flow files asks, after assertMayChangeWorkspacePolicy, with
 * the same files and mode. A flow already scheduled may be edited while it
 * keeps within the gap, and nothing that only removes or unpublishes is
 * ever refused (a downgrade must not stop a person tidying up). The
 * scheduler holds the same limits when it fires (scheduler.ts).
 */
export async function assertPlanLimitsOnWrite(
  tenant: string,
  workspace: string,
  files: { path: string; content: string }[],
  mode: "replace" | "merge",
  opts: { removed?: string[] } = {},
): Promise<void> {
  const shipped = shippedMap(files);
  const removed = opts.removed ?? [];
  // Nothing about flows changes: no plan is read.
  if (mode === "merge" && ![...shipped.keys()].some((rel) => FLOW_FILE.test(rel))) return;
  const limits = await enforcedLimits(tenant, { fresh: true });
  if (!limits) return;
  const dir = workspaceDir(tenant, workspace);
  const onDisk = new Map<string, string>();
  try {
    for (const f of fs.readdirSync(path.join(dir, "flows"))) {
      if (!f.endsWith(".md")) continue;
      try {
        onDisk.set(`flows/${f}`, fs.readFileSync(path.join(dir, "flows", f), "utf8"));
      } catch {
        // unreadable now: read as absent
      }
    }
  } catch {
    // no flows folder yet
  }
  const after = new Map<string, string>();
  if (mode === "merge") for (const [rel, text] of onDisk) if (!removed.some((r) => isUnder(rel, r))) after.set(rel, text);
  for (const [rel, text] of shipped) if (FLOW_FILE.test(rel)) after.set(rel, text);

  // A2A: a flow that publishes now and did not before.
  for (const [rel, text] of after) if (publishes(text) && !publishes(onDisk.get(rel) ?? null)) assertSwitch(limits, "a2a_publish");

  await assertScheduleLimits(limits, onDisk, after, () => scheduledElsewhere(tenant, workspace));
}

/** A move brings in new schedules, while inherited A2A publications need review.
 * Count other projects from the durable heads while the move holds the project cap lock. */
export async function assertMoveScheduleLimits(tenant: string, workspace: string, files: { path: string; content: string }[]) {
  const limits = await enforcedLimits(tenant, { fresh: true });
  if (!limits) return;
  const after = new Map(files.filter(({ path }) => FLOW_FILE.test(path)).map(({ path, content }) => [path, content]));
  await assertScheduleLimits(limits, new Map(), after, async () => {
    const { rows } = await db()!.query<{ workspace: string; revision_id: string }>(
      "SELECT workspace, revision_id FROM workspace_heads WHERE tenant=$1 AND workspace<>$2 AND workspace NOT LIKE '@%' AND scope='workspace'",
      [tenant, workspace],
    );
    let count = 0;
    for (const head of rows) {
      const files = await snapshotFiles(tenant, head.workspace, head.revision_id, "flows");
      if (!files) throw new Error("A destination project revision could not be read.");
      count += files.filter(({ path, content }) => FLOW_FILE.test(path) && scheduleOf(content)).length;
    }
    return count;
  });
}

async function assertScheduleLimits(
  limits: NonNullable<Awaited<ReturnType<typeof enforcedLimits>>>,
  onDisk: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  elsewhere: () => number | Promise<number>,
) {
  // The shortest gap: every schedule this write adds or changes.
  const min = minScheduleMinutes(limits);
  const newly: string[] = [];
  for (const [rel, text] of after) {
    const cron = scheduleOf(text);
    if (!cron) continue;
    const was = scheduleOf(onDisk.get(rel) ?? null);
    if (!was) newly.push(rel);
    if (min !== null && cron !== was) {
      const parsed = parseCron(cron);
      const gap = parsed ? cronShortestGapMinutes(parsed) : Infinity;
      if (gap < min) {
        throw new PlanLimitRefused(limits, "schedule_min_minutes", null, {
          needed: gap,
          what: `${rel} runs "${cron}", ${gap} minute${gap === 1 ? "" : "s"} apart at its closest, and this plan runs a schedule at most every ${min} minutes`,
        });
      }
    }
  }
  // The count: only when this write adds a schedule.
  const allowed = allowedOf(limits, "scheduled_flows");
  if (!newly.length || typeof allowed !== "number") return;
  const total = (await elsewhere()) + [...after.values()].filter((t) => scheduleOf(t)).length;
  // No count in the refusal: it is the whole account's, which a member held
  // to some projects is not shown (GET /v1/organization/limits; Codex code r1 #12).
  if (!countHasRoom(allowed, total, 0)) throw new PlanLimitRefused(limits, "scheduled_flows", null, { needed: total });
}
