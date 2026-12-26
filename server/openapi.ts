import { projectResponseRoute, projectResponseSchema } from "./project-response-names.ts";
// The OpenAPI 3.1 document served at /v1/openapi.json.
//
// Paths and methods come from server/openapi-routes.ts, which
// scripts/gen-openapi.mjs writes from the route files themselves (and the
// one-line descriptions in foldrun-docs/api.md) — so the spec cannot drift
// from what the server answers; tests/openapi.test.ts fails when it would.
//
// Request and response schemas: every operation has one (30 Oct 2026), in
// server/openapi-shapes/<group>.ts, written from what the handler validates
// and answers — or a sentence saying why it has none (tests/openapi-coverage
// .test.ts). The API guard (scripts/api-guard.mjs) can only protect fields a
// schema names, which is why they matter.

import { OneWalletShape, WalletFieldsProps } from "./openapi-shapes/billing-keys.ts";
import { CustomerModelPrice } from "./openapi-shapes/account.ts";
import { BATCH_SHAPES, batchPaths } from "./openapi-shapes/batches.ts";
import { ROUTES as ALL_ROUTES } from "./openapi-routes.ts";
import { billing, freeBilling } from "@/platform/billing";
import { CURRENT_API_VERSION, deprecationFor } from "./api-version.ts";

import { type Schema, type Shape, obj, str, bool, int, arr, GENERIC, Issue, Run, EffectiveFlag, Failure, WaitedStep, FileEncoding, RunCaps, LaunchCapsHeld } from "./openapi-shapes/kit.ts";

const sourceEdge = obj({ kind: str(), name: str(), path: { type: ["string", "null"] }, field: str(), line: int },
  ["kind", "name", "path", "field", "line"]);
const sourceLinks: Shape = {
  query: [{ name: "path", required: true, description: "relative source document path" }],
  response: obj({ path: str(), links: arr(sourceEdge), backlinks: arr(sourceEdge) }, ["path", "links", "backlinks"]),
};

/** A start's `agents`: how many the run has, or with ?wait=true each one's
 *  verdict (server/wait.ts, FOL-657); and the verdict's other fields. */
const startedAgents: Schema = { oneOf: [int, arr(WaitedStep)], description: "how many agents the run has; with wait: each one, why it failed and each try's (FOL-657)" };
const waitVerdict = {
  status: str("with wait: the run's status"), result: { type: ["string", "null"], description: "with wait: what it produced" },
  failure: { ...Failure, type: ["object", "null"] }, costUsd: { type: "number" }, timedOut: bool, awaitingApproval: bool,
  outcome: str("with wait: the one outcome the runs list gives — stopped for a run a person stopped, whose status stays failed"),
};

/** A plan limit's figure: a whole number, "unlimited", a switch, or null (not set). */
const LimitFigure: Schema = { description: "a count (a whole number or \"unlimited\"), minutes, or a switch; null while plan limits are off" };
/** The plan's limits (app/v1/organization/limits, FOL-713 step 6). */
const PlanLimitsView: Schema = obj({
  on: { type: "boolean", description: "plan limits are enforced for this organization" },
  plan: { type: ["string", "null"], description: "wallet, starter, pro, max or ultra; null when exempt or no plans are sold" },
  exempt: { type: "boolean", description: "limits are on and this organization is not held to them" },
  problem: { type: "string", description: "why limits read off on this server although switched on" },
  limits: { type: "array", items: obj({ name: str("teams_owned | members | projects | api_keys | scheduled_flows | schedule_min_minutes | a2a_publish | runs_at_once | koder_sessions_at_once | browsers_at_once | compute_vcpu | compute_memory_gib | sandbox_vcpu | sandbox_memory_gib | run_minutes | fast_lane | api_rate | storage_gb | fable_models"), kind: str("count | minutes | switch | amount"), unit: str("vCPU | GiB | minutes | × | GB, for an amount"), per: str("person | account"), waits: { type: "boolean", description: "true: past this limit new work waits for room, nothing is refused (runs, cloud koder sessions and cloud browsers at once)" }, allowed: LimitFigure, used: { type: ["integer", "null"], description: "what is held now, whole (an amount rounded up); null for a caller held to some projects" }, usedAmount: { type: ["number", "null"], description: "an amount's exact value (vCPU or GiB, may be fractional); only on kind amount" } }) },
  plans: { type: ["object", "null"], description: "every plan's figures: { wallet, starter, pro, max, ultra } → { <limit>: figure }; ultra only while it is on sale or held" },
  forSale: { type: "array", items: { type: "string" } },
});

/** The account's beta and its beta flags (app/v1/organization/beta). */
const BetaView = obj({
  beta: { type: "boolean", description: "whether the organization is in the beta" },
  flags: arr(obj({ name: str(), description: str(), on: bool, source: str("account | global | beta | rollout | default") }), "the beta flags, as they stand for this organization"),
}, ["beta", "flags"]);

/** What revoking a deleted or replaced oauth2 secret's tokens at its
 *  provider came to (RFC 7009); absent when there was nothing to revoke. */
const OAuthRevoked: Schema = {
  type: "object",
  description: "revoking the old oauth2 grant at the provider (RFC 7009): skipped (no-revocation-url, shared-grant, same-app, unreadable), revoked (token types the provider accepted), error (reported; the write still happened)",
  properties: {
    skipped: { type: "string", enum: ["no-revocation-url", "shared-grant", "same-app", "unreadable"] },
    revoked: { type: "array", items: { type: "string", enum: ["refresh_token", "access_token"] } },
    error: { type: "string" },
  },
};
import { GROUP_SHAPES } from "./openapi-shapes/index.ts";
import { type HeaderSpec, notifyHeaders, subscriptionHeaders, runBodySchema, noticeBodySchema, testBodySchema, RECEIVER_RULE } from "./webhook-spec.ts";
import { jsonOnly } from "./csrf.ts";

/** Routes that carry their own proof (a token in the URL, a signature) or
 *  none at all — everything else takes the bearer key or the session. */
const OPEN = [
  /^\/v1\/repos\/webhooks\/(github|gitlab)$/,
  /^\/v1\/schemas\/[^/]+$/,
  /^\/v1\/healthz$/, /^\/v1\/version$/, /^\/v1\/openapi\.json$/, /^\/v1\/asyncapi\.json$/,
  /^\/v1\/status(\/history)?$/,
  /^\/v1\/signup(\/spots|\/waitlist(\/estimate)?)?$/, /^\/v1\/pricing$/,
  /^\/v1\/inbound\//, /^\/v1\/approve\//, /^\/v1\/unsubscribe$/,
  /^\/v1\/billing\/stripe$/, /^\/v1\/billing\/confirm$/,
  // A storefront's HMAC signature (X-Foldrun-Partner/Timestamp/Signature), never a key.
  /^\/v1\/billing\/partner\//,
  /^\/v1\/auth\/(signup|login|forgot|reset|verify|mfa\/verify)$/, /^\/v1\/cli\/login(\/\{id\})?$/, /^\/v1\/oauth\/callback$/, /^\/v1\/oauth\/(client-metadata|presets)$/,
  // An app signing in (server/oauth-sign-in.ts): there is no key yet; that is what is being made.
  /^\/v1\/signin\/(authorize|device|verify|token|revoke)$/,
  /^\/s\//,
];
/** One method open on a path whose others are not. */
const OPEN_OPS = new Set(["GET /v1/cli/authorize", "GET /v1/auth/session"]);
export const isOpen = (p: string, method?: string) => OPEN.some((r) => r.test(p)) || (method !== undefined && OPEN_OPS.has(`${method} ${p}`));

/** GET /v1/organization/api (server/api-facts.ts apiFactsFor). */
const AccountApi = obj({
  version: obj({ current: str(), pinned: { type: ["string", "null"] }, effective: str(), supported: { type: "array", items: str() }, supportMonths: int }),
  limits: obj({ plan: str(), windowSeconds: int, perCredential: obj({ read: int, write: int }), perAccount: obj({ read: int, write: int }), multiple: { type: "number", description: "the plan's API rate, times the base, while plan limits hold the organization; absent otherwise" } }),
  urls: obj({ api: { type: ["string", "null"], description: "where programs call: keys, the CLI, Claude Code (FOLDRUN_PUBLIC_API_URL); null: the dashboard's address answers them" }, app: { type: ["string", "null"], description: "the dashboard's address (FOLDRUN_PUBLIC_URL)" } }),
  usage: {
    ...obj({
      days: int,
      versions: { type: "array", items: obj({ version: str(), requests: int, lastSeen: str() }) },
      deprecated: {
        type: "array",
        items: obj({
          route: str(), requests: int, lastSeen: str(),
          callers: { type: "array", items: obj({ credential: str("who called: a key's prefix or a person"), requests: int, lastSeen: str() }) },
          deprecatedAt: { type: ["string", "null"] }, sunsetAt: { type: ["string", "null"] }, link: { type: ["string", "null"] },
        }),
        description: "deprecated routes the organization still calls",
      },
    }),
    type: ["object", "null"],
    description: "the organization's API use over the last 30 days; null to a caller limited to some projects (it names who calls each route), or when it could not be read",
  },
  usageHidden: { ...bool, description: "true: usage is withheld because the caller is limited to some projects" },
});

const nstr = (description?: string): Schema => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const nullable = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });

// The In/Out doors (server/connections.ts): names, hosts and paths, never a secret's value.
const CONNECTION_ROWS = (extra: Record<string, Schema>): Record<string, Schema> => ({
  remotes: { type: "array", items: obj({ ...extra, name: str(), card: str("the agent card's origin: a path or query may hold a token, so the card's own address is in the file"), origin: str(), secret: str("the vault secret's NAME it authenticates with"), agents: { type: "array", items: str() }, file: str() }) },
  mcpServers: { type: "array", items: obj({ ...extra, ...(extra.project ? { project: nstr("project name, or null for an organization tool") } : {}), name: str(), transport: str("http | sse | stdio"), target: str("the URL's origin, or the program's file name (\"program\" when it cannot be read safely)"), authenticated: { type: "boolean" }, agents: { type: "array", items: str() }, file: str() }) },
  apis: { type: "array", items: obj({ ...extra, ...(extra.project ? { project: nstr("project name, or null for an organization tool") } : {}), name: str(), kind: str("http | openapi | graphql | grpc | websocket"), target: str("the base URL's origin"), methods: { type: "array", items: str() }, authenticated: { type: "boolean" }, agents: { type: "array", items: str() }, file: str() }) },
  sites: { type: "array", items: obj({ ...extra, host: str(), from: { type: "array", items: str(), description: "an agent's name, project, organization or tool <name>" } }) },
});
const CONNECTIONS = obj(CONNECTION_ROWS({}));
const CONNECTIONS_TEAM = obj(CONNECTION_ROWS({ project: str("the project it is written in") }));

/** The webhooks foldrun SENDS, as OpenAPI 3.1 describes outgoing calls: a
 *  workspace's `notify:` url, and an account's webhook subscriptions
 *  (POST /v1/webhooks). Built from server/webhook-spec.ts, which the AsyncAPI
 *  document (/v1/asyncapi.json) is built from too; docs/notifications.md. */
const headerParams = (headers: Record<string, HeaderSpec>) =>
  Object.entries(headers).map(([name, x]) => ({ name, in: "header", required: x.always, description: x.description, schema: x.schema }));
const outgoing = (summary: string, description: string, headers: Record<string, HeaderSpec>, links: boolean) => ({
  post: {
    summary,
    description: `${description} ${RECEIVER_RULE()}`,
    parameters: headerParams(headers),
    requestBody: {
      required: true,
      // anyOf: a notice's fields are a run body's too, so a body matches more than one.
      content: { "application/json": { schema: { anyOf: [runBodySchema({ links }), noticeBodySchema(), testBodySchema()] } } },
    },
    responses: { "2XX": { description: "Received; no retry" } },
  },
});
const NOTIFY_WEBHOOKS = {
  runNotification: outgoing(
    "A run finished, stopped, or is waiting on a person, or something did not happen (notify:)",
    "POSTed to the project's notify: url, for the events its `events:` lists.",
    notifyHeaders(),
    true,
  ),
  subscriptionEvent: outgoing(
    "An event, to an organization's webhook subscription (POST /v1/webhooks)",
    "POSTed to each enabled subscription whose events take it (and whose projects, when it names any, include the event's), always signed with the subscription's secret. The body is notify:'s, without approve and reject links.",
    subscriptionHeaders(),
    false,
  ),
};

/** The spendable credit balance in USD. */
const CreditPots: Schema = obj({
  boughtUsd: { type: "number", description: "credits from top-ups and unexpired grants, including monthly credits" },
});

const PlanTermsProps: Record<string, Schema> = {
  id: str(), name: str(), feeUsd: { type: "number" }, creditsPerMonth: { ...int, description: "the credits a period gives, which end with it: on one wallet the subscription's own, for everything; on the older terms the included ones" },
  storageGb: int,
  computeAtOnce: obj({ vcpu: { type: "number" }, memGiB: { type: "number" } }),
  lane: str("normal | fast"),
  paysForTokens: { ...bool, description: "whether a subscription is live: on one wallet its credits pay for everything; on the older terms its subscription credit pays Claude tokens on /v1/messages only" },
};

const MeterRatesSchema: Schema = obj({
  creditUsd: { type: "number" }, vcpuUsdPerHour: { type: "number" }, ramUsdPerGibHour: { type: "number" },
  diskUsdPerGibMonth: { type: "number" }, storageUsdPerGbMonth: { type: "number" },
  networkUsdPerGb: { type: "number", description: "deprecated (3 Dec 2026): the dearer of networkInUsdPerGb and networkOutUsdPerGb" },
  networkInUsdPerGb: { type: "number", description: "per GB (10^9 bytes) a sandbox received from the internet; 0: not charged" },
  networkOutUsdPerGb: { type: "number", description: "per GB (10^9 bytes) a sandbox sent to the internet; 0: not charged" },
  margin: { type: "number", description: "the multiple on provider token prices on foldrun's models" },
});

