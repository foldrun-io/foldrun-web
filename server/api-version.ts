// Dated API versions, the way Stripe does them.
//
// A caller says which contract it was written against with
// `Foldrun-Version: YYYY-MM-DD`. Without the header it gets its account's
// pin (API keys → API), and without a pin, the current version. Headerless
// clients keep the pre-attachment contract on reads and deploys. Every API
// response says which one it was answered under, in `Foldrun-Version`.
//
// The current version is API_VERSION in server/release.ts — one constant, the
// same one /v1/version and X-Foldrun-Api report. It moves only when a route
// changes in a way an existing caller would break on; a new route or a new
// field does not move it.
//
// When it does move, the change goes in VERSION_CHANGES below with a
// `downgrade` that turns today's response back into the shape the older
// version promised. A caller pinned before the change gets the downgraded
// body; everybody else gets today's. The route that changed answers through
// versionedJson() so the downgrade has somewhere to run — a test checks
// every route a change names does.
//
// Deprecation policy (docs: foldrun-docs/api-versioning.md): a version is
// supported for at least VERSION_SUPPORT_MONTHS after the one that replaced
// it. A route on its way out carries `Deprecation` (RFC 9745) and, once the
// date is set, `Sunset` (RFC 8594), from DEPRECATIONS below.

import { REMOVED_SETTINGS, type FlowStep } from "@/lib/store";
import { isSkillAsset } from "@/lib/deploy-file";
import { NextResponse } from "next/server";
import type { Vocabulary } from "@/lib/completions";
import { catalogError } from "@/platform/error-catalog";
import { ORGANIZATION_NAME_ROUTES, organizationNames } from "./organization-names.ts";
import { PROJECT_RESPONSE_ROUTES, projectResponseNames } from "./project-response-names.ts";
import { API_VERSION } from "./release.ts";
import { accountRouteRemovals, organizationRouteRemovals } from "./v1-path.ts";
import { PUBLIC_NAME_ROUTES, fromPublic, withOldNamesBeside } from "./public-names.ts";

export const CURRENT_API_VERSION = API_VERSION;
export const LEGACY_TOPPED_UP_USD = Symbol("legacy topped-up balance");
export const AGENT_LOCAL_VERSION = "2026-12-17";
export const CREDIT_ERROR_VERSION = "2026-12-16";
export const FLOW_RETRY_SETTINGS_VERSION = "2026-12-19";

/** The first dated version, which callers (every CLI up to now) pin. It
 *  stays answerable for its support window whatever changes follow. */
export const FIRST_API_VERSION = "2026-10-01";

/** The request header the proxy writes with the version it resolved, so a
 *  handler (versionedJson) need not resolve it again. Overwritten on every
 *  request — a caller cannot set it. */
export const RESOLVED_VERSION_HEADER = "x-foldrun-resolved-version";

/** Set by the proxy (server/api-limits.ts) for a signed-in browser that sent
 *  no Foldrun-Version: a dashboard tab opened before the deploy of
 *  2026-12-14 still reads `steps` and `step`, so its answers carry the old
 *  names beside today's (Codex r4, 13 Dec 2026). One release only. */
export const BOTH_NAMES_HEADER = "x-foldrun-both-names";

/** From this version an /v1 refusal is Anthropic's error body,
 *  `{ type: "error", error: { type, message } }`, as /v1 answers
 *  (server/error-shape.ts). */
export const ERROR_SHAPE_VERSION = "2026-11-22";

/** The request header the proxy writes with the error body a refusal is
 *  answered in. Overwritten on every request — a caller cannot set it. */
export const ERROR_SHAPE_HEADER = "x-foldrun-error-shape";

export type ErrorShape = "anthropic" | "legacy";

/** The error body for a resolved version and caller: Anthropic's from
 *  ERROR_SHAPE_VERSION on — except for a browser (the dashboard and the
 *  sign-in pages still read the old body; they move with their own change). */
export function errorShapeFor(version: string, browser: boolean): ErrorShape {
  return version >= ERROR_SHAPE_VERSION && !browser ? "anthropic" : "legacy";
}

/** How long a superseded version keeps working, at least. */
export const VERSION_SUPPORT_MONTHS = 12;

export interface VersionChange {
  /** The version that introduced the change: callers pinned BEFORE it get
   *  the downgrade. */
  version: string;
  /** One line for the changelog and the docs page. */
  summary: string;
  /** Which responses it touches. `path` is matched against the URL path. */
  routes: { method: string; path: RegExp; file: string }[];
  /** Today's body → the body the older version promised. */
  downgrade(body: unknown, ctx: { method: string; path: string; status: number }): unknown;
}

/**
 * Every breaking change, newest first. Adding one means a new
 * CURRENT_API_VERSION too.
 */
export const SKILL_ATTACHMENTS_VERSION = "2026-12-18";
const attachmentReads = [
  { method: "GET", path: /^\/v1\/projects\/[^/]+\/source$/, file: "app/v1/projects/[workspace]/source/route.ts" },
  { method: "GET", path: /^\/v1\/organization\/skills$/, file: "server/team-shelf.ts" },
  { method: "GET", path: /^\/v1\/organization\/gallery$/, file: "app/v1/organization/gallery/route.ts" },
];

/** Headerless clients predate attachment decoding. Keep their pull and
 *  replacement deploy on the same contract, even without an account pin. */
export function attachmentDefault(method: string, path: string): string | null {
  const deploy = method === "POST" && /^\/v1\/projects\/[^/]+\/deploy$/.test(path);
  return deploy || attachmentReads.some((r) => r.method === method && r.path.test(path)) ? AGENT_LOCAL_VERSION : null;
}

export const ORGANIZATION_VERSION = "2026-12-24";

export const ORGANIZATION_CONNECTIONS_VERSION = "2026-12-26";

