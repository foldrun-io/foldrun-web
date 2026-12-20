// The API's public names for a flow's agents (owner, 13 Dec 2026: no "step";
// foldrun-infra docs/five-parts-and-hooks-plan.md). Inside, the code, its
// types and the stored records keep "step"; at the API edge a number in the
// flow is `at`, an agent's name is `agent`, a run's per-agent records and a
// count of them are `agents`, and a count on a row that is itself one agent
// is `ran`. Values never change: an index that counted from 0 still does.
//
// One table, read three ways:
//   - toPublic: a route's answer, today's names (the routes call it before
//     versionedJson / versionedBody);
//   - fromPublic: the inverse — the 2026-12-14 VersionChange's downgrade for a
//     caller pinned earlier, and what the dashboard's readers use to turn an
//     answer back into the record shape its pages already draw;
//   - PUBLIC_NAME_ROUTES: the routes the VersionChange names.
//
// Pure: no server imports, so client components may use it.

import { legacyTarget } from "./legacy-paths.ts";

/** One rename. `from` is a dotted path in the OLD names; `x[]` walks every
 *  item of the array `x` (or every value, when `x` is an object keyed by
 *  index, as a stream delta's is). Its last segment becomes `to`. `values`
 *  renames string values of that field too (a list of field names). */
export interface Rename {
  from: string;
  to: string;
  values?: Record<string, string>;
}

export interface PublicNameRoute {
  method: string;
  path: RegExp;
  file: string;
  renames: Rename[];
}

/** A run record (GET …/runs/{id}, its stream, its ?wait answer). */
/** Where a kept answer came from (`reuse: true`): the source agent's index
 *  is `at`, as everywhere, so the time it was kept moves to `time` — listed
 *  first, so `at` is free before the index takes it (and, undone, last). */
const REUSED = (records: string): Rename[] => [
  { from: `${records}[].reusedFrom.at`, to: "time" },
  { from: `${records}[].reusedFrom.step`, to: "at" },
];
const RUN: Rename[] = [
  { from: "steps", to: "agents" },
  { from: "steps[].budgetGate.steps", to: "agents" },
  ...REUSED("steps"),
  { from: "rerunOf.step", to: "at" },
];
/** An answer that started a run: how many agents it has, or with ?wait each one. */
const STARTED: Rename[] = [{ from: "steps", to: "agents" }, ...REUSED("steps")];
/** The gates a decision acted on: their indexes in the run, from 0. */
const DECIDED: Rename[] = [{ from: "steps", to: "at" }];
/** A parsed flow, one or a list. */
const FLOW: Rename[] = [{ from: "flow.steps", to: "agents" }];
const FLOWS: Rename[] = [{ from: "flows[].steps", to: "agents" }];

const ws = "\\/v1\\/projects\\/[^/]+";
// Parsed-flow response transforms also accept the former workspace path.
const flowProject = "\\/v1\\/(?:projects|workspaces)\\/[^/]+";
const run = `${ws}\\/runs\\/[^/]+`;
const re = (s: string) => new RegExp(`^${s}$`);
const W = "app/v1/projects/[workspace]";