const PricingCatalogueSchema: Schema = obj({
  version: { ...int, description: "the settings version the figures were read at" },
  creditUsd: { type: "number" },
  topUpMonths: { type: "number", description: "one wallet: how many months a top-up lasts; absent until it is on sale, while top-ups do not end" },
  subscriptions: arr(obj({
    id: str("starter | pro | max | ultra"), name: str(), priceUsd: { type: "number", description: "thirty days, USD — the console's gateway.plan_<size>_usd" },
    periodDays: int,
    model: obj({ weekUsd: { type: ["number", "null"], description: "the model allowance in a 7-day window, USD at list prices" }, monthUsd: { type: ["number", "null"], description: "the same for the 30-day period; null: the size has no monthly allowance set by default (an organization's own monthly cap may still give it one — credits.allowance.monthUnset on GET /v1/organization/usage, and allowance.monthUnset on GET /v1/billing/coding-plan, say it for an organization; FOL-780)" } }),
    storageGb: { type: "number", description: "GB of stored files the size includes; beyond it storage is charged by the GB-month" },
    fable: { type: "boolean", description: "Fable models are inside the allowance (the plan limits' fable_models figure while they hold, else Max and Ultra)" },
    upgradeTo: { type: ["string", "null"], description: "the size one up; null at the top" },
    creditsPerMonth: { type: "number", description: "one wallet: the credits a 30-day period gives, for everything (1 credit = $0.01); absent until it is on sale" },
    creditsPerWeek: { type: "number", description: "one wallet: the most of them one week may use" },
    claudeDiscount: { type: "number", description: "one wallet: what Anthropic's list price is divided by when these credits pay for Claude" },
  }), "the one subscription's sizes on sale, smallest first; a size the console has no price for is not listed"),
  plansSold: { ...obj({ foldrun: bool, cloudagent: bool }), description: "which brands' organizations may buy a subscription (the console's billing.plan_brands; CloudAgent only since 15 Dec 2026): a brand marked false pays as it goes from the wallet and its site shows no plan" },
  contact: obj({ label: str() }),
  meters: arr(obj({ meter: str("vcpu | ram | disk | storage | network | network_in | network_out (network is deprecated: the dearer way; network_in and network_out are per GB of 10^9 bytes received and sent)"), unit: str(), usd: { type: "number" }, over: str("what the rate applies over, when it is not every unit") })),
  tools: arr(obj({
    tool: str("web_search | web_fetch | web_browse | extract | docs"), unit: str("call, browser-minute, page, …"), usd: { type: "number", description: "USD per unit, the console's pricing.tool_*" },
    minimum: str("the least charged, e.g. 1 minute"), charged: { type: "boolean", description: "deprecated: false was extract's before it was charged (FOL-569); no longer written" },
    forSale: { type: "boolean", description: "false: the operator has set no price for this unit, so it is not sold (usd is 0); absent: on sale at usd" },
  }), "the platform tools' prices; a failed call is free; extract is charged per page, scanned page and minute of audio or video it read"),
  example: obj({ name: str(), vcpu: { type: "number" }, memGiB: { type: "number" }, creditsPerHour: { type: "number" } }),
  models: obj({
    margin: { type: "number" }, providers: arr(str()), soon: arr(str(), "providers on their way"),
    prices: arr(CustomerModelPrice),
  }),
});

// In/Out S2: a project's service account, and one of its keys as listed (never its secret).
const SERVICE_KEY = obj({ id: str(), prefix: str(), label: str(), flows: arr(str()), maxTasks: { type: ["integer", "null"] }, createdAt: str(), issuedBy: { type: ["string", "null"], description: "who issued it; the key is the organization's, not theirs" }, expiresAt: { type: ["string", "null"] }, lastUsedAt: { type: ["string", "null"] }, lastIp: { type: ["string", "null"] }, replacedBy: { type: ["string", "null"], description: "rotated: the key that replaces it, in this one's grace — rotate that one" } });
const SERVICE_ACCOUNT = obj({ id: str("sa_…"), name: str(), description: { type: ["string", "null"] }, createdAt: str(), createdBy: str(), disabledAt: { type: ["string", "null"] }, keys: { ...arr(SERVICE_KEY), description: "its live keys (in the list only)" } });

const MOVE_STATUS = { type: "string", enum: ["requested", "awaiting_name_confirmation", "accepted", "declined", "cancelled", "expired", "moving", "moved", "failed"] };
const MOVE_IMPACT = arr(obj({
  kind: str(), disposition: { type: "string", enum: ["moves", "stays", "revoked", "reconnect"] },
  count: nullable(int), bytes: int,
}, ["kind", "disposition", "count"]));
const MOVE_BLOCKERS = arr(obj({ code: str(), count: int }, ["code", "count"]));
const MOVE_CAPACITY = obj({
  projects: obj({ used: int, limit: nullable(int), fits: bool, nameAvailable: bool }, ["used", "limit", "fits", "nameAvailable"]),
  storage: obj({
    usedBytes: nullable(int), incomingBytes: nullable(int), projectedBytes: nullable(int), includedBytes: nullable(int), withinAllowance: nullable(bool),
  }, ["usedBytes", "incomingBytes", "projectedBytes", "includedBytes", "withinAllowance"]),
}, ["projects", "storage"]);
const MOVE_FIELDS = {
  id: str(), project: str(), status: MOVE_STATUS, expiresAt: { type: "string", format: "date-time" },
  direction: { type: "string", enum: ["incoming", "outgoing"] }, sourceOrganization: str(), targetProject: str(),
  phase: str(), failure: str(), checklist: arr(str()),
};
const REQUIRED_MOVE_FIELDS = ["id", "project", "status", "expiresAt", "direction"];
const MOVE_DECISION_RECEIPT = obj({ id: str(), status: MOVE_STATUS }, ["id", "status"]);
const MOVE_ID_DESTINATION = { ...obj({ organizationId: str() }, ["organizationId"]), additionalProperties: false };
const MOVE_EMAIL_DESTINATION = { ...obj({ ownerEmail: { type: "string", format: "email" } }, ["ownerEmail"]), additionalProperties: false };