export const GATEWAY_KEY_RETIREMENT = 'Claude Code keys can no longer be issued. Create an API key with model access on POST /v1/keys and omit "purpose". Move any top-level "capUsd", "dailyUsd", and "walletUsd" into "modelAccess". Send "modelAccess": {} only for a key without per-key spending limits.';

export const PROJECT_RESPONSE_VERSION = "2026-12-27";

export const PROJECT_MOVE_VERSION = "2026-12-28";

export const VERSION_CHANGES: VersionChange[] = [
  {
    version: PROJECT_MOVE_VERSION,
    summary: "Project move offers support sending, reading and recording decisions. Project move previews remain available on older pins.",
    routes: [
      { method: "POST", path: /^\/v1\/projects\/[^/]+\/move$/, file: "app/v1/projects/[workspace]/move/route.ts" },
      { method: "GET", path: /^\/v1\/organization\/project-moves$/, file: "app/v1/organization/project-moves/route.ts" },
      { method: "GET", path: /^\/v1\/organization\/project-moves\/[^/]+$/, file: "app/v1/organization/project-moves/[id]/route.ts" },
      { method: "POST", path: /^\/v1\/organization\/project-moves\/[^/]+\/decision$/, file: "app/v1/organization/project-moves/[id]/decision/route.ts" },
    ],
    downgrade: (body) => body,
  },
  {
    version: PROJECT_RESPONSE_VERSION,
    summary: "HTTP JSON responses use project and organization fields. Older pins receive the previous field names.",
    routes: PROJECT_RESPONSE_ROUTES,
    downgrade(body, { method, path }) {
      return projectResponseNames(method, path, body, true);
    },
  },
  {
    version: ORGANIZATION_CONNECTIONS_VERSION,
    summary: "Organization connections list each shared MCP server and API once with project: null. Organization and project connections identify legacy SSE servers with transport: sse.",
    routes: [
      { method: "GET", path: /^\/v1\/organization\/connections$/, file: "app/v1/organization/connections/route.ts" },
      { method: "GET", path: /^\/v1\/projects\/[^/]+\/connections$/, file: "app/v1/projects/[workspace]/connections/route.ts" },
    ],
    // The organization handler assembles the per-project rows for older pins.
    downgrade(body) {
      const data = body as { mcpServers?: { transport: string }[] } | null;
      if (!Array.isArray(data?.mcpServers)) return body;
      return { ...data, mcpServers: data.mcpServers.map((row) => row.transport === "sse" ? { ...row, transport: "http" } : row) };
    },
  },
  {
    version: "2026-12-25",
    summary: "Creating or rotating the older Claude Code key kind is refused on all pins. Use an API key with modelAccess.",
    routes: [
      { method: "POST", path: /^\/v1\/keys$/, file: "app/v1/keys/route.ts" },
      { method: "POST", path: /^\/v1\/keys\/[^/]+\/rotate$/, file: "app/v1/keys/[id]/rotate/route.ts" },
    ],
    // Older requests cannot safely be converted to a key with platform access.
    downgrade: (body) => body,
  },
  {
    version: ORGANIZATION_VERSION,
    summary: "Organization fields replace account and team fields. Older pins receive the previous response field names and audit actions. The former team routes, flat shelves and CLI team sign-in route were removed without aliases. MCP tools and arguments, OAuth scopes and current audit actions use organization and project.",
    routes: ORGANIZATION_NAME_ROUTES,
    downgrade(body, { method, path }) {
      return organizationNames(method, path, body, true);
    },
  },
  {
    version: "2026-12-23",
    summary: "Flow starts require a budget override at or below the flow’s ceiling and reject null. Flow and agent starts reject allowedHosts outside any runnable agent’s declared network policy. These refusals return 400 on every pin. Eval starts accept tighten-only budget and caps and confirm them in the response.",
    routes: [
      { method: "POST", path: /^\/v1\/projects\/[^/]+\/flows\/[^/]+\/run$/, file: "app/v1/projects/[workspace]/flows/[flow]/run/route.ts" },
      { method: "POST", path: /^\/v1\/projects\/[^/]+\/agents\/[^/]+\/run$/, file: "app/v1/projects/[workspace]/agents/[agent]/run/route.ts" },
      { method: "POST", path: /^\/v1\/projects\/[^/]+\/evals\/[^/]+\/run$/, file: "app/v1/projects/[workspace]/evals/[evalName]/run/route.ts" },
    ],
    downgrade(body) { return body; },
  },
  {
    version: "2026-12-22",
    summary: "The shelf, history, asset creation and sharing routes no longer accept loose scripts. Project vocabulary omits them; older vocabulary pins receive empty scripts lists.",
    routes: [{ method: "GET", path: /^\/v1\/projects\/[^/]+\/vocabulary$/, file: "app/v1/projects/[workspace]/vocabulary/route.ts" }],
    downgrade(body, { status }) {
      const vocab = body as Vocabulary | null;
      if (status !== 200 || !vocab || !Array.isArray(vocab.skills)) return body;
      return {
        ...vocab, scripts: [],
        ...(vocab.agentLocal ? { agentLocal: vocab.agentLocal.map(scope => ({ ...scope, scripts: [] })) } : {}),
      };
    },
  },
  {
    version: "2026-12-21",
    summary: "GET /v1/billing reports spendable credits as paysFrom.creditsUsd",
    routes: [{ method: "GET", path: /^\/v1\/billing$/, file: "app/v1/billing/route.ts" }],
    downgrade(body, { status }) {
      const b = body as { paysFrom?: Record<string, unknown> & { [LEGACY_TOPPED_UP_USD]?: number } } | null;
      if (status !== 200 || typeof b?.paysFrom?.creditsUsd !== "number") return body;
      const { creditsUsd: _credits, [LEGACY_TOPPED_UP_USD]: toppedUpUsd, ...rest } = b.paysFrom;
      return { ...b, paysFrom: { ...rest, toppedUpUsd } };
    },
  },
  {
    version: "2026-12-20",
    summary: "usage, rates and ledger responses omit the retired plan balance and rollover terms",
    routes: [
      { method: "GET", path: /^\/v1\/organization\/usage$/, file: "app/v1/organization/usage/route.ts" },
      { method: "GET", path: /^\/v1\/organization\/export$/, file: "app/v1/organization/export/route.ts" },
      { method: "GET", path: /^\/v1\/billing$/, file: "app/v1/billing/route.ts" },
      { method: "GET", path: /^\/v1\/billing\/statement$/, file: "app/v1/billing/statement/route.ts" },
      { method: "GET", path: /^\/v1\/organization\/usage\/rates$/, file: "app/v1/organization/usage/rates/route.ts" },
    ],
    downgrade(body, { path, status }) {
      if (status !== 200 || !body || typeof body !== "object") return body;
      const rows = path === "/v1/organization/export" ? "ledger" : path === "/v1/billing" ? "entries" : path === "/v1/billing/statement" ? "rows" : null;
      if (rows) {
        const lines = (body as Record<string, { kind: string }[]>)[rows];
        if (!Array.isArray(lines)) return body;
        return {
          ...body,
          [rows]: lines.map(line => ({
            ...line,
            ...(line.kind === "grant" && { carriedUsd: 0 }),
            draw: null,
            ...(rows === "ledger" && { pots: null }),
          })),
        };
      }
      const legacy = { rollover: false, rolloverCapCredits: 0 };
      if (path.endsWith("/rates")) {
        const rates = body as { plan?: object };
        return rates.plan ? { ...rates, plan: { ...rates.plan, ...legacy } } : body;
      }
      const { credits } = body as { credits?: { pots: object; plan?: object } };
      if (!credits) return body;
      return {
        ...body,
        credits: {
          ...credits,
          pots: { ...credits.pots, planUsd: 0 },
          ...(credits.plan && { plan: { ...credits.plan, ...legacy } }),
        },
      };
    },
  },
  {
    version: FLOW_RETRY_SETTINGS_VERSION,
    summary: "Parsed flow lines drop model, models and effort. Retry settings are retryModels and retryEffort. Earlier pins see the old fields as written and keep numeric retry normalization for PATCH {at, options}. Setting model or effort on a flow line returns 400 on every API pin. Both PATCH options forms accept null to clear either legacy setting. Set them on the agent or at the flow's top, or use a retry mapping for existing retries.",
    routes: PUBLIC_NAME_ROUTES.filter(r => r.renames.some(n => n.from === "flow.steps" || n.from === "flows[].steps")),
    downgrade(body) {
      if (!body || typeof body !== "object") return body;
      const oldFlow = (flow: unknown) => {
        if (!flow || typeof flow !== "object" || !("agents" in flow) || !Array.isArray(flow.agents)) return flow;
        const agents = flow.agents.map((line: FlowStep) => {
          const { [REMOVED_SETTINGS]: removed, retryModels: _models, retryEffort: _effort, ...old } = line;
          if (removed?.model?.value !== undefined) old.model = removed.model.value;
          if (removed?.model?.list) old.models = removed.model.list;
          if (removed?.model?.problems) old.problems = [...(old.problems ?? []), ...removed.model.problems];
          if (removed?.effort !== undefined) old.effort = removed.effort;
          return old;
        });
        return { ...flow, agents };
      };
      if ("flows" in body && Array.isArray(body.flows)) return { ...body, flows: body.flows.map(oldFlow) };
      return "flow" in body ? { ...body, flow: oldFlow(body.flow) } : body;
    },
  },
  {
    version: SKILL_ATTACHMENTS_VERSION,
    summary: "skill attachments are base64 files in source, library and gallery reads. Earlier pins omit them, refuse individual reads and keep omitted attachments on deploy. Deploying attachment paths and writing encoded files require Foldrun-Version: 2026-12-18 or later.",
    routes: attachmentReads,
    downgrade(body, ctx) {
      if (ctx.status !== 200 || !body || typeof body !== "object") return body;
      const data = body as {
        path?: string; encoding?: string; files?: string[];
        entries?: { files?: string[] }[];
        tools?: { files: { kind: string; file: string; encoding?: string }[] }[];
      };
      if (data.encoding === "base64") {
        // The route's errorResponse renders the original reader's 400 in
        // the caller's error shape. Never return a successful base64 string.
        throw new Error(ctx.path.endsWith("/source") ? `not an editable path: ${data.path}` : `unsupported file type: ${data.path}`);
      }
      if (data.files) return { ...data, files: data.files.filter((p) => !isSkillAsset(p)) };
      if (data.entries) return { ...data, entries: data.entries.map((e) =>
        e.files ? { ...e, files: e.files.filter((p) => !isSkillAsset(`skills/${p}`)) } : e) };
      if (data.tools) return { ...data, tools: data.tools.map((t) => ({
        ...t, files: t.files.filter((f) => !f.encoding && !isSkillAsset(`${f.kind}/${f.file}`)),
      })) };
      return body;
    },
  },
  {
    version: AGENT_LOCAL_VERSION,
    summary: "project vocabulary groups private scripts and skills by agent in agentLocal; older pins keep all names in scripts and skills",
    routes: [{ method: "GET", path: /^\/v1\/projects\/[^/]+\/vocabulary$/, file: "app/v1/projects/[workspace]/vocabulary/route.ts" }],
    downgrade(body, { status }) {
      const vocab = body as Vocabulary | null;
      if (status !== 200 || !Array.isArray(vocab?.agentLocal)) return body;
      const { agentLocal, ...shared } = vocab;
      return {
        ...shared,
        skills: [...new Set([...shared.skills, ...agentLocal.flatMap((scope) => scope.skills.map((skill) => skill.name))])].sort(),
      };
    },
  },
  {
    // The common refusal path renders these through versionedJson
    // (owner, 16 Dec 2026). Only old pins get the meter's original code.
    version: CREDIT_ERROR_VERSION,
    summary: "out-of-credits refusals are HTTP 402 with error.type credits_empty or subscription_credit_used, both balances and a top-up link",
    routes: [
      ...PUBLIC_NAME_ROUTES.filter(({ file }) => /\/(?:run|rerun)\/route\.ts$/.test(file)),
      { method: "POST", path: /^\/v1\/(?:projects\/[^/]+\/storage\/)?extract$/, file: "server/api.ts" },
    ],
    downgrade(body, ctx) {
      const e = (body as { error?: { type?: string; message?: string; code?: string } } | null)?.error;
      if (ctx.status !== 402 || (e?.type !== "credits_empty" && e?.type !== "subscription_credit_used")) return body;
      const legacy = (body as { legacy?: unknown }).legacy;
      if (legacy) return legacy;
      const code = e.code ?? (e.type === "subscription_credit_used" ? "allowance_used" : "wallet_only_unfunded");
      return { type: "error", error: catalogError("billing_error", e.message ?? "", code, 402) };
    },
  },
  {
    // No "step" in the API (owner, 13 Dec 2026, five-parts-and-hooks-plan.md):
    // a number in the flow is `at`, an agent's name `agent`, a run's
    // per-agent records and a count of them `agents`, a count on a row that
    // is itself one agent `ran`, a per-agent limit `agentX`. One table
    // (server/public-names.ts) renames each route's answer and, here, gives
    // a caller pinned earlier the old names back. Requests take the new
    // names and still read the old ones.
    version: "2026-12-14",
    summary: "no \"step\" in the API: a run's `steps` are `agents` (GET …/runs, …/runs/<id>, its stream, every start and ?wait answer), a flow's parsed `steps` are `agents` (GET …/<project>, …/flows, PATCH …/flows/<flow>, POST …/flows/draft), an index `step` is `at` (approvals, questions, message, compare, compute waits, insights evidence, hooks' recent, rerunOf; approve, the approve link and events answer `at` for `steps`), counts `steps` are `agents` (schedule, compute inUse, every usage bucket — totals, each project, its byFlow and byAgent — and bySize, budget gates) or `ran` on a row that is one agent (observe, insights), and compute's `stepVcpu`, `stepMemGiB`, `stepDiskGiB`, `stepDefault` are `agentVcpu`, `agentMemGiB`, `agentDiskGiB`, `agentDefault`; requests take `at` (and `agent` on message) and still read `step`, and an `at` and `step` that disagree (a null `at` beside a `step` included) are a 400; approve with nothing named decides the one agent waiting, and with several is a 400 listing them unless the body says `all: true`; callers pinned earlier get the old names and the old approve",
    routes: PUBLIC_NAME_ROUTES.map(({ method, path, file }) => ({ method, path, file })),
    downgrade(body, ctx) {
      return fromPublic(ctx.method, ctx.path, body);
    },
  },
  {
    // Hook events follow one rule, <thing>.before / <thing>.after (owner,
    // 13 Dec 2026): tool.call → tool.before, tool.result → tool.after,
    // step.start → agent.before, step.end → agent.after, delivery →
    // webhook.before, start → run.before. A CLI pinned earlier dispatches on
    // the old names (`hook test --to` formats a start or delivery answer by
    // them), so it gets them back.
    version: "2026-12-13",
    summary: "hook events are renamed tool.before, tool.after, agent.before, agent.after, webhook.before and run.before (were tool.call, tool.result, step.start, step.end, delivery and start) in GET …/hooks (`on`, recent `event`) and POST …/hooks/<name>/test (`on`); callers pinned earlier get the old names",
    routes: [
      { method: "GET", path: /^\/v1\/projects\/[^/]+\/hooks$/, file: "app/v1/projects/[workspace]/hooks/route.ts" },
      { method: "POST", path: /^\/v1\/projects\/[^/]+\/hooks\/[^/]+\/test$/, file: "app/v1/projects/[workspace]/hooks/[flow]/test/route.ts" },
    ],
    downgrade(body) {
      const old: Record<string, string> = { "tool.before": "tool.call", "tool.after": "tool.result", "agent.before": "step.start", "agent.after": "step.end", "webhook.before": "delivery", "run.before": "start" };
      const walk = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== "object") return v;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
          out[k] = (k === "on" || k === "event") && typeof x === "string" && Object.hasOwn(old, x) ? old[x] : walk(x);
        }
        return out;
      };
      return walk(body);
    },
  },
  {
    // The old platform plans are removed (owner, 29 Nov 2026: "remove the
    // old plan we dont need any thing old plan"; FOL-396). The catalogue
    // loses `plans` (none had been sold since 27 Nov) and the wallet loses
    // `dunning` (an unpaid plan invoice, which nothing raises any more).
    // Callers pinned earlier get what those always said for an account on
    // the one subscription: no plans, nothing overdue.
    version: "2026-11-30",
    summary: "the old platform plans are gone: GET /v1/pricing and GET /v1/organization/usage/rates (`catalogue`) no longer carry `plans`, GET /v1/billing/wallet no longer carries `dunning`; callers pinned earlier get `plans: []` and `dunning: { status: \"none\" }`",
    routes: [
      { method: "GET", path: /^\/v1\/pricing$/, file: "app/v1/pricing/route.ts" },
      { method: "GET", path: /^\/v1\/organization\/usage\/rates$/, file: "app/v1/organization/usage/rates/route.ts" },
      { method: "GET", path: /^\/v1\/billing\/wallet$/, file: "app/v1/billing/wallet/route.ts" },
    ],
    downgrade(body, ctx) {
      if (!body || typeof body !== "object" || Array.isArray(body) || ctx.status !== 200) return body;
      const b = body as Record<string, unknown>;
      if (ctx.path === "/v1/pricing") return { ...b, plans: [] };
      if (ctx.path === "/v1/billing/wallet") return { ...b, dunning: { status: "none" } };
      const cat = b.catalogue;
      return cat && typeof cat === "object" ? { ...b, catalogue: { ...(cat as Record<string, unknown>), plans: [] } } : b;
    },
  },
  {
    // A subscription pays for everything (owner, 28 Nov 2026): a key's model
    // access carries no amounts of its own, so an account key's walletUsd may
    // be null — the account's pay-as-you-go terms decide. Callers pinned
    // earlier were promised a number: they get the most a wallet amount can
    // be (100000), which is what "no amount of its own" means for them.
    version: "2026-11-29",
    summary: "an organization key's `walletUsd` (and `modelAccess.walletUsd`) may be null — no amount of its own, the organization's pay-as-you-go terms decide; callers pinned earlier get 100000, the most it can be",
    routes: [
      { method: "GET", path: /^\/v1\/keys$/, file: "app/v1/keys/route.ts" },
      { method: "POST", path: /^\/v1\/keys$/, file: "app/v1/keys/route.ts" },
      { method: "GET", path: /^\/v1\/me$/, file: "app/v1/me/route.ts" },
      { method: "GET", path: /^\/v1\/cli\/authorize$/, file: "app/v1/cli/authorize/route.ts" },
    ],
    downgrade(body) {
      const walk = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== "object") return v;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = k === "walletUsd" && x === null ? 100_000 : walk(x);
        return out;
      };
      return walk(body);
    },
  },
  {
    // One API, Anthropic's shape (owner, 22 Nov 2026): every /v1 refusal
    // is the body /v1 answers with. Applied where every refusal is built
    // (api.ts errorResponse, by ERROR_SHAPE_HEADER), not route by route, so
    // it names no route here; the downgrade is the same conversion.
    version: ERROR_SHAPE_VERSION,
    summary: "every /v1 refusal is Anthropic's error body — `{ type: \"error\", error: { type, message } }`, a `code` and figures inside `error` — as /v1 answers; callers pinned earlier, and a signed-in browser, keep `{ error: \"…\" }`",
    routes: [],
    downgrade(body) {
      const b = body as { type?: unknown; error?: unknown } | null;
      if (!b || b.type !== "error" || !b.error || typeof b.error !== "object") return body;
      const { type: _type, message, ...rest } = b.error as Record<string, unknown>;
      return { error: message, ...rest };
    },
  },
  {
    // The usage ledger carried the operator's own accounting of the
    // account's lines — what they cost at list price beside what was
    // charged, and the difference as "margin". That view is foldrun's, not
    // the account's (it lives in foldrun-admin), so it is withdrawn for
    // every version. Older pins keep the two keys, as null: a deliberate
    // redaction, not the old values. Nothing foldrun ships read them.
    version: "2026-10-26",
    summary: "GET /v1/organization/usage: `ledger.providerCostUsd` and `ledger.marginUsd` are withdrawn; callers pinned earlier get both as null (a redaction, not the old values)",
    routes: [{ method: "GET", path: /^\/v1\/organization\/usage$/, file: "app/v1/organization/usage/route.ts" }],
    downgrade(body) {
      const b = body as { ledger?: Record<string, unknown> } | null;
      if (!b || typeof b !== "object" || !b.ledger || typeof b.ledger !== "object") return body;
      return { ...b, ledger: { ...b.ledger, providerCostUsd: null, marginUsd: null } };
    },
  },
];