export const PUBLIC_NAME_ROUTES: PublicNameRoute[] = [
  { method: "GET", path: re(run), file: `${W}/runs/[runId]/route.ts`, renames: RUN },
  { method: "GET", path: re(`${run}\\/stream`), file: `${W}/runs/[runId]/stream/route.ts`, renames: RUN },
  { method: "GET", path: re(`${ws}\\/runs`), file: `${W}/runs/route.ts`, renames: [{ from: "runs[].steps", to: "agents" }, ...REUSED("runs[].steps")] },
  { method: "POST", path: re(`${ws}\\/flows\\/[^/]+\\/run`), file: `${W}/flows/[flow]/run/route.ts`, renames: STARTED },
  { method: "POST", path: re(`${ws}\\/agents\\/[^/]+\\/run`), file: `${W}/agents/[agent]/run/route.ts`, renames: STARTED },
  { method: "POST", path: re(`${run}\\/rerun`), file: `${W}/runs/[runId]/rerun/route.ts`, renames: STARTED },
  // waiting: the agents a decision that named none could not choose between (a 400's list).
  { method: "POST", path: re(`${run}\\/approve`), file: `${W}/runs/[runId]/approve/route.ts`, renames: [...DECIDED, { from: "waiting[].step", to: "at" }] },
  { method: "POST", path: re(`${run}\\/message`), file: `${W}/runs/[runId]/message/route.ts`, renames: [{ from: "step", to: "at" }, { from: "running[].step", to: "at" }] },
  {
    method: "GET",
    path: re(`${run}\\/compare`),
    file: `${W}/runs/[runId]/compare/route.ts`,
    renames: [{ from: "comparison.steps", to: "agents" }, { from: "comparison.steps[].step", to: "at" }],
  },
  { method: "POST", path: /^\/v1\/approve\/[^/]+\/[^/]+\/[^/]+$/, file: "app/v1/approve/[tenant]/[workspace]/[runId]/route.ts", renames: DECIDED },
  { method: "POST", path: /^\/v1\/inbound\/event_[^/]+$/, file: "server/inbound-event.ts", renames: DECIDED },
  {
    method: "GET",
    path: /^\/v1\/approvals$/,
    file: "app/v1/approvals/route.ts",
    renames: [{ from: "approvals[].step", to: "at" }, { from: "approvals[].budget.steps", to: "agents" }, { from: "questions[].step", to: "at" }],
  },
  {
    method: "GET",
    path: /^\/v1\/organization\/usage\/compute$/,
    file: "app/v1/organization/usage/compute/route.ts",
    renames: [
      { from: "compute.stepVcpu", to: "agentVcpu" },
      { from: "compute.stepMemGiB", to: "agentMemGiB" },
      { from: "compute.stepDiskGiB", to: "agentDiskGiB" },
      { from: "compute.stepDefault", to: "agentDefault", values: { stepVcpu: "agentVcpu", stepMemGiB: "agentMemGiB", stepDiskGiB: "agentDiskGiB" } },
      { from: "inUse.steps", to: "agents" },
      { from: "workspaces[].inUse.steps", to: "agents" },
      { from: "runs[].inUse.steps", to: "agents" },
      { from: "waiting[].step", to: "at" },
    ],
  },
  {
    method: "GET",
    path: /^\/v1\/organization\/usage$/,
    file: "app/v1/organization/usage/route.ts",
    // Every usage bucket counts the agents that ran (platform usage.ts UsageBucket.steps).
    renames: [
      { from: "compute.bySize[].steps", to: "agents" },
      { from: "totals.steps", to: "agents" },
      { from: "workspaces[].steps", to: "agents" },
      { from: "workspaces[].byFlow[].steps", to: "agents" },
      { from: "workspaces[].byAgent[].steps", to: "agents" },
    ],
  },
  {
    method: "GET",
    path: /^\/v1\/insights$/,
    file: "app/v1/insights/route.ts",
    renames: [{ from: "insights[].steps", to: "ran" }, { from: "insights[].evidence[].step", to: "at" }],
  },
  { method: "GET", path: /^\/v1\/observe$/, file: "app/v1/observe/route.ts", renames: [{ from: "agents[].steps", to: "ran" }] },
  { method: "GET", path: re(`${ws}\\/observe`), file: `${W}/observe/route.ts`, renames: [{ from: "steps", to: "ran" }, { from: "agents[].steps", to: "ran" }] },
  { method: "GET", path: /^\/v1\/schedule$/, file: "app/v1/schedule/route.ts", renames: [{ from: "scheduled[].steps", to: "agents" }] },
  { method: "GET", path: re(flowProject), file: `${W}/route.ts`, renames: FLOWS },
  { method: "GET", path: re(`${flowProject}\\/flows`), file: `${W}/flows/route.ts`, renames: FLOWS },
  { method: "PATCH", path: re(`${flowProject}\\/flows\\/[^/]+`), file: `${W}/flows/[flow]/route.ts`, renames: FLOW },
  { method: "POST", path: re(`${flowProject}\\/flows\\/draft`), file: `${W}/flows/draft/route.ts`, renames: FLOW },
  { method: "GET", path: re(`${ws}\\/hooks`), file: `${W}/hooks/route.ts`, renames: [{ from: "recent[].step", to: "at" }] },
];

// ------------------------------------------------------------- the engine

type Obj = Record<string, unknown>;
const plain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** `v` with the field at `segs` renamed `from` → `to`; a copy along the path
 *  only, never a change to what was passed in (a cached record, say). */