/** Written before the per-group files (kept as they were). */
const LEGACY_SHAPES: Record<string, Shape> = {
  "GET /v1/projects/{project}/move/targets": {
    query: [{ name: "q", description: "Filter eligible destination organizations by name or ID" }],
    response: obj({ organizations: arr(obj({ id: str(), name: str() }, ["id", "name"])) }, ["organizations"]),
  },
  "POST /v1/projects/{project}/move": {
    body: { oneOf: [
      obj({ to: MOVE_ID_DESTINATION, preview: { type: "boolean", const: true } }, ["to", "preview"]),
      obj({ to: { oneOf: [MOVE_ID_DESTINATION, MOVE_EMAIL_DESTINATION] }, preview: { type: "boolean", const: false } }, ["to"]),
    ] },
    response: obj({
      impact: arr(obj({
        kind: str(), disposition: { type: "string", enum: ["moves", "stays", "revoked", "reconnect"] },
        count: { ...nullable(int), description: "Record count. Null for an organization-wide category that stays." }, bytes: int, names: arr(str(), "Bounded sample of names or labels, without credential values"),
      }, ["kind", "disposition", "count"])),
      blockers: arr(obj({ code: str(), count: int }, ["code", "count"])),
      capacity: obj({
        projects: obj({ used: int, limit: nullable(int), fits: bool, nameAvailable: bool }, ["used", "limit", "fits", "nameAvailable"]),
        storage: obj({
          usedBytes: nullable(int), incomingBytes: nullable(int), projectedBytes: nullable(int), includedBytes: nullable(int),
          withinAllowance: { ...nullable(bool), description: "Whether projected storage fits in the included allowance. Excess storage is metered." },
        }, ["usedBytes", "incomingBytes", "projectedBytes", "includedBytes", "withinAllowance"]),
      }, ["projects", "storage"]),
    }, ["impact", "blockers", "capacity"]),
  },
  "GET /v1/organization/project-moves": {
    query: [
      { name: "direction", required: true, description: "Which side of the move this organization is on", schema: MOVE_FIELDS.direction },
      { name: "cursor", description: "The previous page's nextCursor" },
    ],
    response: obj({ moves: arr(obj(MOVE_FIELDS, REQUIRED_MOVE_FIELDS)), nextCursor: nullable(str()) }, ["moves", "nextCursor"]),
  },
  "GET /v1/organization/project-moves/{id}": {
    response: obj({
      ...MOVE_FIELDS, impact: MOVE_IMPACT, blockers: MOVE_BLOCKERS, capacity: MOVE_CAPACITY,
      skillMapping: { type: "array", items: obj({ from: str(), to: str() }) },
      reviewVersion: str(), accessCount: int, needsNameConfirmation: bool, sourceUnavailable: bool, executionAvailable: bool, executionBlocker: str(),
    }, REQUIRED_MOVE_FIELDS),
  },
  "POST /v1/organization/project-moves/{id}/decision": {
    body: obj({
      action: { type: "string", enum: ["accept", "decline", "cancel", "propose_name", "confirm_name"] },
      projectName: str("The proposed name (propose_name)"), reviewVersion: str("The current review (accept and confirm_name)"),
      execute: bool,
    }, ["action"]),
    response: MOVE_DECISION_RECEIPT,
  },
  "GET /v1/projects/{project}/runs": {
    query: [
      { name: "limit", description: "newest first; default 50, at most 500 — counted after the filters" },
      { name: "tool", description: "a step called a tool whose name contains this" },
      { name: "tool_error", description: "1: a tool call errored" },
      { name: "agent", description: "a step was this agent" },
      { name: "model", description: "a step ran a model whose name contains this" },
      { name: "min_tokens", description: "input tokens, all steps together (50000 or 50k)" },
      { name: "min_secs", description: "the run took at least this long" },
      { name: "context", description: "the runs of one conversation: its context id, exactly (FOL-162)" },
      { name: "customer", description: "the runs for one end customer, exactly (FOL-168)" },
      { name: "request", description: "the run started under this request id, exactly (FOL-482): how a client finds the start whose answer it lost" },
      { name: "before", description: "the next page: the `next` of the page before (a cursor, <startedAt>~<runId>), a time (runs that started before it) or a run id of this project (runs older than it); a cursor that is neither is a 400" },
    ],
    response: obj({
      runs: { type: "array", items: Run },
      next: { type: ["string", "null"], description: "pass as before= for the page after this one; null when no older run matches" },
    }),
  },
  "GET /v1/projects/{project}/runs/{runId}": {
    query: [{ name: "wait", description: "true blocks until the run stops or timeout" }, { name: "timeout", description: "seconds, default and at most 100, counted from when the request arrived; still going then: 202 with timedOut and a Location to ask again" }],
    response: {
      ...Run,
      properties: {
        ...(Run as { properties: Record<string, unknown> }).properties,
        billedBeforeMove: { type: "boolean", description: "True for a retained run paid for before it moved to this organization" },
        chargedUsd: { type: ["number", "null"], description: "what the organization was charged for it (the ledger's line, USD); null until the run settles — the worker settles it as it ends, an hourly pass retries one that failed to" },
        creditsPerUsd: { type: ["number", "null"], description: "the console's credits per US dollar (billing.credits_per_usd; 1 credit = $0.01 is 100), so a client shows this answer's USD amounts as credits; null: show dollars" },
        estimatedUsd: { type: "number", description: "what it costs at foldrun's list price so far — the run's own line on the console's prices (compute, traffic) plus every model and tool call foldrun's door has finished for it, each attempt's and the one still going included; a call still streaming is not in it yet. The figure until it settles" },
        coveredUsd: { type: ["number", "null"], description: "the part of chargedUsd a plan's credit paid (the rest came from the wallet); null until the run settles" },
        settled: { type: "boolean", description: "chargedUsd is final: the run's own line and its model calls' lines are written" },
        // With wait=true the body is the waited verdict instead (server/wait.ts),
        // the same as the 202's: on a 200 when the run ended (FOL-657).
        ok: { type: "boolean", description: "with wait: the run succeeded" },
        runId: str("with wait: the run's id (the run itself carries it as id)"),
        result: waitVerdict.result,
        costUsd: { type: "number", description: "the run's token cost at the models' list prices, its steps' costUsd summed — the same figure as the runs list and the wait verdict; not the bill: chargedUsd is, and on an organization whose charges are waived it is 0 beside this" },
        timedOut: { type: "boolean", description: "with wait: still going at the timeout" },
        awaitingApproval: { type: "boolean", description: "with wait: waiting on a person" },
      },
      description: "The run, including optional agents[].questions[].browser for paid requests for help and agents[].events[].browser details for browser.launch (requestedEngine, engine, version, optional fallbackReason), phases, pressure, failures and confirmed OOM. With wait=true, the waited verdict — ok, runId, status, result, failure, costUsd, timedOut, awaitingApproval and steps, each with its failure and tries (see the 202)",
    },
  },
  "POST /v1/projects/{project}/flows/{flow}/run": {
    body: obj({ task: str("delivered to the first step"), caps: RunCaps, tags: { type: "array", items: str() }, from: int, test: bool, fresh: { type: "boolean", description: "run every reuse: step fresh, looking up no kept answer; the answers are still kept for the next run (FOL-668)" }, context: str("a conversation this run is a turn of: 1–200 printable ASCII characters; its first step reads the earlier runs of the same context (FOL-162). Not with from"), customer: str("which of your own users this run is for (FOL-168): an opaque id, 1–128 of letters, digits and . _ : @ -; never personal data. Limits and blocks follow it, and the model provider is told a hash of it as its end-user id"), inputs: { type: "array", items: str(), description: "files to hand the run: storage paths, as GET …/storage lists them — at most 20, 100 MiB together; staged at agents/<name>/inputs/ for the first step; not with from, held as they are now (FOL-163). Needs the k8s or container sandbox (409 otherwise); 404 names a path with no stored file" }, allowedHosts: { type: "array", items: str(), maxItems: 50, description: "the hosts every step of this run may reach, exact names such as preview-42.example.com (no wildcard, address or port), at most 50 (FOL-695). It only narrows: a host must also be one the agent's network: allows. [] reaches no host. Refused at the egress proxy and the sandbox's wall; the run's steps get no web search, no outside agents (remotes:), and only foldrun's own browser. A rerun is held to the same list. Needs the hosted sandbox; a step is refused before it runs on an install that cannot hold it" }, budget: { type: "number", minimum: 0.01, maximum: 100000, description: "USD at or below the flow's budget. Omit to inherit the flow budget. Null or an amount above the ceiling returns 400. Once the run has spent it, it asks a person before it starts the next step (POST …/runs/<id>/approve with the gate: continue once, raise, or reject). A step already started finishes" } }),
    response: obj({ ok: bool, runId: str(), agents: startedAgents, launchCapsHeld: LaunchCapsHeld, ...waitVerdict, test: bool, started: bool, reason: str(), context: str("the context, when one was given"), inputs: { type: "array", items: str(), description: "the storage paths it was handed, when any" }, customer: str("the end customer, when one was named"), allowedHosts: { type: "array", items: str(), description: "the hosts the run is held to, when a list was given (FOL-695)" }, budget: { type: ["number", "null"], description: "the run's own budget, when the start set one (FOL-669)" } }),
    query: [{ name: "wait", description: "true answers when the run stops" }],
  },
  "POST /v1/projects/{project}/deploy": {
    body: obj(
      {
        // An array of { path, content } — the route refuses anything else. It
        // was documented as a path → content map until 30 Oct 2026 (a
        // SCHEMA_CORRECTIONS entry in server/api-version.ts says so).
        files: { type: "array", items: obj({ path: str(), content: str(), encoding: str("base64: content is the file's bytes in base64 (a skill's attachment: an image, a PDF); absent: UTF-8 text") }, ["path", "content"]), description: "every file of the project; at most 10 MB of content in all" },
        commit: { type: ["string", "null"] }, force: bool, dryRun: bool,
        expectRemoved: { type: "array", items: str(), description: "the removals a person confirmed" },
      },
      ["files"],
    ),
    response: obj({
      ok: bool, applied: bool,
      issues: { type: "array", items: GENERIC, description: "dry run: { where, message } the deploy would refuse on" },
      removed: { type: "array", items: str() },
      added: { type: "array", items: str() }, updated: { type: "array", items: str() },
      warnings: { type: "array", items: obj({ where: str(), message: str() }) },
      blockedBy: { type: "array", items: str(), description: "dry run: runs in flight that would block the swap" },
      commit: { type: ["string", "null"], description: "applied: the commit the project now runs, when known" },
      preserved: { ...int, description: "applied: files kept that the deploy does not own (state, memory, storage)" },
      policy: { ...obj({ status: int, code: str("a2a_widening | a2a_secret_code | a2a_accept_risk, when the refusal has one"), error: str() }), description: "dry run: why the real deploy would be refused by the project's policy — a policy key or a2a: past an editor, an agent widened behind a published flow, a secret-and-code agent with no accept_risk. Absent when it would not be" },
    }),
  },
  "GET /v1/projects/{project}/check": {
    query: [
      { name: "security", description: "1 keeps the security categories: secret, security, content, supply-chain" },
      { name: "rule", description: "one rule id or category; repeatable or comma-separated" },
      { name: "online", description: "1 adds the network checks: known vulnerabilities for exact runtime pins (OSV) and remote MCP servers' tool text" },
    ],
    response: obj({
      workspace: str(),
      coverage: obj({ read: int, total: int, skipped: { type: "array", items: obj({ path: str(), bytes: int, reason: str() }) } }),
      counts: obj({ error: int, warn: int, info: int }),
      findings: {
        type: "array",
        items: obj(
          { rule: str("e.g. secret/hardcoded"), level: str("error | warn | info"), file: str(), editable: { type: "boolean", description: "the finding names a file the project editor can open" }, line: int, message: str(), fingerprint: str("stable across edits elsewhere in the file") },
          ["rule", "level", "file", "message", "fingerprint"],
        ),
      },
      rules: { type: "array", items: GENERIC },
      online: obj({ problems: { type: "array", items: str() }, sources: { type: "array", items: obj({ source: str("osv or mcp:<server>"), checked: bool, problem: str() }) } }),
      // null before a workspace's first rescan.
      rescan: { ...obj({ checkedAt: str(), findings: int, pending: int, problems: { type: "array", items: str() } }), type: ["object", "null"] },
    }),
  },
  "GET /v1/projects/{project}/connections": {
    response: CONNECTIONS,
  },
  "GET /v1/organization/connections": {
    response: CONNECTIONS_TEAM,
  },
  "GET /v1/organization/ways-in": {
    response: obj({
      api: str("the REST API's base"), openapi: str("its OpenAPI document"), mcp: str("the MCP endpoint"),
      socket: str("the run socket, with <project> where a project's name goes"),
      messages: { type: ["string", "null"], description: "the model API (Anthropic Messages format) at the gateway's address: one model call, never an agent run; null where this install has no gateway" },
      projects: {
        type: "array",
        items: obj({
          project: str(), socket: str("the run socket, a WebSocket"),
          webhooks: { type: "array", items: str(), description: "flows a webhook starts (names); their addresses are in endpoints" },
          email: { type: "array", items: str(), description: "flows an email starts" },
          a2a: { type: "array", items: obj({ flow: str(), card: str("the agent card's URL"), published: bool }) },
          endpoints: {
            type: "array",
            description: "every flow's own way in, one per flow and door, with the checks at its door; never its token (Flow endpoints in the dashboard)",
            items: obj({
              flow: str(),
              door: { type: "string", enum: ["webhook", "email", "a2a"] },
              url: str("the address without its token: a webhook's or inbox's URL, an A2A card's URL"),
              filter: bool,
              signature: { type: ["string", "null"], description: "the scheme a webhook flow verifies (signature:), else null" },
              hooks: { type: "array", items: str(), description: "webhook.before hooks at the door, names as written" },
              startHooks: { type: "array", items: str(), description: "run.before hooks (on: run.before) asked before each new run of the flow: the organization's, the project's and the flow's own, in that order" },
              startHooksProblem: str("set when its run.before hooks cannot be worked out (a name with no hook, an unreadable AGENTS.md or flow): every start is refused until it is fixed"),
              published: { type: "boolean", description: "A2A only: published to outside agents" },
            }),
          },
        }),
      },
    }),
  },
  "GET /v1/projects/{project}/links": sourceLinks,
  "GET /v1/organization/library/links": sourceLinks,
  "GET /v1/projects/{project}/source": {
    query: [{ name: "path", description: "one file; omitted, the tree" }],
    response: obj({
      path: str("with ?path="), content: str("with ?path=: UTF-8 text or a base64 skill attachment"),
      encoding: FileEncoding,
      sha256: str("with ?path=: SHA-256 of the file bytes for PUT's ifMatch"),
      files: { type: "array", items: str(), description: "without ?path=: every file's project-relative path (runs/ and outputs/ left out)" },
    }),
  },
  "PUT /v1/projects/{project}/source": {
    body: obj(
      {
        path: str(),
        content: str(),
        encoding: FileEncoding,
        message: str("the revision's note"),
        ifMatch: { type: ["string", "null"], description: "sha256 from a GET; null: the caller saw no file there. 409 (with the current sha256, or null) if that is no longer so" },
        check: { type: "boolean", description: "refuse (422, with the issues, nothing written) when the file has an error a deploy would refuse" },
      },
      ["path", "content"],
    ),
    response: obj({
      ok: bool,
      path: str(),
      sha256: str(),
      content: str("the file as stored, only when that is not what was sent: a text file ends with exactly one newline"),
      issues: { type: "array", description: "the deploy's checks for this file, as it was saved: errors, warnings and notes", items: obj({ level: str("error | warn | info"), rule: str(), where: str(), message: str() }) },
    }),
  },
  "PATCH /v1/projects/{project}/source": {
    body: { ...obj({ from: str(), to: str(), dryRun: bool, updateReferences: bool }, ["from", "to"]), description: "Preview or rename a project source file or folder" },
    response: obj({ ok: bool, path: str("the new path"), changed: arr(str()), moves: arr(obj({ from: str(), to: str() })) }),
  },
  "DELETE /v1/projects/{project}/source": {
    query: [{ name: "path", description: "a file or folder to remove, required when the JSON body does not supply a path" }],
    body: obj({ path: str("a file or folder to remove") }, ["path"]),
    bodyOptional: true,
    response: obj({ ok: bool }),
  },
  "POST /v1/projects/{project}/source/share": {
    body: obj(
      {
        path: str("a skill, tool, knowledge or memory file; skills/x/SKILL.md or tools/x/tool.md (or the folder) moves the whole folder"),
        overwrite: { ...bool, description: "replace library files already at those paths (refused otherwise)" },
        dryRun: { ...bool, description: "answer what would move; nothing is written" },
      },
      ["path"],
    ),
    response: obj({
      ok: bool,
      kind: str("skills | tools | knowledge | memory"),
      unit: str("what moved: the folder, or the one file"),
      files: arr(obj({ from: str("its path in the project"), to: str("its path under the library's kind"), replaces: bool })),
      moved: { ...bool, description: "false for a dry run" },
    }),
  },
  "PATCH /v1/projects/{project}/agents/{agent}": {
    body: obj({
      list: obj({ key: str("subagents | agents | tools | skills"), name: str(), action: str("add | remove") }),
      set: obj({ key: str("description | sandbox | model"), value: str("for sandbox: own | parent; for model: fable, opus, sonnet, haiku, a pinned version (opus-5.5), a full id or provider/model — a retired word (fast, default, max) is refused") }),
      network: {
        type: ["object", "string", "array", "null"],
        description: "the sites its sandbox may reach: open | trusted | none, a list of sites, or { level, allow, defaults }; null inherits",
      },
      remote: obj({ action: str("add | remove"), name: str(), card: str("add: the https URL of its agent card"), secret: str("add: a vault secret NAME sent as a bearer token"), description: str() }),
    }),
    response: obj({ ok: bool, changed: bool }),
  },
  "GET /v1/oauth/presets": {
    response: obj({
      providers: { type: "array", items: obj({
        id: str(), label: str(), docs_url: str(), authorize_url: str(), token_url: str(),
        issuer: str(), scopes_example: str(), authorize_extra: { type: "object", additionalProperties: str() },
        token_auth: str(), token_format: str(), pkce: bool,
      }, ["id", "label", "docs_url", "authorize_url", "token_url", "scopes_example"]) },
    }, ["providers"]),
  },
  "GET /v1/secrets": {
    query: [{ name: "project", description: "that project's own store; omitted, the organization's" }],
    response: obj({
      secrets: {
        type: "array",
        items: obj({
          name: str(), scope: str("account | workspace"), updatedAt: str(),
          kind: str("oauth2 | service_account | file | ssh | api | client_cert | identity | token-exchange — absent for a plain value"),
          shadowed: { ...bool, description: "with ?project: this project's own entry hides an organization secret of the same name" },
          health: { ...GENERIC, type: ["object", "null"], description: "how the credential fared where it was last used; null before anything used it" },
          sites: { type: "array", items: str(), description: "bound: filled by the egress proxy for these sites alone, never in a sandbox" },
          workspaces: { type: "array", items: str(), description: "an organization secret limited to these projects (listed without ?project); absent: every project" },
        }),
      },
    }),
  },
  "PUT /v1/secrets": {
    body: obj(
      {
        name: str(), value: str("write-only, never returned"), project: str("that project's own store; omitted, the organization's"),
        create_only: { ...bool, description: "claim an unused name in this scope; 409 if the name is already stored" },
        oauth2: { ...GENERIC, description: "a refresh recipe: { token_url, refresh_url? (a separate HTTPS refresh endpoint), client_id, client_secret?, refresh_token?, grant_type? (refresh_token or client_credentials), extra?, token_auth? (client_secret_post, client_secret_basic, none or private_key_jwt; absent is the form body), token_format? (json for providers that require it), client_assertion_key? / _kid? / _alg? / _cert? (private_key_jwt), generate_key? (private_key_jwt with no key: one is made and its public_jwk answered), revocation_url?, dpop? (true: a DPoP key is made for it), dpop_key?, tls_client_cert? / tls_client_key? / tls_client_passphrase? (tls_client_auth) }" },
        service_account: GENERIC, ssh: GENERIC, api: GENERIC,
        client_cert: { ...GENERIC, description: "a client certificate for mutual TLS: { cert, key, passphrase?, export? }" },
        identity: { ...GENERIC, description: "a keyless cloud identity: { audience }" },
        token_exchange: { ...GENERIC, description: "token exchange (RFC 8693): { token_url, client_id, client_secret?, token_auth?, subject_secret (another secret's name), subject_token_type?, requested_token_type?, audience?, resource?, scope? }" },
        file: str(),
        scopes: str("with oauth2: the scopes consented to, kept for reconnecting"),
        refresh_token_expires_in: { ...int, description: "with oauth2: seconds the refresh token lasts" },
        sites: { type: "array", items: str(), description: "bind it to these sites as it is set (see PATCH)" },
        projects: { type: ["array", "null"], items: str(), description: "an ORGANIZATION secret limited to these existing projects, sealed with the value in one write; null for every project. Omit the project scope" },
      },
      ["name"],
    ),
    response: obj({
      ok: bool, name: str(), scope: str("account | workspace"),
      sites: { type: "array", items: str(), description: "when sites was sent" },
      workspaces: { type: ["array", "null"], items: str(), description: "when projects was sent" },
      revoked: OAuthRevoked,
      public_jwk: { type: "object", additionalProperties: true, description: "an oauth2 recipe with private_key_jwt: the public key to register with the provider" },
    }),
  },
  "PATCH /v1/secrets": {
    body: {
      ...obj(
        {
          name: str(),
          sites: { type: "array", items: str(), description: "api.example.com or *.example.com; [] unbinds. The secret must exist in that scope" },
          projects: { type: ["array", "null"], items: str(), description: "limits an ORGANIZATION secret to these existing projects; null opens it to every project, [] to none. Only a caller who holds every project can set this field" },
          project: str("that project's own store (sites only); omitted, the organization's"),
          ifProjects: { type: ["array", "null"], items: str(), description: "the list you last saw — refused with 409 if it changed meanwhile" },
        },
        ["name"],
      ),
      description: "sites, projects, or both — at least one",
    },
    response: obj({
      ok: bool, name: str(), scope: str("account | workspace"),
      sites: { type: "array", items: str(), description: "when sites was sent: the binding now" },
      workspaces: { type: ["array", "null"], items: str(), description: "when projects was sent: the limit now; null is every project" },
    }),
  },
  "DELETE /v1/secrets": { body: obj({ name: str(), project: str("that project's own store; omitted, the organization's") }, ["name"]), response: obj({ ok: bool, revoked: OAuthRevoked }) },
  "POST /v1/projects/{project}/runs/{runId}/rerun": {
    body: obj({
      at: { ...int, description: "where to start from: the number in the run, from 1 (the trace's numbering)" },
      agent: str("or: the first place this agent runs"),
      caps: RunCaps,
      allowedHosts: arr(str(), "Exact hosts at or below the source run's network ceiling. Omit to inherit the list."),
      budget: { type: "number", minimum: 0.01, maximum: 100000, description: "USD at or below the source run's launch budget and the current flow ceiling. Omit to inherit the tighter ceiling." },
      instruction: str("what the agent it starts from is told this once, in place of the flow's — the new run records it in rerunOf"),
    }),
    response: obj({ ok: bool, runId: str(), from: str(), agents: startedAgents, allowedHosts: arr(str()), launchCapsHeld: LaunchCapsHeld, ...waitVerdict }),
  },
  "GET /v1/projects/{project}/runs/{runId}/compare": {
    query: [{ name: "with", description: "the run to compare with; unasked, the newest earlier run of the flow that finished well, else the run this one re-ran" }],
    response: obj({
      comparison: { ...GENERIC, description: "{ base, run, revisionChanged, changedFiles (null when unknown), agents: [{ at (from 1), agent, base, run, changes }] } — each side { status, instruction, model, secs, tokensIn, tokensOut, modelCalls, tools, toolErrors, errors, said }" },
      chosen: str("named | last good | re-run source"),
    }),
  },
  "GET /v1/projects/{project}/runs/{runId}/trace": {
    response: obj({
      tree: { ...GENERIC, description: "TraceSpan: { id, kind (run | step | model | tool | error), label, start, end (epoch ms), status (ok | error | running | waiting | skipped | pending), tokens?, costUsd?, model?, stop?, call?, captured?, text?, subagent?, step?, children }" },
      failure: { type: "array", items: str(), description: "span ids from the root to the first thing that went wrong; [] when nothing did" },
    }),
  },
  "GET /v1/projects/{project}/runs/{runId}/calls/{callId}": {
    response: obj({
      call: obj({
        id: str("the tool call's id (the event's `call`)"), tool: str(),
        input: str("what the tool was given, secrets masked, at most 65,536 characters"), output: str("what it gave back, the same"),
        inputChars: { ...int, description: "the whole input's length in characters, before the cap" }, outputChars: int,
        truncated: bool, inputCut: { ...bool, description: "this part was cut to the cap" }, outputCut: bool,
      }),
    }),
  },
  "GET /v1/insights": {
    query: [
      { name: "days", description: "the window, 1–30 (default 7)" },
      { name: "project", description: "only this project" },
    ],
    response: obj({
      days: int,
      insights: {
        type: "array",
        items: obj({
          id: str(), kind: str("cache | big-result | retry-loop | timeout"), workspace: str(), agent: str(), tool: str(),
          title: str(), why: str(), fix: str(), credits: { type: ["integer", "null"], description: "about how many credits it cost in the window" }, ran: { ...int, description: "how many times the agent ran with it" },
          evidence: { type: "array", items: obj({ workspace: str(), runId: str(), at: { ...int, description: "where the agent is in the run, counted from 1 as the trace numbers it (the agents list index plus one)" } }) },
        }),
      },
    }),
  },
  "GET /v1/issues": {
    query: [
      { name: "status", description: "active (default: open + acknowledged) | open | acknowledged | snoozed | resolved | all" },
      { name: "project", description: "only issues that hit this project" },
    ],
    response: obj({ issues: { type: "array", items: Issue } }),
  },
  "GET /v1/issues/{id}": { response: obj({ issue: Issue }) },
  "POST /v1/issues/{id}": {
    body: obj(
      {
        action: str("acknowledge | snooze | resolve | reopen"),
        for: str("a snooze: 30m, 4h, 1d, 1w"),
        times: { ...int, description: "a snooze: until it happens this many more times (1–1000); with for/until, whichever comes first" },
        until: str("a snooze: a future time, ISO — instead of for"),
        note: str("kept in the history, at most 500 characters"),
      },
      ["action"],
    ),
    response: obj({ issue: Issue }),
  },
  "GET /v1/keys": {
    response: obj({
      keys: {
        type: "array",
        items: obj({
          id: str(), prefix: str(), label: str(), tenant: str(), role: str(), workspaces: { type: ["array", "null"], items: str() },
          scope: obj({ workspace: str(), access: str() }),
          createdAt: str(), createdBy: str(), revokedAt: { type: ["string", "null"] },
          expiresAt: { type: ["string", "null"], description: "when it stops working; null never" },
          lastUsedAt: { type: ["string", "null"] }, lastIp: { type: ["string", "null"], description: "coarse: an IPv4 /24 or IPv6 /48" },
          expiryWarnedAt: { type: ["string", "null"] },
          replacedBy: { type: ["string", "null"], description: "the key that replaced it in a rotation" },
          origin: str("cli-login when `foldrun login` minted it; cli-minted when a key from one made it (a password or factor change ends both); absent otherwise"),
          purpose: str("a2a for an outside agent's key (it opens the granted flows' cards and inbound RPC endpoints); gateway for an older Claude Code key; absent for an API key"),
          gateway: {
            ...obj({
            capUsd: { type: ["number", "null"], description: "the most it may spend in all, USD; null none" },
            dailyUsd: { type: ["number", "null"], description: "the most it may spend per UTC day, USD; null none" },
            spentUsd: { type: "number", description: "what it has spent in all, USD (open calls at their estimate)" },
            todayUsd: { type: "number", description: "what it has spent today (UTC), USD" },
            credential: str("account: an API key’s model grant or an older Claude Code key — the plan first (an organization on its Claude subscription: the login pool, no dollar limit of the key's own), then bought credits up to walletUsd; login: an older key on this organization's plan (not billed per call; no spend shown); absent: an older key, the plan first too, then bought credits up to capUsd/dailyUsd alone"),
            walletUsd: { type: ["number", "null"], description: "an organization key: the most bought credits may pay for its calls, USD; 0 the plan only; null the organization's own terms" },
            walletSpentUsd: { type: "number", description: "an organization key: what bought credits have paid for its calls, USD" },
            models: obj({ opus: str(), sonnet: str(), haiku: str() }),
            principal: str("an API key with model access: the first key of its rotation chain — its spend is counted there, so a rotation keeps it"),
          }),
            description: "a gateway key's grant; on an API key (no purpose), its model access — the same key also calls foldrun's models within these limits",
          },
          a2a: obj({ workspace: str(), flows: arr(str()), principal: str("the first key of its rotation chain — the owner of its tasks"), maxTasks: int }),
        }),
      },
      gatewayUrl: { type: ["string", "null"], description: "where a coding agent points ANTHROPIC_BASE_URL with a model-enabled key; null where this install has no gateway" },
    }),
  },
  "POST /v1/keys": {
    body: obj({
      label: str(), role: str("viewer | editor | admin"),
      projects: { type: ["array", "null"], items: str(), description: "projects the key can open, or null to request every project within the minter's scope" },
      expires: { type: ["string", "integer", "null"], description: "30d, 90d, 365d, a number of days (1–3650), or never / null" },
      project: str("with purpose: a2a, the A2A key's one project; otherwise refused: deploy keys went with the platform's own git (17 Oct 2026)"), access: str("refused, as project"),
      purpose: { ...str("a2a for an outside agent. Omit for an API key. Former purpose gateway is refused on all API versions. Use modelAccess for Claude Code."), enum: ["a2a"] },
      requireCustomer: bool,
      flows: arr(str(), "purpose: a2a — the flows it may call (each must be published with a2a: { publish: true } or foldrun a2a publish <flow>)"),
      maxTasks: { ...int, description: "purpose: a2a — its tasks open at once, 1–100 (default 10)" },
      serviceAccount: str("a service account's id (sa_…), with project and flows: an A2A key the project's service account owns — it does not end with the person who made it. Only a person who manages the project (signed in, or their own `foldrun login`); at most 90 days, 90 when expires is unsaid"),
      modelAccess: {
        ...obj({
          dailyUsd: { type: "number", description: "the most its model calls may spend per UTC day, USD" },
          capUsd: { type: "number", description: "the most its model calls may spend in all, USD" },
          walletUsd: { type: ["number", "null"], description: "the most bought credits may pay for its model calls, USD; 0 (the plan only) to 100000; null or unsaid: the organization's own terms. On an organization on its plan, only 0 binds the subscriber's own calls; a positive amount binds calls for end customers" },
        }),
        description: "an API key (no purpose) that may also call foldrun's models with the same secret — the plan pays first, then the organization's own terms (dailyUsd, capUsd and walletUsd are optional limits of its own). Only an admin of every project, on the hosted platform",
      },
    }),
    response: obj({
      ok: bool, key: nullable(str("shown once; null on an Idempotency-Key replay: it is never kept for one")), id: str(), prefix: str(), role: str(), workspaces: { type: ["array", "null"], items: str() }, expiresAt: { type: ["string", "null"] },
      purpose: str("a2a, for an A2A key"), workspace: str("an A2A key's project"), flows: arr(str()), maxTasks: int,
      gatewayUrl: { type: ["string", "null"], description: "ANTHROPIC_BASE_URL for a key with model access" },
      modelAccess: { ...obj({ capUsd: { type: ["number", "null"] }, dailyUsd: { type: ["number", "null"] }, walletUsd: { type: ["number", "null"] } }), description: "an API key made with modelAccess: its limits" },
    }),
  },
  "GET /v1/projects/{project}/service-accounts": {
    response: obj({
      serviceAccounts: arr(SERVICE_ACCOUNT),
      legacyA2aKeys: { ...arr(SERVICE_KEY), description: "the project's A2A keys a person made before service accounts: they work, and end with that person" },
    }),
  },
  "POST /v1/projects/{project}/service-accounts": {
    body: obj({ name: str("1 to 40 lowercase letters, digits and dashes; once per project"), description: str("up to 200 characters") }, ["name"]),
    status: "201",
    response: obj({ ok: bool, serviceAccount: SERVICE_ACCOUNT }),
  },
  "PATCH /v1/projects/{project}/service-accounts/{id}": {
    body: obj({ name: str(), description: { type: ["string", "null"] }, disabled: { type: "boolean", description: "true only: revokes every key of the organization at once; a disabled organization is not enabled again" } }),
    response: obj({ ok: bool, keysRevoked: int, serviceAccount: SERVICE_ACCOUNT }),
  },
  "DELETE /v1/projects/{project}/service-accounts/{id}": {
    response: obj({ ok: bool, keysRevoked: int }),
  },
  "DELETE /v1/keys": { body: obj({ id: str("a key may always revoke itself") }, ["id"]), response: obj({ ok: bool }) },
  "POST /v1/organization": {
    body: obj({
      role: str("viewer | editor | admin, default editor; admin only by the owner"),
      projects: { type: ["array", "null"], items: str(), description: "names, or omit / null for all — never wider than your own scope" },
      email: { type: ["string", "null"], description: "the one address that may accept it; omit for a link anyone may use, once" },
      send: { ...bool, description: "false: do not mail it, only return the link" },
    }),
    response: obj({
      ok: bool,
      id: str("the invite's id — GET/DELETE /v1/organization/invites"),
      role: str(),
      workspaces: { type: ["array", "null"], items: str() },
      email: { type: ["string", "null"] },
      path: nullable(str("the invite's relative URL; shown once — it works once, for seven days; null on an Idempotency-Key replay: it is never kept for one")),
      expires: str(),
      sent: { type: ["boolean", "null"] },
      sendError: { type: ["string", "null"] },
    }),
  },
  "GET /v1/organization/invites": {
    query: [{ name: "all", description: "1: accepted, revoked and expired invites too; pending only by default" }],
    response: obj({
      invites: {
        type: "array",
        items: obj({
          id: str(),
          email: { type: ["string", "null"], description: "the address it is for; null for a link anyone may use, once" },
          role: str("viewer | editor | admin"),
          workspaces: { type: ["array", "null"], items: str(), description: "null for every project" },
          invitedBy: str("who made it"),
          createdAt: str(),
          expiresAt: str(),
          status: str("pending | accepted | declined | revoked | expired"),
        }),
      },
    }),
  },
  "DELETE /v1/organization/invites/{id}": {
    response: obj({ ok: bool, revoked: { ...bool, description: "false when it was already revoked or expired" }, invite: { ...obj({ workspaces: { type: ["array", "null"], items: str() } }), additionalProperties: true } }),
  },
  "POST /v1/organization/invites/{id}/resend": {
    noBody: "the invite is named in the path; its mail goes to the address it was made for",
    response: obj({ ok: bool, id: str(), sent: bool, sendError: { type: ["string", "null"] } }),
  },
  "POST /v1/organization/invites/{id}/link": {
    noBody: "the invite is named in the path; a POST so that nothing caches or prefetches the link",
    response: obj({ ok: bool, id: str(), path: str("the copy link, relative"), url: str("the copy link, whole"), expires: str() }),
  },
  "GET /v1/organization/usage/compute": {
    response: obj({
      compute: obj({
        vcpu: { type: ["number", "null"], description: "cores all running agents may hold together; null is no cap" },
        memGiB: { type: ["number", "null"], description: "GiB all running agents may hold together; null is no cap" },
        agentVcpu: { type: ["number", "null"], description: "the most one running agent may hold, in cores" },
        agentMemGiB: { type: ["number", "null"], description: "the most one running agent may hold, in GiB" },
        diskGiB: { type: ["number", "null"], description: "GiB of disk (ephemeral-storage limits) all running agents may be allowed together; null is no cap" },
        agentDiskGiB: { type: ["number", "null"], description: "the most disk one running agent may be allowed, in GiB" },
        source: { type: ["string", "null"], description: "plan | organization | install, or null with no pool" },
        agentDefault: { type: "array", items: { type: "string" }, description: "the per-agent figures (agentVcpu, agentMemGiB, agentDiskGiB) that are the default for an organization whose plan sets none — on the hosted platform the entry plan's; absent when none is" },
      }),
      inUse: obj({ vcpu: { type: "number" }, memGiB: { type: "number" }, diskGiB: { type: "number" }, agents: { type: "integer", description: "running agents holding it" } }),
      runsWaiting: obj({
        waiting: { type: ["integer", "null"], description: "the organization's runs waiting for their turn now — lined up, back for room, or out of a gate and waiting for a worker (not those asleep on a wait: timer); null for a caller scoped to some projects" },
        limit: { type: ["integer", "null"], description: "new runs are refused (409, code waiting_cap) while this many wait; null is no limit" },
        source: { type: ["string", "null"], description: "install (FOLDRUN_MAX_WAITING_RUNS) | plan (the organization's plan sets it) | derived (20 × slots, at least 50) | null" },
        slots: { type: "integer", description: "with derived: the runs at once the limit was worked from" },
      }, ["limit", "source"]),
      workspaces: {
        type: "array",
        description: "each project the caller sees: its own pool (its AGENTS.md compute:, null figures for none) and what its running agents hold",
        items: obj({
          workspace: { type: "string" },
          pool: obj({ vcpu: { type: ["number", "null"] }, memGiB: { type: ["number", "null"] }, diskGiB: { type: ["number", "null"] } }),
          inUse: obj({ vcpu: { type: "number" }, memGiB: { type: "number" }, diskGiB: { type: "number" }, agents: { type: "integer", description: "running agents holding it" } }),
        }),
      },
      runs: {
        type: "array",
        description: "live runs with a pool of their own (their flow's compute:) or anything held",
        items: obj({
          workspace: { type: "string" },
          runId: { type: "string" },
          flow: { type: "string" },
          pool: obj({ vcpu: { type: ["number", "null"] }, memGiB: { type: ["number", "null"] }, diskGiB: { type: ["number", "null"] } }),
          inUse: obj({ vcpu: { type: "number" }, memGiB: { type: "number" }, diskGiB: { type: "number" }, agents: { type: "integer", description: "running agents holding it" } }),
        }),
      },
      waiting: {
        type: "array",
        description: "agents waiting for room to start, oldest first — in a driver or with their run in the queue; a wait never fails one",
        items: obj({
          workspace: { type: "string" },
          runId: { type: "string" },
          flow: { type: "string" },
          at: { type: "integer", description: "its index in the run, from 0" },
          agent: { type: "string" },
          since: { type: "string", description: "when it first found no room — its place in line" },
          why: { type: "string" },
          cpus: { type: "number" },
          memGiB: { type: "number" },
          diskGiB: { type: "number" },
          level: { type: "string", description: "run | project | organization | node — the cap that held it when it last looked; absent when it waited its turn" },
          runPool: obj({ vcpu: { type: ["number", "null"] }, memGiB: { type: ["number", "null"] }, diskGiB: { type: ["number", "null"] } }),
        }),
      },
    }),
  },
  "GET /v1/organization/usage": {
    query: [
      { name: "from", description: "first UTC day of the period, YYYY-MM-DD; default the first of this month. Bounds tokens, compute and billed, not totals or projects" },
      { name: "to", description: "last UTC day of the period, YYYY-MM-DD; default today. At most a year after from" },
    ],
    response: obj({
      tenant: { type: "string" },
      generatedAt: { type: "string" },
      totals: GENERIC,
      workspaces: { type: "array", items: GENERIC },
      ledger: {
        ...obj({
          balanceUsd: { type: "number", description: "the organization's balance" },
          chargedUsd: { type: "number", description: "what the organization has been charged for runs, all time" },
        }),
        type: ["object", "null"],
        description: "null for a caller limited to some projects: the wallet and the organization-wide charge are not theirs to read",
      },
      waived: { type: ["array", "null"], items: { type: "string" }, description: "models | compute | network — legs the bill leaves out; null for a caller limited to some projects" },
      period: obj({ from: str("YYYY-MM-DD"), to: str("YYYY-MM-DD"), basis: str("consumption — priced at today's rates; `billed` is what the ledger charged") }),
      credits: {
        ...obj({
          unit: str("credit"),
          usdPerCredit: { type: "number" },
          pots: CreditPots,
          plan: nullable({ ...obj({ ...PlanTermsProps, status: { type: ["string", "null"], description: "active | past_due | cancelled" }, resetsAt: nstr("when the monthly grant next lands, or the plan's credits renew") }) }),
          wallet: OneWalletShape,
          boughtOldestExpiresAt: nstr("when the oldest bought credit still unspent expires"),
          allowance: {
            ...nullable(obj({
              windows: arr(obj({ name: str("month | week"), usedPct: { type: ["integer", "null"], description: "percent of the window's share used; null: counted, not limited — except a month while monthUnset is true" }, resetsAt: str(), capped: { type: "boolean", description: "with a plan credit: this window's share is a cap below the credit (a weekly cap, or a monthly cap under it); absent: not capped" } })),
              storageGb: { ...int, description: "the GB of stored files the plan includes" },
              extraUsage: { ...bool, description: "always true for compatibility, credits pay automatically past the allowance" },
              room: { ...bool, description: "room for an automation now" },
              freeAt: nstr("when there is room again, if there is none now"),
              monthUnset: { ...bool, description: "the plan has no monthly allowance set up for this organization (FOL-780): every call it would cover is refused until one is, whatever room says; never \"not limited\". Absent from an older build" },
            })),
            description: "subscription credit for Claude tokens on /v1/messages, with each window’s usage and reset time. Null without a live plan or when unavailable",
          },
        }),
        type: ["object", "null"],
        description: "spendable credits and the plan; null for a caller limited to some projects, and where nothing is billed",
      },
      tokens: obj({
        totals: obj({ calls: int, billedCredits: { type: "number" }, byokTokens: { ...int, description: "tokens used on the organization's own keys, billed nothing here" } }),
        byModel: arr(obj({
          supply: str("foldrun (the platform's keys, billed) | operator (the operator's key, billed) | own (the organization's own key, 0 billed)"),
          provider: str(), model: str(), speed: { type: "string", enum: ["fast"] }, calls: int,
          inputTokens: int, cacheReadTokens: int, cacheWriteTokens: int, outputTokens: int,
          billedCredits: { type: "number", description: "0 on the organization's own key" },
          providerCostUsd: { type: "number", description: "foldrun's models: the provider's price before the margin" },
          estimatedCalls: { ...int, description: "calls charged at an estimate because no usage came back" },
          billedNote: str("why the row is billed nothing, when it is"),
        })),
      }),
      compute: obj({
        meters: arr(obj({
          meter: str("vcpu | ram | disk | storage | network | network_in | network_out | search | browser | warm | code (network is deprecated: both ways in GB of 2^30 bytes at networkUsdPerGb; network_in and network_out are GB of 10^9 bytes received and sent, each at its own price; search, browser and warm are the organization's pods, charged for the vCPU and GiB they hold while they live; the bytes they move are measured, not charged; warm is the runtime build when a project is deployed; code is code_execution's sandboxes (POST /v1/code_execution), its quantity the seconds charged)"),
          quantity: { type: ["number", "null"] }, unit: str(),
          rateCreditsPerUnit: { type: ["number", "null"], description: "credits per unit; null where nothing is priced" },
          credits: { type: "number" },
          includedGb: { type: "number", description: "storage: the plan's allowance" },
          overGb: { type: "number", description: "storage: GB over it, which is what is charged" },
          basis: str("storage: where the figure was measured (filesystem | revisions)"),
          sessions: { ...int, description: "pods: sessions in the period" },
          networkGb: { type: "number", description: "pods: GB (2^30 bytes) the pods moved both ways, charged inside the pod line" },
          networkInGb: { type: "number", description: "pods: GB (10^9 bytes) the pods received; absent when no session in the period measured a direction" },
          networkOutGb: { type: "number", description: "pods: GB (10^9 bytes) the pods sent; absent likewise" },
          networkUnsplitGb: { type: "number", description: "pods: GB (10^9 bytes) of sessions recorded before received and sent were kept apart (3 Dec 2026); absent when none" },
          note: str("pods: who pays and why"),
        })),
        planFee: { ...nullable(obj({ usd: { type: "number" }, credits: { type: "number" }, label: str(), includedCredits: { type: "number" } })), description: "the monthly plan fee as its own line; null for a caller limited to some projects and on Free" },
        bySize: arr(obj({
          size: str("small | large | heavy | unrecorded"), agents: { ...int, description: "how many times an agent ran at this size" }, hours: { type: "number" },
          vcpu: { type: "number" }, memGiB: { type: "number" }, diskGiB: { type: "number" },
          creditsPerHour: { type: ["number", "null"] },
        })),
      }),
      billed: {
        ...obj({ totalCredits: { type: "number", description: "what the ledger charged over the period" }, waived: { type: "array", items: { type: "string" } } }),
        type: ["object", "null"],
        description: "null for a caller limited to some projects",
      },
    }),
  },
  "GET /v1/organization/usage/calls": {
    response: obj({
      calls: {
        type: "array",
        description: "this organization's calls among the ids asked for",
        items: obj({
          id: { ...str(), description: "the call id, the reply's foldrun-call-id header" },
          provider: str(),
          model: str(),
          payer: { type: "string", enum: ["subscription", "wallet"], description: "Present for settled, billable calls" },
          speed: { type: "string", enum: ["fast"] },
          status: { type: "string", enum: ["open", "closed", "estimated"] },
          tokens: obj({ input: int, output: int, cacheRead: int, cacheWrite: int }),
          listUsd: { type: "number", description: "the provider's list price for these tokens" },
          chargedUsd: { type: "number", description: "what the organization is charged: the list price times the margin it was held at" },
          createdAt: str(),
        }),
      },
    }),
  },
  "GET /v1/organization/usage/rates": {
    response: obj({
      rates: { ...nullable(MeterRatesSchema), description: "what the organization is charged now; null where nothing is billed" },
      plan: { ...nullable(obj({ ...PlanTermsProps, status: { type: ["string", "null"] }, resetsAt: nstr() })), description: "the organization's plan; null for a caller limited to some projects" },
      catalogue: { ...nullable(PricingCatalogueSchema), description: "the public catalogue" },
    }),
  },
  "GET /v1/pricing": {
    response: PricingCatalogueSchema,
  },
  "GET /v1/billing": {
    response: obj({
      enabled: { ...bool, description: "billing is on for this install" },
      balanceUsd: { type: "number", description: "the organization's credit, in USD (one credit is one cent)" },
      fullyWaived: { ...bool, description: "every leg is waived by the operator — the balance never stops a run" },
      overdraft: { ...obj({ limitUsd: { type: ["number", "null"], description: "how far below zero; null is no floor" } }), type: ["object", "null"], description: "the platform's allowance to run below zero, when there is one" },
      notices: { type: "array", items: { type: "string" }, description: "what the organization should be told, worded by the server" },
      ...WalletFieldsProps,
      creditsPerUsd: { type: ["number", "null"], description: "the console's credits per US dollar (billing.credits_per_usd; 1 credit = $0.01 is 100), so a client shows this answer's USD amounts as credits; null: show dollars" },
      welcomeCredits: { type: "array", items: obj({ leftUsd: { type: "number" }, expiresAt: { type: "string", format: "date-time" } }), description: "Unspent welcome credits already included in balanceUsd, earliest expiry first. Only for callers with all projects." },
      paysFrom: { ...obj({ plan: { type: "array", items: { type: "string" } }, topUps: { type: "array", items: { type: "string" } }, paygMeans: str(), creditsUsd: { type: "number", description: "spendable credits (top-ups and unspent grants), in USD; organization-wide callers only" }, minTopUpUsd: { type: "number", description: "the least one top-up may be" } }), description: "what each part of the wallet pays for. On one wallet the plan's credits pay for everything, then the top-ups; on the older terms the plan pays only for Claude messages" },
      entries: { type: "array", items: { ...obj({ workspace: str("the project, for a run charge") }), additionalProperties: true }, description: "the newest 100 ledger lines, newest first; a caller limited to some projects sees only theirs" },
    }),
  },
  "POST /v1/billing/checkout": { body: obj({ usd: { type: "number" } }, ["usd"]), response: obj({ url: str() }) },
  "POST /v1/billing/portal": { body: obj({ returnTo: str() }), response: obj({ url: str() }) },
  "GET /v1/organization/api": { response: AccountApi },
  "PATCH /v1/organization/api": {
    body: obj({ version: { type: ["string", "null"], description: "YYYY-MM-DD, or null for current" } }, ["version"]),
    response: { ...AccountApi, description: "the same as GET, as the whole organization sees it (only a caller who holds every project may PATCH)" },
  },
  "GET /v1/organization/flags": { response: obj({ flags: { type: "array", items: EffectiveFlag } }) },
  "GET /v1/organization/limits": { response: PlanLimitsView },
  "GET /v1/organization/beta": { response: BetaView },
  "PUT /v1/organization/beta": { body: obj({ beta: { type: "boolean", description: "true joins the beta, false leaves it" } }, ["beta"]), response: { ...BetaView, properties: { ...(BetaView.properties as Record<string, Schema>), changed: bool } } },
};