/** Versions a caller may ask for: the current one and every one a change
 *  was released under, plus the first. Anything else is a 400 — a typo'd
 *  date silently answered as "current" is the bug pinning exists to stop. */
export function releasedVersions(changes: VersionChange[] = VERSION_CHANGES): string[] {
  return [...new Set([FIRST_API_VERSION, CURRENT_API_VERSION, ...changes.map((c) => c.version)])].sort();
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Why a Foldrun-Version was refused, as the 400's `code`: a caller (the
 *  CLI) tells "this server is older or newer than me" from a typo without
 *  reading the English. `known` rides beside it. */
export type VersionRefusal = { error: string; code: "bad_api_version" | "unknown_api_version"; known: string[] };

/** A header value, checked. Null header: no opinion. */
export function parseVersion(value: string | null | undefined, known: string[] = releasedVersions()): { version: string | null } | VersionRefusal {
  const v = value?.trim();
  if (!v) return { version: null };
  if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    return { error: `Foldrun-Version must be a date, YYYY-MM-DD — got ${JSON.stringify(v.slice(0, 40))}`, code: "bad_api_version", known };
  }
  if (!known.includes(v)) {
    return { error: `unknown API version ${v} — this server knows ${known.join(", ")}`, code: "unknown_api_version", known };
  }
  return { version: v };
}

