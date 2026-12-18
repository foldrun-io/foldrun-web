// AGENTS.md defaults and the constants shared by the settings forms.

import { parseBudget, type Budget } from "../../foldrun-core/src/budget.ts";
import { parseTelemetry, type TelemetryConfig } from "../../foldrun-core/src/otel-config.ts";
import { parseAlerts } from "../../foldrun-core/src/alerts.ts";
import { parseJudge } from "../../foldrun-core/src/judge-verdict.ts";
import { readCompute } from "../../foldrun-core/src/resources.ts";

/** `alerts:` as written — the form shows and saves the words a person typed
 *  (`30%`), not the parsed fraction. */
export type Alerts = Partial<Record<"failure_rate" | "min_runs" | "credits_day" | "run_minutes" | "stale_days" | "cost_spike" | "runs_per_hour", string | number>> & { new_host?: boolean };
export const ALERT_KEYS = ["failure_rate", "min_runs", "credits_day", "run_minutes", "stale_days", "cost_spike", "runs_per_hour", "new_host"] as const;

export interface Judge {
  model?: string;
  effort?: string;
}

export type { TelemetryConfig };

export type { Budget };

export interface Notify {
  url?: string;
  email?: string;
  events: string[];
  /** The account's notify: as shown to a caller limited to some workspaces:
   *  a webhook URL is set, and is not shown (accountDefaultsFor). */
  hidden?: true;
}

export interface Defaults {
  model: string | null;
  effort: string | null;
  timezone: string | null;
  /** A cap over a day, week or month, or null for no limit. */
  budget: Budget | null;
  /** Account only: how many runs may drive at once. Null means the
   *  install's plan number, or no cap. */
  concurrency: number | null;
  notify: Notify | null;
  /** deploy_block: (FOL-58) — what a deploy refuses beyond its own checks.
   *  Null when unset, which reads as none. */
  deployBlock: DeployBlock | null;
  /** network_enforce: — true refuses a site off a step's network: list
   *  rather than only naming it. False when unset. */
  networkEnforce: boolean;
  /** telemetry: — where each run goes as an OpenTelemetry trace. Header
   *  values are as written: `${NAME}` for a vault secret, never its value. */
  telemetry: (TelemetryConfig & { hidden?: true }) | null;
  /** owner: — who answers for every agent and flow here that names none. */
  owner: string | null;
  /** alerts: — the thresholds that tell notify:, as written. */
  alerts: Alerts | null;
  /** judge: — the model every grader here uses. */
  judge: Judge | null;
  /** compute: — the cores, GiB and disk the running steps here may hold
   *  together, by its own choice: the account's pool (lowers the plan's,
   *  never raises it) or a workspace's (only narrows the account's). */
  compute: { vcpu: number | null; memGiB: number | null; diskGiB: number | null } | null;
}

export const DEPLOY_BLOCKS = ["none", "secrets", "security"] as const;
export type DeployBlock = (typeof DEPLOY_BLOCKS)[number];

export const NOTIFY_EVENTS = ["failed", "awaiting-approval", "completed"] as const;

export function defaultsOf(fm: Record<string, unknown>): Defaults {
  const n = fm.notify && typeof fm.notify === "object" ? (fm.notify as Record<string, unknown>) : null;
  return {
    model: typeof fm.model === "string" && fm.model.trim() ? fm.model : null,
    effort: typeof fm.effort === "string" && fm.effort.trim() ? fm.effort : null,
    timezone: typeof fm.timezone === "string" ? fm.timezone : null,
    budget: timedBudget(fm.budget),
    concurrency: Number.isInteger(Number(fm.concurrency)) && Number(fm.concurrency) > 0 ? Number(fm.concurrency) : null,
    compute: computeOf(fm.compute),
    notify: n
      ? {
          ...(typeof n.url === "string" && n.url ? { url: n.url } : {}),
          ...(typeof n.email === "string" && n.email ? { email: n.email } : {}),
          events: Array.isArray(n.events) ? n.events.filter((e): e is string => typeof e === "string") : ["failed", "awaiting-approval"],
        }
      : null,
    deployBlock: typeof fm.deploy_block === "string" && (DEPLOY_BLOCKS as readonly string[]).includes(fm.deploy_block) ? (fm.deploy_block as DeployBlock) : null,
    networkEnforce: fm.network_enforce === true,
    telemetry: parseTelemetry(fm.telemetry).config,
    owner: typeof fm.owner === "string" && fm.owner.trim() ? fm.owner.trim() : null,
    alerts: alertsOf(fm.alerts),
    judge: judgeOf(fm.judge),
  };
}

/**
 * The ACCOUNT's defaults as a caller sees them (`workspaces`: the caller's
 * scope, null for every workspace). A member or key limited to some
 * workspaces learns that notify: and telemetry: are set, never the webhook
 * URL, the collector, its headers or a token in them — a Slack incoming
 * webhook URL is itself a credential (owner decision, 30 Oct 2026). The
 * marker is `hidden: true`; GET /v1/organization/defaults, GET /v1/organization/jobs and both
 * Settings pages answer through this.
 */
export function accountDefaultsFor(d: Defaults, workspaces: readonly string[] | null): Defaults {
  if (workspaces === null) return d;
  return {
    ...d,
    notify: d.notify ? { ...(d.notify.email ? { email: d.notify.email } : {}), events: d.notify.events, ...(d.notify.url ? { hidden: true as const } : {}) } : null,
    telemetry: d.telemetry ? { endpoint: "", headers: {}, hidden: true } : null,
  };
}

/** The same for one raw AGENTS.md value, by key (the four-jobs view shows
 *  fields as written): notify: and telemetry: keep only that they are set. */
export function accountFieldFor(key: string, value: unknown, workspaces: readonly string[] | null): unknown {
  if (workspaces === null || value === null || value === undefined) return value;
  if (key === "telemetry") return { hidden: true };
  if (key === "notify") {
    // `notify: <url or email>` as one string, or the block.
    if (typeof value !== "object" || Array.isArray(value)) return { hidden: true };
    const rest: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    const hadUrl = rest.url !== undefined;
    delete rest.url;
    return hadUrl ? { ...rest, hidden: true } : rest;
  }
  return value;
}

function computeOf(raw: unknown): Defaults["compute"] {
  const { value } = readCompute(raw);
  return value.vcpu === undefined && value.memGiB === undefined && value.diskGiB === undefined
    ? null
    : { vcpu: value.vcpu ?? null, memGiB: value.memGiB ?? null, diskGiB: value.diskGiB ?? null };
}

/** `alerts:` as written. `{}` is kept as `{}`: at a workspace it means "no
 *  alerts here", where an absent block means "the account's". */
function alertsOf(raw: unknown): Alerts | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || parseAlerts(raw).problems.length) return null;
  const o = raw as Record<string, unknown>;
  const out: Alerts = {};
  for (const k of ALERT_KEYS) {
    const v = o[k];
    if (k === "new_host") {
      if (typeof v === "boolean") out.new_host = v;
    } else if (typeof v === "string" || typeof v === "number") (out as Record<string, string | number>)[k] = v;
  }
  return out;
}

function judgeOf(raw: unknown): Judge | null {
  const j = parseJudge(raw);
  if (j.problems.length || (!j.model && !j.effort)) return null;
  return { ...(j.model ? { model: j.model } : {}), ...(j.effort ? { effort: j.effort } : {}) };
}

/** The cap as the platform reads it: a bare number is per month; "per run"
 *  here is nobody's cap. */
export function timedBudget(raw: unknown): Budget | null {
  const b = parseBudget(raw, "month");
  return b && b.period !== "run" ? b : null;
}