/** Every operation's shape: the ones above, then each group's file. A key in
 *  two places is a mistake — the later one would silently win. */
export const SHAPES: Record<string, Shape> = (() => {
  const out: Record<string, Shape> = { ...LEGACY_SHAPES, ...BATCH_SHAPES };
  for (const group of GROUP_SHAPES) {
    for (const [op, shape] of Object.entries(group)) {
      if (op in out) throw new Error(`openapi: ${op} has two shapes`);
      out[op] = shape;
    }
  }
  return out;
})();

/** The operations this build serves, as "METHOD /path" (HEAD left out). */
export function documentedOperations(): string[] {
  return [...Object.keys(BATCH_SHAPES), ...ROUTES.flatMap((r) => r.methods.filter((m) => m !== "HEAD").map((m) => `${m} ${r.path}`))];
}

const rl = (d: string): Schema => ({ description: d, schema: { type: "integer" } });
const LIVE_REASON = { enum: ["busy", "stale", "expired", "gap", "not_holder", "outcome_unknown", "disabled"] };
const RATE_HEADERS = {
  "X-RateLimit-Limit": { $ref: "#/components/headers/X-RateLimit-Limit" },
  "X-RateLimit-Remaining": { $ref: "#/components/headers/X-RateLimit-Remaining" },
  "X-RateLimit-Reset": { $ref: "#/components/headers/X-RateLimit-Reset" },
  "Foldrun-Version": { $ref: "#/components/headers/Foldrun-Version" },
};