/** Which version answers: the header, else the account's pin, else current.
 *  A pin that is no longer known (a version retired after its support
 *  window) falls forward to current rather than failing every request. */
export function resolveVersion(header: string | null, pin: string | null | undefined, known = releasedVersions()): { version: string } | VersionRefusal {
  const asked = parseVersion(header, known);
  if ("error" in asked) return asked;
  if (asked.version) return { version: asked.version };
  if (pin && known.includes(pin)) return { version: pin };
  return { version: CURRENT_API_VERSION };
}

/** The version that took "step" out of the API: from it on, a decision
 *  that names no agent decides one only when one is waiting. */
export const NO_STEP_VERSION = "2026-12-14";

// The proxy resolves the contract. Direct route calls have no proxy.
export function requestVersion(req: Request): string {
  return req.headers.get(RESOLVED_VERSION_HEADER) ?? (req.headers.get("foldrun-version")?.trim() ||
    attachmentDefault(req.method, new URL(req.url).pathname) || CURRENT_API_VERSION);
}

/** Is the caller of `req` pinned before `version`? */
export function pinnedBefore(req: Request, version: string): boolean {
  return requestVersion(req) < version;
}

/** Today's body, downgraded for a caller pinned to `pinned`: every change
 *  released after the pin that touches this route, newest first. */
