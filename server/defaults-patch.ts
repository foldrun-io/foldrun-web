// Parse settings PATCH bodies into AGENTS.md frontmatter.

import { isIntlZone } from "@/components/trigger-timezone";
import { DEPLOY_BLOCKS, NOTIFY_EVENTS, timedBudget, type Budget } from "@/components/defaults-model";
import { $t } from "@/i18n";
import { budgetProblem } from "../../foldrun-core/src/budget.ts";
import { parseTelemetry } from "../../foldrun-core/src/otel-config.ts";
import { parseAlerts } from "../../foldrun-core/src/alerts.ts";
import { parseJudge } from "../../foldrun-core/src/judge-verdict.ts";
import { EFFORT_LEVELS, resolveEffort } from "../../foldrun-core/src/model-names.ts";
import { frontmatterProblems } from "../../foldrun-core/src/frontmatter-schema.ts";
import { readCompute, quantityMi } from "../../foldrun-core/src/resources.ts";

/** The AGENTS.md keys each scope's settings PATCH writes (`defaultsPatch`
 *  reads them all; a workspace's route takes this subset). The rest are
 *  written in the file itself. */
export const ACCOUNT_PATCHABLE = ["model", "effort", "timezone", "budget", "concurrency", "compute", "notify", "deploy_block", "network_enforce", "telemetry", "owner", "alerts", "judge"] as const;
export const WORKSPACE_PATCHABLE = ["model", "effort", "timezone", "budget", "compute", "notify", "network_enforce", "owner", "alerts", "judge"] as const;

/** A GiB figure as the file reads it: 8 → 8Gi, 1.5 → 1536Mi. */
const gib = (v: unknown) => {
  const g = Number(v);
  return Number.isFinite(g) && g > 0 ? (Number.isInteger(g) ? $t("components.defaults-model.gi", { g: String(g) }) : $t("components.defaults-model.mi", { v0: String(Math.round(g * 1024)) })) : String(v);
};

/**
 * `compute` from a settings PATCH — { vcpu?, memGiB?, diskGiB? } (numbers;
 * null or empty drops one), or null for none — merged over what the file
 * says (`current`): a key the caller did not send is kept, so a client that
 * knows only vcpu and memGiB never erases a disk figure (27 Oct 2026, Codex
 * review). Written as the file reads it: {vcpu: 4, memory: 8Gi, disk: 40Gi}.
 * Also the flow PATCH's, for a run's pool.
 */
export function computePatch(c: unknown, current: unknown): { value: Record<string, unknown> | null } | { error: string } {
  if (c === null || c === "") return { value: null };
  if (typeof c !== "object" || Array.isArray(c)) return { error: $t("components.defaults-model.computeMustBeVcpuMemgibDiskgib") };
  const o = c as Record<string, unknown>;
  const blank = (v: unknown) => v === null || v === "";
  const out: Record<string, unknown> = current && typeof current === "object" && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {};
  for (const [from, to] of [["vcpu", "vcpu"], ["memGiB", "memory"], ["diskGiB", "disk"]] as const) {
    if (!(from in o)) continue;
    if (blank(o[from])) delete out[to];
    else out[to] = from === "vcpu" ? Number(o[from]) : gib(o[from]);
  }
  const { problems } = readCompute(out);
  if (problems.length) return { error: `compute: ${problems.join("; ")}` };
  for (const k of ["memory", "disk"] as const) {
    if (out[k] !== undefined && !Number.isFinite(quantityMi(out[k]))) return { error: $t("components.defaults-model.computeMustBeANumberOf", { v0: String(k === "memory" ? "memGiB" : "diskGiB") }) };
  }
  return { value: Object.keys(out).length ? out : null };
}

/**
 * A form's body as frontmatter keys. Only the keys present are touched;
 * null clears one. Returns the first thing wrong rather than a partial
 * write — a budget of "abc" must not clear the budget.
 */
/** `current`: the file's frontmatter now, which a nested key (compute) is
 *  merged over. */