/** The routes this build serves: an install without foldrun's billing has
 *  no /v1/billing, so its spec does not offer it. The operator console's
 *  routes are never in it (scripts/gen-openapi.mjs leaves them out). */
const ROUTES = billing() === freeBilling ? ALL_ROUTES.filter((r) => !/^\/v1\/billing(\/|$)/.test(r.path)) : ALL_ROUTES;

/** Routes a browser session alone may call: a key is refused, so the spec
 *  names the cookie, not the bearer key every other route inherits. */
const SESSION_ONLY = new Set(["POST /v1/auth/session"]);

const IDEMPOTENT_ROUTES = new Set(ROUTES.flatMap((r) => (r.idempotent ?? []).map((m) => `${m} ${r.path}`)));

/** Statuses a route answers by design that the general rules above do not
 *  cover — found by the API fuzz (quality/fuzz.sh, 27 Oct 2026). */
const EXTRA_STATUSES: Record<string, string[]> = {
  "POST /v1/signin/token": ["204", "409"],
  "POST /v1/projects/{project}/move": ["202", "409", "503"],
  "POST /v1/organization/project-moves/{id}/decision": ["202", "402", "409", "410", "503"],
  "* /v1/skills": ["404", "409"],
  "POST /v1/skills": ["413", "503"],
  "* /v1/skills/{id}": ["404", "409"],
  "* /v1/skills/{id}/versions": ["404", "409"],
  "POST /v1/skills/{id}/versions": ["413", "503"],
  "* /v1/skills/{id}/versions/{version}": ["404", "409"],
  "DELETE /v1/skills/{id}": ["503"],
  "DELETE /v1/skills/{id}/versions/{version}": ["413", "503"],
  // The Files API: 404 a project the header names that does not exist; 413 a file over the store's limit.
  // 402 storage past the plan unfunded, 409 the same key still at work, 503 the upload door full.
  "GET /v1/files": ["404"],
  "POST /v1/files": ["402", "404", "409", "413", "503"],
  // FOL-534: 409 sign-up is open (sign up instead); 404 a self-hosted install keeps no waiting list.
  "POST /v1/signup/waitlist": ["404", "409"],
  // Plan limits slice 1b: every id an add named was refused by the plan's figure.
  "POST /v1/customers/tracked": ["402"],
  // FOL-683: the account already has the most webhook subscriptions it may.
  "POST /v1/webhooks": ["409"],
  // FOL-767: not one of your sign-ins; the last one kept where no code can be mailed.
  "DELETE /v1/auth/identities": ["404", "409"],
  // FOL-767: the installation is gone or taken by another team, the pending value spent; a webhook too long.
  "POST /v1/repos/connections/confirm": ["404", "409"],
  "POST /v1/repos/webhooks/github": ["401", "409", "413"],
  "POST /v1/repos/webhooks/gitlab": ["401", "404", "409", "413"],
  "* /v1/projects/{project}/repo/deploys": ["409"],
  // FOL-767: the repository's default branch is not one git can follow; the provider refused.
  "PUT /v1/projects/{project}/repo": ["409"],
  // FOL-550: stopping when no turn of the shared agent is running.
  "POST /v1/projects/{project}/shared-agent/stop": ["404", "409"],
  // FOL-690: more turns waiting than the project or the person may have (queue_full); a stale or waiting-blocked publish.
  "POST /v1/projects/{project}/shared-agent": ["409"],
  // Past 64 KiB of upload (FOL-402, the road test).
  "POST /v1/network/bytes": ["413"],
  // An unknown or spent sign-in code.
  "GET /v1/cli/authorize": ["404"],
  // Nothing to fix, a proposal for that eval already open, or paused.
  "POST /v1/projects/{project}/evals/{evalName}/improve": ["409"],
  // The file changed since it was loaded (body.ifMatch is not its sha256).
  "PUT /v1/projects/{project}/source": ["409"],
  // A library document that does not exist.
  "GET /v1/organization/library/links": ["404"],
  // Gone (FOL-75): removing a step is PATCH { edit }.
  "DELETE /v1/projects/{project}/flows/draft": ["410"],
  // Not there (404); a file the library cannot hold, or one already there without overwrite (409).
  "POST /v1/projects/{project}/source/share": ["404", "409"],
  // A create-only write found a secret already in that scope.
  "PUT /v1/secrets": ["409"],
  // No secret by that name.
  "PATCH /v1/secrets": ["404", "409"],
  // Renaming onto a taken name, or a secret limited to this workspace that
  // cannot be read (409); the vault could not be updated (503).
  "PATCH /v1/projects/{project}": ["409", "503"],
  "DELETE /v1/projects/{project}": ["409", "503"],
  // A sign-in code older than ten minutes can no longer be approved.
  "POST /v1/cli/authorize": ["410"],
  // The install sends no mail (code mail_not_configured), or it is already your address.
  "POST /v1/auth/email": ["409"],
  // A new run while the account has its most runs waiting (code
  // waiting_cap, FOL-100); a flow start also for overlap: skip. 402: every
  // new run is admitted against the balance and the `budget:` files
  // (platform queue.ts admitNow → reservations.ts), and refused past them.
  // 423: the account or the project is paused or suspended (platform
  // admin.ts RunsPaused / AccountSuspended, thrown where a run is lined up).
  // The nightly fuzz pauses its own project with POST …/pause and never
  // resumes it (DELETE is not fuzzed), so every start after that is a 423
  // (rerun on 8 Dec 2026).
  // agents/run 410: the Idempotency-Key's run is no longer kept.
  "POST /v1/projects/{project}/flows/{flow}/run": ["202", "402", "409", "423"],
  "POST /v1/projects/{project}/agents/{agent}/run": ["202", "402", "409", "410", "413", "423", "503"],
  "POST /v1/projects/{project}/runs/{runId}/rerun": ["202", "402", "409", "423"],
  // The snapshot asked for is no longer kept (SnapshotRefused).
  "GET /v1/projects/{project}/shared-agent/revision": ["410"],
  // A plain GET (no upgrade) by a caller who may open the run socket: how to
  // open it (FOL-687). The nightly fuzz failed on it every night until
  // tests/status-coverage.test.ts read refuseWith's status too (16 Dec 2026).
  "GET /v1/projects/{project}/socket": ["426"],
  // The person's email already has a login not yet linked to that provider.
  "POST /v1/auth/providers/{provider}/device/token": ["409"],
  // A flow that is not a webhook or email flow has no token to rotate (409).
  "POST /v1/projects/{project}/hooks/{flow}/rotate": ["409"],
  // ?wait=true on one run: 202 while it is still going or parked (FOL-657).
  "GET /v1/projects/{project}/runs/{runId}": ["202"],
  // The same waiting-cap refusal to a delivery is a 503 with Retry-After,
  // which a sender retries; out of funds or budget stays a 402.
  // 403: a run.before hook (on: run.before, In/Out S3) refused the run.
  // 423: the account or project is paused or suspended (as a flow start).
  "POST /v1/inbound/{id}": ["402", "403", "405", "409", "413", "423", "503"],
  // A GET reaches a flow only through its webhook.before hooks (405 without); 413
  // past the body cap for a flow with webhook.before hooks; 503 when they are busy.
  "GET /v1/inbound/{id}": ["403", "405", "413", "423", "503"],
  // A new workspace past the plan's workspace count (server/workspace-cap.ts).
  "POST /v1/projects": ["402"],
  "POST /v1/projects/{project}/deploy": ["402"],
  // kind=skill (server/skill-import.ts): no such project (404), stale or a
  // clash (409), a blocking finding in the security review (422).
  "POST /v1/projects/{project}/import": ["402", "404", "409", "422"],
  "POST /v1/organization/skills/import": ["409", "411", "413", "422"],
  // Found by the hosted fuzz run (FOL-199, 16 Nov 2026), each by design:
  // no saved OAuth client, gallery tool or workspace by the name in the body.
  "POST /v1/oauth/start": ["404"],
  "POST /v1/oauth/device": ["404"],
  "POST /v1/oauth/device/{id}": ["409"],
  "GET /v1/organization/knowledge/history": ["404"],
  "GET /v1/organization/tools/history": ["404"],
  "GET /v1/organization/hooks/history": ["404"],
  "GET /v1/organization/memory/history": ["404"],
  "GET /v1/organization/skills/history": ["404"],
  "POST /v1/organization/gallery": ["404"],
  // No file at ?path= on that shelf; a rename of one that is not there, onto a
  // name taken, or while its files change.
  "GET /v1/organization/knowledge": ["404"],
  "PATCH /v1/organization/knowledge": ["404", "409"],
  "GET /v1/organization/tools": ["404"],
  "PATCH /v1/organization/tools": ["404", "409"],
  "GET /v1/organization/hooks": ["404"],
  "PATCH /v1/organization/hooks": ["404", "409"],
  "GET /v1/organization/memory": ["404"],
  "PATCH /v1/organization/memory": ["404", "409"],
  "GET /v1/organization/skills": ["404"],
  "PATCH /v1/organization/skills": ["404", "409"],
  // A skill, tool or hook by that name is already in the library.
  "POST /v1/organization/knowledge": ["409"],
  "POST /v1/organization/tools": ["409"],
  "POST /v1/organization/hooks": ["409"],
  "POST /v1/organization/memory": ["409"],
  "POST /v1/organization/skills": ["409"],
  // ifMatch: null and the file is already there: creating is not overwriting.
  "PUT /v1/organization/knowledge": ["409"],
  "PUT /v1/organization/tools": ["409"],
  "PUT /v1/organization/hooks": ["409"],
  "PUT /v1/organization/memory": ["409"],
  "PUT /v1/organization/skills": ["409"],
  // No saved OAuth client for the secret's provider (needsClient: true).
  "POST /v1/oauth/reconnect": ["404"],
  "GET /v1/me/onboarding": ["404"],
  // The flow starts by neither a webhook nor an email (requireWebhookFlow).
  "GET /v1/projects/{project}/hooks/{flow}": ["409"],
  // No frame from the agent's browser yet: nothing to show.
  "GET /v1/projects/{project}/runs/{runId}/live": ["204"],
  "GET /v1/projects/{project}/runs/{runId}/live/control": ["409", "503"],
  "POST /v1/projects/{project}/runs/{runId}/live/control": ["409", "413", "503"],
  "POST /v1/projects/{project}/runs/{runId}/live/input": ["409", "413", "429", "503"],
  // The run is over and its browser left nothing to show (FOL-659).
  "GET /v1/projects/{project}/runs/{runId}/live/stream": ["204"],
  // The run has already ended.
  "POST /v1/projects/{project}/runs/{runId}/stop": ["409"],
  // FOL-167: a call a hook holds for a person, decided already, timed out, or its step no longer running.
  "POST /v1/projects/{project}/runs/{runId}/approve": ["409"],
  // A mail that cannot be unsubscribed from (409); a spent token (410).
  "POST /v1/unsubscribe": ["409", "410"],
  // { async: true } answers 202 at once (21 Oct 2026); that eval already
  // running is a 409 naming the run to poll (FOL-199, hosted fuzz).
  "POST /v1/projects/{project}/evals/{evalName}/run": ["202", "409"],
  // A flow of that name already exists (FOL-199, hosted fuzz).
  "POST /v1/projects/{project}/flows": ["409"],
  // A report whose context is past 16 KiB, or a body past 64 KiB (4 Dec 2026).
  "POST /v1/feedback": ["413"],
  // A message past its files' limit; no support door on an install that is not hosted.
  "* /v1/support-cases": ["404", "413"],
  "POST /v1/support-cases/{id}/messages": ["413"],
  "POST /v1/support-cases/{id}/close": ["413"],
  // A mail that cannot be turned off, with the reason (FOL-199, hosted fuzz).
  "PATCH /v1/me/notifications": ["409"],
  // Every status a route file returns on purpose, from the sweep
  // tests/status-coverage.test.ts runs (FOL-199, 16 Nov 2026): each hosted
  // fuzz run found one more of these until they were listed together. A
  // "* path" entry applies to each method of that path. 5xx are not listed:
  // the fuzz reports a server error whatever the document says.
  // An amount added by hand: only the platform team may, everyone else is told where credit comes from.
  "POST /v1/billing": ["404"],
  "* /v1/billing/partner/plans": ["404"],
  "* /v1/billing/partner/topups/quote": ["404"],
  "* /v1/billing/partner/topups": ["404"],
  "* /v1/billing/stripe": ["404"],
  "* /v1/extract": ["402", "411", "413"],
  "GET /v1/extract/{id}": ["402"],
  "* /v1/oauth/clients": ["404"],
  "* /v1/oauth/discover": ["422"],
  "* /v1/pricing": ["204", "304", "404"],
  "* /v1/signup": ["204"],
  "* /v1/signup/spots": ["204"],
  "* /v1/signup/waitlist/estimate": ["204"],
  "* /v1/projects/{project}/agents/{agent}": ["409"],
  "* /v1/projects/{project}/agents": ["409"],
  "* /v1/projects/{project}/assets": ["409"],
  "* /v1/projects/{project}/deploy": ["409", "413"],
  "* /v1/projects/{project}/evals/{evalName}/compare": ["409"],
  "* /v1/projects/{project}/evals": ["409"],
  "* /v1/projects/{project}/flows/{flow}": ["409"],
  "* /v1/projects/{project}/import": ["411", "413"],
  "POST /v1/organization/repo/land": ["409"],
  // Built-in git is off on this install (404); the repository cannot be read just now (503).
  "GET /v1/organization/repo": ["404", "503"],
  // No telemetry: block to test.
  "POST /v1/organization/telemetry/test": ["409"],
  // That address is a member already.
  "POST /v1/organization": ["409"],
  // A project the request names that does not exist.
  "GET /v1/organization/jobs": ["404"],
  "POST /v1/organization/backups/requests": ["404"],
  "GET /v1/assistant/conversations": ["404"],
  // A self-hosted install has no close request (404); asked already, or the platform's own (409).
  "POST /v1/organization/close": ["404", "409"],
  // The organization or the project is paused; an unsaved hook that may not run here.
  "POST /v1/projects/{project}/evals/{evalName}/grade": ["409"],
  "POST /v1/projects/{project}/hooks/{flow}/test": ["409"],
  // The second factor is on already, or not on.
  "POST /v1/auth/mfa/setup": ["409"],
  "POST /v1/auth/mfa/enable": ["409"],
  "POST /v1/auth/mfa/disable": ["409"],
  // A rename onto a name taken, or of a file that changed meanwhile.
  "PATCH /v1/projects/{project}/storage": ["409"],
  "* /v1/projects/{project}/restore": ["409"],
  "* /v1/projects/{project}/runs/{runId}/answer": ["409", "413"],
  "* /v1/projects/{project}/runs/{runId}/archive": ["206", "416"],
  "* /v1/projects/{project}/runs/{runId}/message": ["409", "413"],
  // A run with no task on record cannot become an eval case (core's
  // promote refuses it; the route file shows no 409 itself: nightly fuzz).
  "* /v1/projects/{project}/runs/{runId}/promote": ["409"],
  "* /v1/projects/{project}/sessions/{context}/messages": ["201", "404", "409", "503"],
  "* /v1/projects/{project}/sessions/{context}/messages/take": ["503"],
  "* /v1/projects/{project}/sessions/{context}/owner": ["403", "503"],
  "* /v1/projects/{project}/sessions/{context}/trust": ["403", "409", "503"],
  "* /v1/projects/{project}/shares": ["409"],
  "POST /v1/projects/{project}/snapshots": ["411", "413"],
  "DELETE /v1/projects/{project}/snapshots": ["404", "409", "503"],
  "* /v1/projects/{project}/source": ["422"],
  "* /v1/projects/{project}/storage/download": ["206", "416"],
  // FOL-808: a file a run saved holding a secret: its text is not extracted.
  "POST /v1/projects/{project}/storage/generate": ["402","409","413","422","503"],
  "POST /v1/projects/{project}/storage/extract": ["402", "409"],
  "* /v1/projects": ["409"],
  "* /v1/organization/agents-md": ["409", "413"],
  "* /v1/organization/model": ["409"],
  "* /v1/auth/login/code": ["404"],
  "* /v1/auth/login/code/verify": ["404"],
  "* /v1/auth/login": ["401"],
  "* /v1/auth/mfa/verify": ["401"],
  "* /v1/auth/sessions": ["409"],
  "* /v1/auth/passkeys": ["201", "403", "409"],
  // A service account's key (In/Out S2): its account gone or of another project (404), disabled meanwhile (409).
  "* /v1/keys": ["404", "409"],
  "* /v1/auth/passkeys/register/options": ["403", "409"],
  "* /v1/auth/passkeys/{id}": ["403", "404"],
  "* /v1/auth/passkeys/signin/verify": ["401"],
  "* /v1/auth/signup": ["403"],
  "* /v1/auth/signup/code": ["403", "404"],
  "* /v1/auth/signup/code/verify": ["401", "404", "409"],
  "* /v1/auth/phone": ["403", "404", "409", "502"],
  "* /v1/auth/phone/verify": ["401", "403", "404", "409"],
  "* /v1/avatars/{kind}/{id}": ["413"],
  "* /v1/billing/partner/plans/offer": ["404"],
  // A JSON-RPC notification has no reply: 202, no body (MCP Streamable HTTP).
  "POST /v1/mcp": ["202"],
};