export function downgradeBody(
  body: unknown,
  pinned: string,
  ctx: { method: string; path: string; status: number },
  changes: VersionChange[] = VERSION_CHANGES,
): unknown {
  let out = body;
  const applicable = changes
    .filter((c) => c.version > pinned && c.routes.some((r) => r.method === ctx.method && r.path.test(ctx.path)))
    .sort((a, b) => (a.version < b.version ? 1 : -1));
  for (const c of applicable) out = c.downgrade(out, ctx);
  return out;
}

function currentResponseBody(method: string, path: string, body: unknown): unknown {
  return projectResponseNames(method, path, organizationNames(method, path, body));
}

/** The body a caller pinned by `req` is promised, for a route that writes
 *  its own response (an ETag over the bytes, say) instead of versionedJson. */
export function versionedBody(req: Request, body: unknown, status = 200, changes: VersionChange[] = VERSION_CHANGES): unknown {
  const pinned = requestVersion(req);
  const method = req.method.toUpperCase();
  const path = new URL(req.url).pathname;
  return oldNamesFor(req, method, path, downgradeBody(currentResponseBody(method, path, body), pinned, { method, path, status }, changes));
}

/** The old names beside today's, for a request the proxy marked (BOTH_NAMES_HEADER). */
function oldNamesFor(req: Request, method: string, path: string, body: unknown): unknown {
  return req.headers.get(BOTH_NAMES_HEADER) === "1" ? withOldNamesBeside(method, path, body) : body;
}