function renameAt(v: unknown, segs: string[], from: string, to: string, values?: Record<string, string>): unknown {
  if (!plain(v)) return v;
  if (segs.length === 0) {
    if (!Object.hasOwn(v, from)) return v;
    if (from === to) return values ? { ...v, [from]: mapValues(v[from], values) } : v;
    if (Object.hasOwn(v, to)) return v;
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) {
      if (k !== from) out[k] = x;
      else out[to] = values ? mapValues(x, values) : x;
    }
    return out;
  }
  const [seg, ...rest] = segs;
  const each = seg.endsWith("[]");
  const key = each ? seg.slice(0, -2) : seg;
  if (!Object.hasOwn(v, key)) return v;
  const child = v[key];
  let next: unknown = child;
  if (!each) next = renameAt(child, rest, from, to, values);
  else if (Array.isArray(child)) next = child.map((x) => renameAt(x, rest, from, to, values));
  else if (plain(child)) next = Object.fromEntries(Object.entries(child).map(([k, x]) => [k, renameAt(x, rest, from, to, values)]));
  return next === child ? v : { ...v, [key]: next };
}

function mapValues(x: unknown, values: Record<string, string>): unknown {
  const one = (s: unknown) => (typeof s === "string" && Object.hasOwn(values, s) ? values[s] : s);
  return Array.isArray(x) ? x.map(one) : one(x);
}

const segsOf = (p: string) => p.split(".");
const keyOf = (seg: string) => (seg.endsWith("[]") ? seg.slice(0, -2) : seg);

/** Today's names: deepest first, so a path in old names still finds its parents. */
export function renameToPublic(body: unknown, renames: Rename[]): unknown {
  let out = body;
  for (const r of [...renames].sort((a, b) => segsOf(b.from).length - segsOf(a.from).length)) {
    const segs = segsOf(r.from);
    out = renameAt(out, segs.slice(0, -1), keyOf(segs[segs.length - 1]), r.to, r.values);
  }
  return out;
}

/** The old names back: each path rewritten in today's names (a parent another
 *  rule renamed), deepest first. */
export function renameFromPublic(body: unknown, renames: Rename[]): unknown {
  const renamed = new Map(renames.map((r) => [r.from, r.to]));
  let out = body;
  // Deepest first; among equals, the reverse of the forward order, so a
  // name one rule freed and another took (reusedFrom's at) is given back
  // in turn.
  for (const r of [...renames].reverse().sort((a, b) => segsOf(b.from).length - segsOf(a.from).length)) {
    const segs = segsOf(r.from);
    const now = segs.slice(0, -1).map((seg, i) => {
      const prefix = segs.slice(0, i + 1).join(".").replace(/\[\]$/, "");
      const to = renamed.get(prefix);
      return to === undefined ? seg : seg.endsWith("[]") ? `${to}[]` : to;
    });
    const back = r.values ? Object.fromEntries(Object.entries(r.values).map(([a, b]) => [b, a])) : undefined;
    out = renameAt(out, now, r.to, keyOf(segs[segs.length - 1]), back);
  }
  return out;
}

export function publicNameRoute(method: string, pathname: string): PublicNameRoute | null {
  const m = method.toUpperCase();
  return PUBLIC_NAME_ROUTES.find((r) => r.method === m && r.path.test(pathname)) ?? null;
}

/** A route's answer in today's public names. Safe on an answer that is
 *  already in them: only an old name that is there is renamed — so it also
 *  reads an answer from a server one release behind (a rolling deploy) or
 *  a kept answer from before 2026-12-14, in today's names. */
export function toPublic(method: string, pathname: string, body: unknown): unknown {
  const r = publicNameRoute(method, pathname);
  return r ? withinError(body, (b) => renameToPublic(b, r.renames)) : body;
}

/** A route's answer with the old names back. */
export function fromPublic(method: string, pathname: string, body: unknown): unknown {
  const r = publicNameRoute(method, pathname);
  return r ? withinError(body, (b) => renameFromPublic(b, r.renames)) : body;
}

/** `rename` on a body and, when it is Anthropic's error body
 *  (`{ type: "error", error: { … } }`), on the figures inside `error` too:
 *  a refusal's list (message's `running`, approve's `waiting`) lives there
 *  (Codex r3, 13 Dec 2026). */
function withinError(body: unknown, rename: (b: unknown) => unknown): unknown {
  const out = rename(body);
  if (!plain(out) || out.type !== "error" || !plain(out.error)) return out;
  const inner = rename(out.error);
  return inner === out.error ? out : { ...out, error: inner };
}

/** Today's answer with the old names beside today's — for a browser page
 *  that did not say which version it reads (a tab opened before the deploy
 *  of 2026-12-14 keeps reading `steps` and `step` until it reloads). Only
 *  adds: today's names win where both name a field (reusedFrom.at is the
 *  index; the old page reads reusedFrom.step). One release only: the
 *  BOTH_NAMES_HEADER rule in server/api-limits.ts goes in the next. */