/** A success status whose body is not the default one for that code. */
/** A 202 from ?wait=true (server/wait.ts): the run is still going at the
 *  timeout (timedOut) or waits on a person (awaitingApproval), with the
 *  verdict so far (FOL-657). */
const waited202 = (receipt: Record<string, Schema> = {}): Schema => ({
  description: "With wait: not finished yet — still going at the timeout (timedOut) or waiting on a person (awaitingApproval); ask again",
  content: { "application/json": { schema: obj({ ok: bool, runId: str(), ...waitVerdict, agents: arr(WaitedStep), ...receipt }) } },
});
const WAITED_START_202 = waited202({ launchCapsHeld: LaunchCapsHeld, allowedHosts: arr(str()) });

const EXTRA_SUCCESS_FOR: Record<string, Record<string, Schema>> = {
  "POST /v1/organization/repo/land": { "409": {
    description: "Conflicting files, a refused deletion, or retryable contention",
    content: { "application/json": { schema: { oneOf: [
      { $ref: "#/components/schemas/Error" },
      obj({ sha: str(), main: str(), conflicts: arr(obj({
        path: str(), base: nullable(str()), ours: nullable(str()), theirs: nullable(str()),
      }, ["path", "base", "ours", "theirs"])) }, ["sha", "main", "conflicts"]),
    ] } } },
  } },
  "POST /v1/projects/{project}/move": { "202": {
    description: "Offer requested. The receipt does not disclose the destination lookup.",
    headers: { Location: { schema: str() } },
    content: { "application/json": { schema: obj({ id: str(), status: { const: "requested" }, expiresAt: MOVE_FIELDS.expiresAt }, ["id", "status", "expiresAt"]) } },
  } },
  "POST /v1/organization/project-moves/{id}/decision": { "202": {
    description: "Accepted and awaiting the move.",
    content: { "application/json": { schema: MOVE_DECISION_RECEIPT } },
  } },
  "POST /v1/projects/{project}/flows/{flow}/run": { "202": WAITED_START_202 },
  "POST /v1/projects/{project}/agents/{agent}/run": { "202": WAITED_START_202 },
  "POST /v1/projects/{project}/runs/{runId}/rerun": { "202": WAITED_START_202 },
  "GET /v1/projects/{project}/runs/{runId}": { "202": waited202() },
  "POST /v1/projects/{project}/evals/{evalName}/run": { "202": {
    description: "Eval accepted. Poll GET …/run?run=<runId> for the result.",
    content: { "application/json": { schema: obj({ started: bool, eval: str(), runId: str(), startedAt: str(), launchCapsHeld: LaunchCapsHeld }, ["started", "runId"]) } },
  } },
  "POST /v1/mcp": { "202": { description: "Accepted — a notification, nothing to send" } },
};