/**
 * A JSON answer that respects the caller's pin. For the routes a
 * VersionChange names; every other route can keep NextResponse.json.
 */
export function versionedJson(
  req: Request,
  body: unknown,
  init: ResponseInit = {},
  changes: VersionChange[] = VERSION_CHANGES,
): NextResponse {
  const pinned = requestVersion(req);
  const url = new URL(req.url);
  const method = req.method.toUpperCase();
  const current = currentResponseBody(method, url.pathname, body);
  const out = oldNamesFor(req, method, url.pathname, downgradeBody(current, pinned, { method, path: url.pathname, status: init.status ?? 200 }, changes));
  const res = NextResponse.json(out, init);
  CURRENT_BODIES.set(res, current);
  return res;
}

/** Each versioned answer's body in today's shape, before any downgrade:
 *  an Idempotency-Key keeps this one, and its replay is rendered again for
 *  the version the retry asks for (Codex review, 13 Dec 2026). A key spans
 *  versions, so the bytes one caller got are not what another is promised. */
const CURRENT_BODIES = new WeakMap<Response, unknown>();

/** Mark `res` as carrying `body` in today's shape: a refusal whose figures
 *  were rendered for the caller (server/api.ts versionedRefusal) keeps this
 *  form for a replay, not the caller's — a browser's carries the old names
 *  beside today's, which a pinned retry must not get (Codex r5). */
export function keepCurrentBody<R extends Response>(res: R, body: unknown): R {
  CURRENT_BODIES.set(res, body);
  return res;
}

/** Today's body of a response versionedJson made; undefined for any other. */
export function currentBodyOf(res: Response): unknown {
  return CURRENT_BODIES.get(res);
}

// ------------------------------------------------------------- deprecation

export interface Deprecation {
  method: string;
  path: RegExp;
  /** The route as people read it, for What's new: `DELETE /v1/projects/<ws>/thing`. */
  route: string;
  /** When it was deprecated (ISO date). */
  deprecatedAt: string;
  /** When it stops answering (ISO date), once decided. */
  sunsetAt?: string;
  /** Where the replacement is described. */
  link?: string;
  /** The route that took its place (`GET /v1/organization/search`): past its
   *  sunset the old one answers 404 naming it, instead of a bare "no route". */
  movedTo?: string;
}