export function withOldNamesBeside(method: string, pathname: string, body: unknown): unknown {
  const r = publicNameRoute(method, pathname);
  return r ? beside(body, fromPublic(method, pathname, body)) : body;
}

/** A JSON object as such: not a Date, a Map or a class instance, which
 *  serialize their own way and must reach the caller as they are. */
const record = (v: unknown): v is Obj => {
  if (!plain(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function beside(now: unknown, old: unknown): unknown {
  // What no rule renamed is the same value on both sides: as it is (Codex
  // r6 — a YAML date in a flow's filter is a Date, and spread it is `{}`).
  if (now === old) return now;
  if (Array.isArray(now) && Array.isArray(old) && now.length === old.length) return now.map((x, i) => beside(x, old[i]));
  if (!record(now) || !record(old)) return now;
  const out: Obj = { ...old };
  for (const [k, v] of Object.entries(now)) out[k] = Object.hasOwn(old, k) ? beside(v, old[k]) : v;
  return out;
}

const routedPathOf = (url: string): string => {
  const p = new URL(url).pathname;
  return legacyTarget(p) ?? p;
};

/** For a handler: its answer in today's names, by the path its route
 *  serves: an R1 alias's new path, never the old one the rewrite leaves on
 *  the request (server/legacy-routes.ts). */
export function publicBody(req: Request, body: unknown, path = routedPathOf(req.url)): unknown {
  return toPublic(req.method, path, body);
}

// ------------------------------------------------- for the dashboard's readers

/** A run record (GET …/runs/{id}, a stream `run` or `delta` event) as the
 *  record the run pages draw. */
export function runFromPublic<T = unknown>(body: unknown): T {
  return renameFromPublic(body, RUN) as T;
}
/** A start or ?wait answer (flows/agents run, rerun). */
export function startedFromPublic<T = unknown>(body: unknown): T {
  return renameFromPublic(body, STARTED) as T;
}
/** A parsed flow, as PATCH …/flows/{flow} and POST …/flows/draft answer it ({ flow }). */
export function flowAnswerFromPublic<T = unknown>(body: unknown): T {
  return renameFromPublic(body, FLOW) as T;
}

/** A number in the flow a request names: `at`, else the older `step` (still
 *  read). Both may come — the dashboard sends both while a deploy rolls, so
 *  an older server that reads only `step` still decides the same one — and
 *  `at` wins; when they disagree the request is refused first (atConflict). */
export function atOf(body: { at?: unknown; step?: unknown } | null | undefined): unknown {
  if (!body) return undefined;
  return body.at !== undefined ? body.at : body.step;
}

/** An index as most routes take it in a JSON body: a whole number from 0. */
export const wholeIndex = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
/** An index as the message route and query strings take it: a whole number, or its digits. */
export const indexOrDigits = (v: unknown): number | undefined =>
  typeof v === "string" ? (/^\d{1,9}$/.test(v) ? Number(v) : undefined) : wholeIndex(v);

/** The refusal for a body whose `at` and older `step` do not name one
 *  place, or null. Each that was sent is read the way the route reads an
 *  index (`parse`), and the two are compared as indexes (Codex r6: `at: 1`
 *  and `step: "01"` agree where the route takes digits; `step: [1]` is no
 *  index, never quietly dropped beside an `at`). Neither wins silently: a
 *  caller that meant one and got the other would act on the wrong agent.
 *  Either alone is left to the route's own check; a `step: null` alone is
 *  an older pin's "left out". */
export function atConflict(body: { at?: unknown; step?: unknown } | null | undefined, parse: (v: unknown) => number | undefined = wholeIndex): string | null {
  if (!body || body.at === undefined || body.step === undefined || body.step === null) return null;
  // A null `at` beside a `step` that names a place does not leave the
  // choice to `step`: `at` is read first, and a null there would name
  // nothing — the run-wide inbox, or every gate (Codex r5).
  if (body.at === null) return `at is null but the older step names ${JSON.stringify(body.step)} — send at alone`;
  const at = parse(body.at);
  const step = parse(body.step);
  if (at === undefined) return `at is an agent's index in the run — not ${JSON.stringify(body.at)}`;
  if (step === undefined) return `step (the older name of at) is an agent's index in the run — not ${JSON.stringify(body.step)}; send at alone`;
  if (at === step) return null;
  return `at and the older step disagree (${JSON.stringify(body.at)} and ${JSON.stringify(body.step)}) — send at alone`;
}