/** The success statuses in EXTRA_STATUSES, which are not refusals. */
const EXTRA_SUCCESS: Record<string, Schema> = {
  "204": { description: "Nothing to send" },
  "206": {
    description: "Part of the file (a Range request): those bytes, with Content-Range",
    // The file's own type (a PNG, a PDF, a video), so any (Codex review).
    content: { "*/*": { schema: { type: "string", format: "binary" } } },
  },
  "304": { description: "Not modified since the ETag sent" },
  // Not a success, but like these sent with no body: an empty answer with a
  // Content-Range of the file's size (Codex review).
  "416": { description: "The Range asked for is outside the file — no body; Content-Range gives the size" },
  "202": {
    description: "Started — poll GET …/run?run=<runId> for the result",
    content: { "application/json": { schema: obj({ started: bool, eval: str(), runId: str(), startedAt: str() }, ["started", "runId"]) } },
  },
};

/** Open routes whose credential is a signature or a signed token in the
 *  request (a storefront's HMAC, Stripe's signature, an unsubscribe token):
 *  a missing or forged one is a 401 (FOL-199). */
const SIGNED_OPEN = [/^\/v1\/billing\/partner\//, /^\/v1\/billing\/stripe$/, /^\/v1\/unsubscribe$/];

/** Operations whose credential is not the general rule's (a bearer API key
 *  or a session, refused 401/403): the credential it takes, and the
 *  refusals it gives instead (FOL-75, 5 Nov 2026 — the document said
 *  bearer and 401/403 for /v1/metrics, which takes neither). */
const OP_AUTH: Record<string, { security: Schema[]; refusals: string[] }> = {
  // The scraper's token (FOLDRUN_METRICS_TOKEN), never an account's key or a
  // session; no token, a wrong one, or none configured is a 404 — the route
  // does not say it is there — and too many wrong ones a 429.
  "POST /v1/organization/repo/land": { security: [{ bearer: [] }], refusals: ["401", "403", "404", "413", "503"] },
  "GET /v1/git/{organization}/info/refs": { security: [{ gitBasic: [] }], refusals: ["401", "403", "503"] },
  "POST /v1/git/{organization}/git-upload-pack": { security: [{ gitBasic: [] }], refusals: ["401", "403", "413", "503"] },
  "POST /v1/git/{organization}/git-receive-pack": { security: [{ gitBasic: [] }], refusals: ["401", "403", "409", "413", "503"] },
  "GET /v1/metrics": { security: [{ metricsToken: [] }], refusals: ["404"] },
  "GET /v1/projects/{project}/runs/{runId}/live/control": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "412"] },
  "POST /v1/projects/{project}/runs/{runId}/live/control": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "412"] },
  "POST /v1/projects/{project}/runs/{runId}/live/input": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "412"] },
  "GET /v1/projects/{project}/move/targets": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "412"] },
  "POST /v1/projects/{project}/move": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "404", "412"] },
  "GET /v1/organization/project-moves": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "412"] },
  "GET /v1/organization/project-moves/{id}": { security: [{ session: [] }, { cliLogin: [] }], refusals: ["401", "403", "404", "412"] },
  "POST /v1/organization/project-moves/{id}/decision": { security: [{ session: [] }], refusals: ["401", "403", "404", "412"] },
};