/** Routes on their way out. */
export const DEPRECATIONS: Deprecation[] = [
  // Account find moves under the account (FOL-518, 29 Nov 2026: one URL
  // scheme for every tool, docs api-tool-endpoints-plan.md): `/v1/search`
  // is kept for the web search tool. Sunset the same day under the owner's
  // 27 Oct rule (no paying customers): the CLI moves in the same change and
  // falls back to the old path only on a platform that predates it.
  { method: "GET", path: /^\/v1\/search$/, route: "GET /v1/search", deprecatedAt: "2026-11-29", sunsetAt: "2026-11-29", link: "https://docs.foldrun.io/api", movedTo: "GET /v1/organization/search" },
  // The platform's own git (17 Oct 2026): the per-workspace remote, its
  // branches and mirror, and the GitHub push webhook go, and history moved
  // to the platform's snapshots (POST /restore rolls back). GitHub and GitLab
  // come back later as a connected app. Sunset the same day, on purpose:
  // every account on the install is the operator's own, and the /git/
  // remote was never reachable from outside. The owner's call, against the
  // six-month default — a deprecation with customers on it gets the six.
  { method: "GET", path: /^\/v1\/projects\/[^/]+\/repo$/, route: "GET /v1/projects/<ws>/repo", deprecatedAt: "2026-10-17", sunsetAt: "2026-10-17", link: "https://docs.foldrun.io/backups-and-restore" },
  { method: "POST", path: /^\/v1\/projects\/[^/]+\/repo$/, route: "POST /v1/projects/<ws>/repo", deprecatedAt: "2026-10-17", sunsetAt: "2026-10-17", link: "https://docs.foldrun.io/backups-and-restore" },
  { method: "POST", path: /^\/v1\/git\/(?![^/]+\.git\/git-(?:receive|upload)-pack$)[^/]+\/[^/]+$/, route: "POST /v1/git/<organization>/<ws>", deprecatedAt: "2026-10-17", sunsetAt: "2026-10-17", link: "https://docs.foldrun.io/deploying" },
  // One mechanism per flow edit (FOL-75, 5 Nov 2026): adding and removing a
  // step are PATCH { edit: { op: "insert" | "remove" } } — what the canvas,
  // the list view's board and the CLI all send. The older POST (a step at
  // the end) and DELETE ({ step }) made the same edits; sunset the same day
  // (owner, 5 Nov 2026: "deprecate now" — no paying customers, and no client
  // of ours calls them). Not /flows/draft, whose POST drafts.
  { method: "POST", path: /^\/v1\/projects\/[^/]+\/flows\/(?!draft$)[^/]+$/, route: "POST /v1/projects/<ws>/flows/<flow>", deprecatedAt: "2026-11-05", sunsetAt: "2026-11-05", link: "https://docs.foldrun.io/api" },
  { method: "DELETE", path: /^\/v1\/projects\/[^/]+\/flows\/(?!draft$)[^/]+$/, route: "DELETE /v1/projects/<ws>/flows/<flow>", deprecatedAt: "2026-11-05", sunsetAt: "2026-11-05", link: "https://docs.foldrun.io/api" },
];

/**
 * Where the OpenAPI document was wrong and the API never behaved the way it
 * said, so correcting the document is not a break. scripts/api-guard.mjs
 * reports these instead of refusing them. `path` is the OpenAPI path,
 * `/v1/projects/{workspace}/runs`. Never for a real change in what the
 * API does: that is a VersionChange.
 */
export const SCHEMA_CORRECTIONS: { method: string; path: string; reason: string }[] = [
  {
    method: "POST",
    path: "/v1/organization/skills/import",
    reason: "The shared-library import never returns a project field. The old schema also described project imports.",
  },
  {
    method: "POST",
    path: "/v1/projects/{project}/shared-agent/stop",
    reason: "The stop response carries the shared state without the workspace field, which is added only by GET and the stream.",
  },
  {
    method: "PATCH",
    path: "/v1/billing/coding-plan",
    reason: "plan was documented as always an object. Since wallet-only billing shipped on 27 Nov 2026 (FOL-385), PATCH has returned null for wallet-only organizations and a plan object for subscribers (corrected 16 Dec 2026)",
  },
  {
    method: "DELETE",
    path: "/v1/projects/{workspace}/flows/draft",
    reason: "the documented answer (ok, flow) has not been sent since the route's sunset on 5 Nov 2026 (FOL-75): it answers 410 and nothing else; the shared flow schema's steps → agents rename reaches it only on paper (corrected 14 Dec 2026)",
  },
  {
    method: "POST",
    path: "/v1/keys",
    reason: "key was documented as always a string; its value is answered once and an Idempotency-Key replay has answered null in its place since the route moved to /v1 (23 Nov 2026) — the secret is never kept for a replay (corrected 8 Dec 2026, found by the fuzz suite)",
  },
  {
    method: "POST",
    path: "/v1/keys/{id}/rotate",
    reason: "key was documented as always a string; its value is answered once and an Idempotency-Key replay has answered null in its place since 23 Nov 2026 (corrected 8 Dec 2026)",
  },
  {
    method: "POST",
    path: "/v1/mcp/clients",
    reason: "client_secret was documented as a string for the secret methods; its value is answered once and an Idempotency-Key replay has answered null in its place since 23 Nov 2026 (corrected 8 Dec 2026; the fuzz suite's ST108)",
  },
  {
    method: "POST",
    path: "/v1/organization",
    reason: "path (the invite link) was documented as always a string; its value is answered once and an Idempotency-Key replay has answered null in its place since 1 Dec 2026 (corrected 8 Dec 2026)",
  },
  {
    method: "POST",
    path: "/v1/projects/{workspace}/shares",
    reason: "url and token were documented as always strings; its value is answered once and an Idempotency-Key replay has answered null in its place since 1 Dec 2026 (corrected 8 Dec 2026)",
  },
  {
    method: "POST",
    path: "/v1/projects/{workspace}/hooks/{flow}/test",
    reason: "event was documented as always an object; it is held back the same way and an Idempotency-Key replay has answered null in its place since 1 Dec 2026 (corrected 8 Dec 2026)",
  },
  {
    method: "POST",
    path: "/v1/projects/{workspace}/deploy",
    reason: "files was documented as a path → content object; the route has only ever taken an array of { path, content } and refuses an object with 400 (corrected 30 Oct 2026)",
  },
  {
    method: "GET",
    path: "/v1/billing",
    reason: "balance was documented but never answered — the field has always been balanceUsd (corrected 30 Oct 2026)",
  },
  {
    method: "POST",
    path: "/v1/billing/partner/plans",
    reason: "maxUsd was left out of the document; the route has refused a purchase without it (400) since it was built (corrected 27 Nov 2026, FOL-413)",
  },
  {
    method: "POST",
    path: "/v1/billing/partner/plans/offer",
    reason: "the document showed the organization's whole plan and balanceUsd; the route has only ever answered plan { plan, status, periodEnd } and shortfallUsd per size (corrected 27 Nov 2026, FOL-413)",
  },
  {
    method: "GET",
    path: "/v1/signup/waitlist/estimate",
    reason: "place was documented as optional; the route has refused a call without it (400) since it was built (corrected 9 Dec 2026, FOL-770, Codex)",
  },
];