export function defaultsPatch(body: Record<string, unknown>, current?: Record<string, unknown>): { keys: Record<string, unknown | null> } | { error: string } {
  const keys: Record<string, unknown | null> = {};
  if ("model" in body) {
    const model = typeof body.model === "string" ? body.model.trim() : body.model;
    if (model === null || model === "") keys.model = null;
    else {
      const [problem] = frontmatterProblems("agents-md", { model });
      if (problem) return { error: problem.message };
      keys.model = model;
    }
  }
  if ("effort" in body) {
    const effort = body.effort;
    if (effort === null || effort === "") keys.effort = null;
    else {
      if (!resolveEffort(effort)) return { error: $t("components.defaults-model.invalidEffort", { levels: EFFORT_LEVELS.join(", ") }) };
      keys.effort = (effort as string).trim();
    }
  }
  if ("timezone" in body) {
    const tz = body.timezone;
    if (tz === null || tz === "") keys.timezone = null;
    else if (!isIntlZone(tz)) return { error: $t("components.defaults-model.isNotAnIanaTimeZone", { v0: String(String(tz)) }) };
    else keys.timezone = tz;
  }
  if ("budget" in body) {
    // A number, "<number>/<day|week|month>", { usd, period }, or nothing.
    // Written back in the grammar the file reads — `60` alone for a month,
    // `60/day` otherwise — so the file stays something a person can read.
    const b = body.budget;
    const raw = b && typeof b === "object" ? `${(b as Budget).usd}/${(b as Budget).period}` : b;
    if (raw === null || raw === "" || raw === undefined) keys.budget = null;
    else {
      const problem = budgetProblem(raw, ["day", "week", "month"]);
      if (problem) return { error: problem };
      const parsed = timedBudget(raw);
      if (!parsed) keys.budget = null;
      else {
        const usd = Math.round(parsed.usd * 100) / 100;
        keys.budget = parsed.period === "month" ? usd : `${usd}/${parsed.period}`;
      }
    }
  }
  if ("concurrency" in body) {
    const c = body.concurrency;
    if (c === null || c === "") keys.concurrency = null;
    else {
      const n = typeof c === "number" ? c : Number(c);
      if (!Number.isInteger(n) || n < 1 || n > 64) return { error: $t("components.defaults-model.concurrencyMustBeAWholeNumber") };
      keys.concurrency = n;
    }
  }
  if ("compute" in body) {
    const c = computePatch(body.compute, current?.compute);
    if ("error" in c) return c;
    keys.compute = c.value;
  }
  if ("notify" in body) {
    const n = body.notify;
    if (n === null) keys.notify = null;
    else if (!n || typeof n !== "object") return { error: $t("components.defaults-model.notifyMustBeUrlEmailEvents") };
    else {
      const o = n as Record<string, unknown>;
      const url = typeof o.url === "string" ? o.url.trim() : "";
      const email = typeof o.email === "string" ? o.email.trim() : "";
      if (!url && !email) return { error: $t("components.defaults-model.notifyNeedsAWebhookUrlAn") };
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: $t("components.defaults-model.isNotAnEmailAddress", { email: String(email) }) };
      if (url && !/^(https?:\/\/|\$\{[A-Z][A-Z0-9_]*\})/.test(url)) return { error: $t("components.defaults-model.theWebhookUrlMustStartWith") };
      const events = Array.isArray(o.events) ? o.events.filter((e): e is string => typeof e === "string" && (NOTIFY_EVENTS as readonly string[]).includes(e)) : [];
      if (events.length === 0) return { error: $t("components.defaults-model.pickAtLeastOneEventTo") };
      keys.notify = { ...(url ? { url } : {}), ...(email ? { email } : {}), events };
    }
  }
  if ("deploy_block" in body) {
    const d = body.deploy_block;
    if (d === null || d === "") keys.deploy_block = null;
    else if (typeof d !== "string" || !(DEPLOY_BLOCKS as readonly string[]).includes(d)) return { error: $t("components.defaults-model.deployBlockIsNot", { v0: String(DEPLOY_BLOCKS.join(", ")), v1: String(String(d)) }) };
    else keys.deploy_block = d;
  }
  if ("network_enforce" in body) {
    // Off is the key removed, so the file only ever says the one word that
    // changes something.
    const v = body.network_enforce;
    if (v === null || v === false) keys.network_enforce = null;
    else if (v === true) keys.network_enforce = true;
    else return { error: $t("components.defaults-model.networkEnforceIsTrueOrFalse", { v0: String(String(v)) }) };
  }
  if ("telemetry" in body) {
    // { otlp, headers } as AGENTS.md takes it, or null to stop sending.
    const t = body.telemetry;
    if (t === null) keys.telemetry = null;
    else {
      const { config, problems } = parseTelemetry(t);
      if (!config) return { error: problems[0] ?? $t("components.defaults-model.telemetryNeedsOtlpAnHttpsUrl") };
      keys.telemetry = { otlp: config.endpoint, ...(Object.keys(config.headers).length ? { headers: config.headers } : {}) };
    }
  }
  if ("owner" in body) {
    const o = body.owner;
    if (o === null || o === "") keys.owner = null;
    else if (typeof o !== "string" || o.trim().length > 200) return { error: $t("components.defaults-model.ownerIsAPersonSEmail") };
    else keys.owner = o.trim();
  }
  if ("alerts" in body) {
    // What the form sends: only the thresholds set; empty or null clears.
    const a = body.alerts;
    if (a === null) keys.alerts = null;
    else if (!a || typeof a !== "object" || Array.isArray(a)) return { error: $t("components.defaults-model.alertsIsABlockOfThresholds") };
    else {
      // Blank fields are left out; `new_host: false` and an empty block are
      // kept — at a workspace `{}` is "no alerts here", null "the account's".
      const cleaned = Object.fromEntries(Object.entries(a as Record<string, unknown>).filter(([, v]) => v !== "" && v !== null && v !== undefined));
      const { problems } = parseAlerts(cleaned);
      if (problems.length) return { error: problems[0]! };
      keys.alerts = cleaned;
    }
  }
  if ("judge" in body) {
    const j = body.judge;
    if (j === null) keys.judge = null;
    else {
      // An empty field in the form is "unset", not a value.
      const given = j && typeof j === "object" && !Array.isArray(j) ? Object.fromEntries(Object.entries(j as Record<string, unknown>).filter(([, v]) => v !== "" && v !== null && v !== undefined)) : j;
      const read = parseJudge(given);
      if (read.problems.length) return { error: read.problems[0]! };
      keys.judge = read.model || read.effort ? { ...(read.model ? { model: read.model } : {}), ...(read.effort ? { effort: read.effort } : {}) } : null;
    }
  }
  if (Object.keys(keys).length === 0) return { error: $t("components.defaults-model.nothingToChangeSendTimezoneBudget") };
  return { keys };
}