export function openapiDocument(origin?: string, gateway?: string | null): Schema {
  const paths = gateway ? batchPaths(gateway) : {};
  for (const r of ROUTES) {
    const item: Record<string, Schema> = {};
    const params = [...r.path.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    for (const method of r.methods) {
      if (method === "HEAD") continue;
      const shape = SHAPES[`${method} ${r.path}`];
      const open = isOpen(r.path, method);
      const auth = OP_AUTH[`${method} ${r.path}`];
      // A route in DEPRECATIONS (api-version.ts) still answers, with
      // Deprecation headers; the document says so too.
      const deprecated = deprecationFor(method, r.path.replace(/\{[a-zA-Z]+\}/g, "x")) !== null;
      const parameters: Schema[] = [
        ...params,
        ...(shape?.query ?? []).map((q) => ({ name: q.name, in: "query", required: q.required === true, description: q.description, schema: q.schema ?? { type: "string" }, ...(q.schema?.type === "array" ? { style: "form", explode: true } : {}) })),
        ...(shape?.headers ?? []).map((h) => ({ name: h.name, in: "header", required: h.required === true, description: h.description, schema: { type: "string" } })),
        { $ref: "#/components/parameters/FoldrunVersion" },
      ];
      if (IDEMPOTENT_ROUTES.has(`${method} ${r.path}`)) parameters.push({ $ref: "#/components/parameters/IdempotencyKey" });
      // The refusal shape: the API's { error }, or the operation's own.
      const E = { $ref: `#/components/responses/${shape?.errorShape ?? "Error"}` };
      const op: Schema = {
        operationId: `${method.toLowerCase()}${(r.operationPath ?? r.path).replace(/[{}]/g, "").replace(/[^a-zA-Z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ""))}`,
        summary: r.summary ? r.summary.split(/[.;—]/)[0].trim().slice(0, 120) : `${method} ${r.path}`,
        ...(r.summary ? { description: r.summary } : {}),
        tags: [tagOf(r.path)],
        parameters,
        ...(open ? { security: [] } : SESSION_ONLY.has(`${method} ${r.path}`) ? { security: [{ session: [] }] } : auth ? { security: auth.security } : {}),
        ...(deprecated ? { deprecated: true } : {}),
        ...(shape?.body && method !== "GET" ? { requestBody: { required: !shape.bodyOptional, content: { "application/json": { schema: shape.body } } } } : {}),
        ...(!shape?.body && shape?.bodyMedia && method !== "GET"
          ? { requestBody: { required: true, ...(shape.bodyMedia.description ? { description: shape.bodyMedia.description } : {}), content: { [shape.bodyMedia.type]: { schema: shape.bodyMedia.schema ?? { type: "string", format: "binary" } } } } }
          : {}),
        responses: {
          ...successOf(shape),
          "400": E,
          ...(open || auth ? {} : { "401": E, "403": E }),
          ...Object.fromEntries((auth?.refusals ?? []).map((c) => [c, E])),
          // A route that names something in its path can find nothing there
          // (27 Oct 2026: the API fuzz found 26 undocumented 404s).
          ...(params.length ? { "404": E } : {}),
          // An open route that carries a token in its path refuses a bad one.
          ...(open && params.length ? { "401": E } : {}),
          ...Object.fromEntries([...(EXTRA_STATUSES[`${method} ${r.path}`] ?? []), ...(EXTRA_STATUSES[`* ${r.path}`] ?? [])].map((c) => [c, EXTRA_SUCCESS_FOR[`${method} ${r.path}`]?.[c] ?? EXTRA_SUCCESS[c] ?? E])),
          ...(open && SIGNED_OPEN.some((x) => x.test(r.path)) ? { "401": E } : {}),
          // The sign-in writes take JSON only; the proxy answers any other
          // type 415 (server/csrf.ts jsonOnly — the same test, so the two agree).
          ...(jsonOnly({ method, headers: new Headers(), url: `http://local${r.path}` }) ? { "415": E } : {}),
          "429": { $ref: method === "POST" && r.path === "/v1/projects/{project}/runs/{runId}/live/input"
            ? "#/components/responses/LiveRateLimited" : "#/components/responses/RateLimited" },
          ...(IDEMPOTENT_ROUTES.has(`${method} ${r.path}`) ? { "422": E } : {}),
        },
      };
      if (method === "GET" && r.path === "/v1/projects/{project}/runs/{runId}/live") {
        const ok = (op.responses as Record<string, Schema>)["200"]!;
        ok.content = { ...ok.content as Schema, "image/jpeg": { schema: { type: "string", format: "binary" } } };
        ok.headers = {
          ...RATE_HEADERS,
          ...Object.fromEntries(["url", "at", "ended", "engine", "version", "fallback-reason"].map(name => [`x-live-${name}`, { schema: str() }])),
          ...Object.fromEntries(["Session", "Generation", "Attempt", "Step", "Heartbeat-At"].map(name => [`X-Foldrun-Live-${name}`, { schema: str() }])),
        };
      }
      const responseNames = projectResponseRoute(method, r.path.replace(/\{[^}]+\}/g, "example"));
      if (responseNames) {
        const responses = op.responses as Record<string, Schema>;
        for (const [status, response] of Object.entries(responses)) {
          const content = response.content as Record<string, { schema: Schema }> | undefined;
          if (content?.["application/json"]?.schema) {
            responses[status] = { ...response, content: { ...content, "application/json": { ...content["application/json"], schema: projectResponseSchema(content["application/json"].schema, responseNames.renames) } } };
          }
        }
      }
      item[method.toLowerCase()] = op;
    }
    paths[r.path] = item;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "foldrun API",
      version: CURRENT_API_VERSION,
      description:
        "Every route is /v1/<route>, on the API host. Authenticate with `Authorization: Bearer <key>` (the API keys page). " +
        "Pin a version with `Foldrun-Version: YYYY-MM-DD`. Writes accept `Idempotency-Key` where listed. Batch submission ignores it. " +
        "See docs/api-usage.md for rate limits, errors and pagination.",
    },
    ...(origin ? { servers: [{ url: origin }] } : {}),
    security: [{ bearer: [] }],
    paths,
    webhooks: NOTIFY_WEBHOOKS,
    components: {
      securitySchemes: {
        gitBasic: { type: "http", scheme: "basic", description: "Any username and an Organization API key as the password" },
        gatewayKey: { type: "apiKey", in: "header", name: "x-api-key", description: "An API key with model access" },
        bearer: { type: "http", scheme: "bearer", description: "An API key from the API keys page (fr_api_…; fr_gw_… for the gateway, fr_a2a_… for A2A)" },
        session: { type: "apiKey", in: "cookie", name: "foldrun_session", description: "A signed-in browser's session cookie. The few routes that are a browser session's alone (moving the session to another organization) take it and refuse a key" },
        cliLogin: { type: "http", scheme: "bearer", description: "A person's credential from foldrun login" },
        metricsToken: { type: "http", scheme: "bearer", description: "The install's Prometheus scrape token (FOLDRUN_METRICS_TOKEN) — not an API key; only GET /v1/metrics takes it" },
      },
      parameters: {
        FoldrunVersion: {
          name: "Foldrun-Version", in: "header", required: false,
          description: `The API version to answer under (YYYY-MM-DD). Omitted: the organization's pin for an API key, else ${CURRENT_API_VERSION}; a signed-in dashboard always gets ${CURRENT_API_VERSION}. Unknown → 400 with \`code\` and \`known\`. From 2026-11-22 a refusal is Anthropic's error body; the key may be sent as \`x-api-key\` too.`,
          schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        },
        IdempotencyKey: {
          name: "Idempotency-Key", in: "header", required: false,
          description: "Up to 255 characters. The same key and body within 24h replays the first answer (Idempotent-Replayed: true); a different body is a 422.",
          schema: { type: "string", maxLength: 255 },
        },
      },
      headers: {
        "X-RateLimit-Limit": rl("Requests allowed in this window, for the bucket closest to its limit"),
        "X-RateLimit-Remaining": rl("Requests left in this window"),
        "X-RateLimit-Reset": rl("When the window resets, Unix seconds"),
        "Foldrun-Version": { description: "The API version this response was answered under", schema: { type: "string" } },
      },
      schemas: {
        // API 2026-11-22 (one API, as Anthropic's): a program gets the body
        // /v1 answers with; an older pin and a browser, { error }.
        Error: { oneOf: [{ $ref: "#/components/schemas/AnthropicError" }, { $ref: "#/components/schemas/LegacyError" }] },
        AnthropicError: obj(
          {
            type: str('"error"'),
            error: obj(
              {
                type: str("Anthropic's error type, by status: invalid_request_error, authentication_error, billing_error, credits_empty, subscription_credit_used, permission_error, not_found_error, request_too_large, rate_limit_error, api_error, overloaded_error"),
                message: str("What to do first, then why — enough on its own: a client may show only this"),
                code: str("Where a caller can act on it — as `code` below"),
                needs: obj({ balance: str("credits or subscription_credit"), name: str("Requested model, tool or run") }, ["balance"]),
                balances: { ...obj({ credits: int, subscription_credit: { type: ["integer", "null"], description: "On older terms only" } }, ["credits"]), description: "On one wallet, only for callers with all projects" },
                plan_adds: { ...obj({ credits: int, subscription_credit: int }, ["credits", "subscription_credit"]), type: ["object", "null"], description: "On older terms only; on one wallet `wallet` says it" },
                wallet: { ...OneWalletShape, description: "credits_empty on one wallet, for callers with all projects: what is left, which limit is reached and when it resets, as GET /v1/billing/wallet" },
                walletState: { ...WalletFieldsProps.walletState!, description: "credits_empty on one wallet, for a caller limited to some projects: who pays now and when a full limit comes back, without amounts" },
                top_up_url: str("The organization's billing page"),
                retry_after: int,
                foldrun: obj(
                  {
                    code: str("The catalogued reason: key_revoked, allowance_used, rate_limited, too_large, model_unavailable, unavailable…"),
                    fix: str("What to do, one line (the start of message)"),
                    command: str("An existing foldrun command that diagnoses or fixes it, e.g. `foldrun login`, `foldrun doctor`"),
                    command_kind: str("diagnose or repair"),
                    docs: str("Where it is explained"),
                  },
                  ["code", "fix"],
                ),
              },
              ["type", "message"],
            ),
          },
          ["type", "error"],
        ),
        LegacyError: obj(
          {
            error: str(),
            code: str("Where a caller can act on it: `unknown_api_version` (this server does not answer that Foldrun-Version), `bad_api_version` (not a YYYY-MM-DD date), `waiting_cap` (409: the organization already has its most runs waiting for their turn — nothing was started), `busy_account` (429: the organization already has its limit of deploys, run starts or uploads in progress) or `busy_install` (503: the whole install is at its cap) — the last two start nothing, say when to come back in Retry-After and `retry_after`, and may be sent again as they were"),
            known: { type: "array", items: { type: "string" }, description: "With an API-version refusal: the versions this server answers" },
            limit: { type: "integer", description: "With `waiting_cap`: the most runs this organization may have waiting at once" },
            waiting: { type: "integer", description: "With `waiting_cap`: how many are waiting now" },
            retry_after: { type: "integer", description: "With `busy_account` or `busy_install`: seconds to wait before sending the request again (also the Retry-After header)" },
          },
          ["error"],
        ),
        RateLimited: { oneOf: [{ $ref: "#/components/schemas/AnthropicError" }, obj({ error: str(), retry_after: int }, ["error", "retry_after"])] },
      },
      responses: {
        Error: { description: "A refusal, with a sentence saying why", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        // The MCP endpoint refuses as JSON-RPC 2.0 does (§5.1); a refusal the
        // API's gate makes before the endpoint runs (a Foldrun-Version it
        // does not answer, say) keeps the API's own { error } (Codex, FOL-199).
        LiveError: {
          description: "Live control refusal. State failures add error.reason. Read status before continuing.",
          content: { "application/json": { schema: { allOf: [{ $ref: "#/components/schemas/Error" },
            { properties: { reason: LIVE_REASON, error: { properties: { reason: LIVE_REASON } } } },
          ] } } },
        },
        RpcError: {
          description: "A refusal: as JSON-RPC 2.0 sends one (§5.1) — no result, an error object with its code and a sentence — or, from the API's gate before the endpoint runs, the API's own { error }",
          content: { "application/json": { schema: { oneOf: [
            obj({ jsonrpc: str('"2.0"'), id: { type: ["string", "integer", "null"] }, error: obj({ code: int, message: str() }, ["code", "message"]) }, ["jsonrpc", "error"]),
            { $ref: "#/components/schemas/Error" },
          ] } } },
        },
        LiveRateLimited: {
          description: "Wait Retry-After seconds. Input throttling returns reason busy and one second. Proxy limits can vary.",
          headers: { "Retry-After": { schema: int }, ...RATE_HEADERS },
          content: { "application/json": { schema: { allOf: [{ $ref: "#/components/schemas/RateLimited" },
            { properties: { reason: { const: "busy" }, error: { properties: { reason: { const: "busy" } } } } },
          ] } } },
        },
        RateLimited: {
          description: "Over the rate limit — wait Retry-After seconds",
          headers: { "Retry-After": { schema: { type: "integer" } }, ...RATE_HEADERS },
          content: { "application/json": { schema: { $ref: "#/components/schemas/RateLimited" } } },
        },
      },
    },
  };
}

/** One server-sent event, as a client parses it off the stream. */
const SSE_EVENT: Schema = {
  type: "object",
  description: "one server-sent event; `data` is the event's text (JSON for this API's events)",
  properties: { event: { type: "string" }, data: { type: "string" }, id: { type: "string" }, retry: { type: "integer" } },
};

/** The success response: JSON by default; a media type, an empty 204 or a
 *  302 redirect where the shape says so. */
function successOf(shape: Shape | undefined): Record<string, Schema> {
  const status = shape?.status ?? "200";
  if (status === "204") return { "204": { description: "Done — no body", headers: RATE_HEADERS } };
  if (status.startsWith("3")) return { [status]: { description: shape?.media?.description ?? "A redirect", headers: { Location: { schema: { type: "string" } } } } };
  if (shape?.emptyOk) return { [status]: { description: shape.emptyOk, headers: RATE_HEADERS } };
  if (shape?.media) {
    // A stream of server-sent events is checked event by event (each
    // { event, data, id, retry }), not as one binary body (fuzz ST108).
    const schema = shape.media.schema ?? (shape.media.type === "text/event-stream" ? SSE_EVENT : { type: "string", format: "binary" });
    return { [status]: { description: shape.media.description ?? "OK", headers: RATE_HEADERS, content: { [shape.media.type]: { schema } } } };
  }
  return { [status]: { description: "OK", headers: RATE_HEADERS, content: { "application/json": { schema: shape?.response ?? GENERIC } } } };
}

function tagOf(p: string): string {
  const m = p.match(/^\/v1\/projects\/\{project\}\/([a-z-]+)/);
  if (m) return m[1];
  if (p.startsWith("/s/")) return "shares";
  return p.split("/")[2] ?? "api";
}