/** `Deprecation: @<epoch>` (RFC 9745), `Sunset: <HTTP-date>` (RFC 8594) and
 *  a `Link rel="deprecation"` when there is somewhere to read about it. */
export function deprecationHeaders(d: Pick<Deprecation, "deprecatedAt" | "sunsetAt" | "link">): Record<string, string> {
  const out: Record<string, string> = {
    deprecation: `@${Math.floor(Date.parse(d.deprecatedAt) / 1000)}`,
  };
  if (d.sunsetAt) out.sunset = new Date(d.sunsetAt).toUTCString();
  if (d.link) out.link = `<${d.link}>; rel="deprecation"; type="text/html"`;
  return out;
}

/** The deprecation that covers this request, if any. */
export function deprecationFor(method: string, pathname: string, list: Deprecation[] = DEPRECATIONS): Deprecation | null {
  return list.find((d) => d.method === method.toUpperCase() && d.path.test(pathname)) ?? null;
}

// ------------------------------------------------------------- what's new

export interface ApiChangelog {
  /** The version a caller with no header and no pin gets. */
  current: string;
  /** How long a superseded version keeps working, at least. */
  supportMonths: number;
  /** Every version a caller may pin, newest first, with the breaking
   *  changes it introduced (none for the first). */
  versions: { version: string; changes: string[] }[];
  /** Routes on their way out. */
  deprecations: { route: string; deprecatedAt: string; sunsetAt: string | null; link: string | null }[];
}

/** The API's own changelog, for What's new, /v1/changelog and the CLI: the
 *  versions, what each one broke, and what is deprecated. */
export function apiChangelog(changes: VersionChange[] = VERSION_CHANGES, deprecations: Deprecation[] = DEPRECATIONS): ApiChangelog {
  return {
    current: CURRENT_API_VERSION,
    supportMonths: VERSION_SUPPORT_MONTHS,
    versions: releasedVersions(changes)
      .reverse()
      .map((version) => ({ version, changes: changes.filter((c) => c.version === version).map((c) => c.summary) })),
    deprecations: deprecations.map((d) => ({ route: d.route, deprecatedAt: d.deprecatedAt, sunsetAt: d.sunsetAt ?? null, link: d.link ?? null })),
  };
}

// Owner-approved route removals before paying customers (CLAUDE.md). The
// guard accepts a newly recorded removal only for this exact method/path.
const inboundRemovals = [
  { method: "GET", path: "/v1/hooks/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/hooks/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/inbox/{tenant}/{workspace}/{flow}" },
  { method: "POST", path: "/v1/events/{tenant}/{workspace}/{runId}" },
].map((op) => ({ ...op, reason: "R2 owner-approved removal, 16 Dec 2026. CLI and docs moved to /v1/inbound/{id} in the same release." }));

// Freeze the retired inventory independently of future project routes.
export const projectRouteRemovals = [
  { path: "/v1/workspaces", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}", methods: ["GET", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/a2a", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/agents", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/agents/{agent}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/agents/{agent}/run", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/agents/import", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/assets", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/assistant", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/check", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/connections", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/deploy", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/compare", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/grade", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/grades", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/improve", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/evals/{evalName}/run", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/evals/trends", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/export", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/flows", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}/filter", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/flows/{flow}/run", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/flows/draft", methods: ["POST", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/history", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}/rotate", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/hooks/{flow}/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/import", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/notify/deliveries", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/notify/deliveries/{id}/redeliver", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/notify/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/observe", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/pause", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/proposals", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/proposals/{id}", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/repo", methods: ["GET", "PUT", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/restore", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}", methods: ["GET", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/answer", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/approve", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/archive", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/calls/{callId}", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/compare", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/files", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/live", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/live/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/message", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/promote", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/rerun", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/stop", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/{runId}/trace", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/runs/bulk", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/runtimes", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/service-accounts", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/service-accounts/{id}", methods: ["PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/sessions", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}", methods: ["PATCH"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/messages", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/messages/take", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/owner", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/sessions/{context}/trust", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/shared-agent", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/revision", methods: ["GET", "POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/seen", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/stop", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/shared-agent/stream", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/shares", methods: ["GET", "POST", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/snapshots", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/socket", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/source", methods: ["GET", "PUT", "PATCH", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/source/share", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/storage", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/workspaces/{workspace}/storage/download", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/storage/extract", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/storage/preview", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/storage/upload-url", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/tools/{tool}/test", methods: ["POST"] },
  { path: "/v1/workspaces/{workspace}/triggers", methods: ["GET"] },
  { path: "/v1/workspaces/{workspace}/vocabulary", methods: ["GET"] },
].flatMap(({ path, methods }) => methods.map((method) => ({ method, path, reason: "R1a owner-approved removal. Use /v1/projects with the same method and suffix." })));

export const shelfRouteRemovals = [
  { path: "/v1/library/{kind}", methods: ["GET", "POST", "PUT", "DELETE"] },
  { path: "/v1/library/{kind}/history", methods: ["GET"] },
  { path: "/v1/library/skills/import", methods: ["POST"] },
  { path: "/v1/library/gallery", methods: ["GET", "POST"] },
].flatMap(({ path, methods }) => methods.map((method) => ({ method, path, reason: "R1c owner-approved removal. Use the current organization shelf." })));

export const ROUTE_REMOVALS = [...inboundRemovals, ...projectRouteRemovals, ...accountRouteRemovals, ...shelfRouteRemovals, ...organizationRouteRemovals];
