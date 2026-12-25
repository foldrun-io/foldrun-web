// OpenAPI request/response schemas: team defaults and settings, /v1/approvals, /v1/approve/*, /v1/assistant/*, /v1/audit, /v1/organization/usage/budget.
// Written from what each handler validates and answers (30 Oct 2026).

import { type Schema, type Shape, obj, str, bool, int, arr, nullable, OK } from "./kit.ts";

const num: Schema = { type: "number" };
const nstr = (description?: string): Schema => nullable(str(description));

// ---------------------------------------------------------------- defaults

/** components/defaults-model.ts defaultsOf: the account's AGENTS.md keys a form edits. */
const Budget = obj({ usd: num, period: str("day | week | month") }, ["usd", "period"]);
/** platform limits.ts BudgetStanding: a cap, what is spent in ITS window, the window's name. */
const BudgetStanding = obj({
  budget: { ...Budget, type: ["object", "null"], description: "the cap; null is no limit" },
  label: nstr("\"$60/day\", or null with no cap"),
  spentUsd: { ...num, description: "spent in the cap's window — the month's with no cap" },
  window: str("today | this week | this month"),
});
const Compute = obj({ vcpu: nullable(num), memGiB: nullable(num), diskGiB: nullable(num) });
const Notify = obj({ url: str("an https:// webhook, or ${SECRET_NAME}"), email: str(), events: arr(str("failed | awaiting-approval | completed")) }, ["events"]);
const Telemetry = obj({ endpoint: str("the collector's OTLP/HTTP traces URL"), headers: { type: "object", additionalProperties: { type: "string" }, description: "name → value as written; ${NAME} names a vault secret, never its value" } });
/** GET, to a caller limited to some workspaces (accountDefaultsFor): a webhook
 *  URL is set but not shown; telemetry: is set but nothing of it is shown. */
const NotifyView = obj({
  url: str("an https:// webhook, or ${SECRET_NAME} — absent when hidden"), email: str(), events: arr(str("failed | awaiting-approval | completed")),
  hidden: { ...bool, description: "true: a webhook URL is set but not shown to a caller limited to some projects" },
}, ["events"]);
const TelemetryView = obj({
  endpoint: str("the collector's OTLP/HTTP traces URL; \"\" when hidden"),
  headers: { type: "object", additionalProperties: { type: "string" }, description: "name → value as written; ${NAME} names a vault secret, never its value; {} when hidden" },
  hidden: { ...bool, description: "true: telemetry: is set but not shown to a caller limited to some projects" },
});
const Alerts: Schema = {
  ...obj({
    failure_rate: { type: ["string", "number"] }, min_runs: { type: ["string", "number"] }, credits_day: { type: ["string", "number"] },
    run_minutes: { type: ["string", "number"] }, stale_days: { type: ["string", "number"] }, cost_spike: { type: ["string", "number"] },
    runs_per_hour: { type: ["string", "number"] }, new_host: bool,
  }),
  description: "the thresholds that tell notify:, as written (30% stays \"30%\")",
};
const Judge = obj({ model: str(), effort: str() });

const Defaults = obj({
  model: nstr("default model; null inherits"),
  effort: nstr("default effort; null inherits"),
  timezone: nstr("IANA zone"),
  budget: { ...nullable(Budget), description: "a cap over a day, week or month; null for none" },
  concurrency: { ...nullable(int), description: "runs that may drive at once; null is the plan's" },
  compute: { ...nullable(Compute), description: "the organization's own pool — lowers the plan's, never raises it" },
  notify: nullable(Notify),
  deployBlock: nstr("none | secrets | security — what a deploy refuses beyond its own checks; null when unset"),
  networkEnforce: { ...bool, description: "refuse a site off a step's network: list, not only name it" },
  telemetry: nullable(Telemetry),
  owner: nstr("who answers for every agent and flow that names none"),
  alerts: nullable(Alerts),
  judge: nullable(Judge),
});
/** GET /v1/organization/defaults: the same, with notify:'s URL and telemetry: hidden from a caller limited to some workspaces. */
const DefaultsView = obj({
  ...(Defaults.properties as Record<string, Schema>),
  notify: nullable(NotifyView),
  telemetry: nullable(TelemetryView),
});

const DefaultsPatch = obj({
  model: nstr("default model; null clears"),
  effort: nstr("default effort; null clears"),
  timezone: { type: ["string", "null"], description: "an IANA zone; null or \"\" clears" },
  budget: { type: ["number", "string", "object", "null"], description: "60 (a month), \"60/day\", \"60/week\", or { usd, period }; null or \"\" clears" },
  concurrency: { type: ["integer", "string", "null"], description: "1–64; null or \"\" for the plan's" },
  compute: { type: ["object", "null"], description: "{ vcpu?, memGiB?, diskGiB? } — merged over the file: a key not sent is kept; null removes the block" },
  notify: { ...nullable(Notify), description: "{ url?, email?, events } — a URL or an email or both, at least one event; null clears" },
  deploy_block: { type: ["string", "null"], description: "none | secrets | security; null or \"\" clears" },
  network_enforce: { type: ["boolean", "null"] },
  telemetry: { type: ["object", "null"], description: "{ otlp: https URL, headers?: { name: value | ${SECRET} } } — needs a caller who holds every project; null stops sending" },
  owner: { type: ["string", "null"], description: "an email or a name, up to 200 characters" },
  alerts: { type: ["object", "null"], description: "failure_rate, min_runs, credits_day, run_minutes, stale_days, cost_spike, runs_per_hour, new_host; blank values are left out" },
  judge: { type: ["object", "null"], description: "{ model?, effort? }" },
});

// ---------------------------------------------------------------- backups

const BackupRecord = obj({
  id: str(), at: str(), archive: str("the archive's name"),
  bytes: { ...nullable(int), description: "the size of the (encrypted) archive" }, sha256: nstr(),
  files: nullable(int), runs: nullable(int),
  kinds: arr(str("files | database | keys")),
  organizations: arr(str(), "this organization alone"),
  verified: bool, offsite: nstr("where the offsite copy went"), keepDays: nullable(int),
  encrypted: { ...bool, description: "sealed with age before it left the server" },
  recipient: nstr("fingerprint of the key it was sealed to, sha256:<16 hex>"),
});

const RestoreRequest = obj({
  id: str("rr_…"), tenant: str(), workspace: nstr("null for the whole organization"), target: str("the point in time wanted, as the person put it"),
  backupId: nstr(), what: str("runs | state | storage | everything"), note: nstr(), by: str(), at: str(),
  status: str("requested, until the operator acts"), notified: { ...bool, description: "the operator was mailed" },
});

// ---------------------------------------------------------------- pause, model, providers

const PauseMark = obj({
  at: str(), by: str(), reason: str(),
  earlier: arr(obj({ from: str(), to: str() }), "earlier pause windows, kept a week and a day"),
});
const PauseView = obj({
  paused: { ...nullable({ ...PauseMark, properties: { ...(PauseMark.properties as Record<string, Schema>), scope: str("organization | project") } }), description: "what holds runs now; null when nothing does" },
  organization: { ...nullable(PauseMark), description: "the organization's own pause" },
  workspaces: { type: "object", additionalProperties: PauseMark, description: "projects paused on their own, by name — those the caller may see" },
});

const AccountModel = obj({
  set: bool,
  provider: nstr("a preset name, custom, or null when no key is set"),
  baseUrl: nstr(), format: nstr("anthropic | openai"),
  keyHint: nstr("…and the key's last four characters"),
  runsOn: str("organization | platform | foldrun | subscription | none — what a step with no provider: runs on today (subscription: Claude, on the organization's Claude Code plan)"),
  platformKeyAllowed: bool,
  source: str("own | foldrun — what the organization chose: its own key, or foldrun's models"),
  supply: nstr("with source foldrun: anthropic | openai | gemini | deepseek | moonshot | zai | qwen | minimax | mimo"),
  choiceVersion: { ...int, description: "the choice's version, for PUT's ifVersion (0: never chosen)" },
});

const tokenRates = { inputPerMTok: num, outputPerMTok: num, cacheReadPerMTok: nullable(num), cacheWritePerMTok: nullable(num) };
const customerRates = {
  ...tokenRates,
  over: obj({ overPromptTokens: { ...num, description: "Prompt token threshold above which these rates apply" }, ...tokenRates },
    ["overPromptTokens", ...Object.keys(tokenRates)]),
};

export const CustomerModelPrice = obj({ provider: str(), model: str(), ...customerRates, fast: obj(customerRates) });

const FoldrunModels = obj({
  offered: { ...bool, description: "the platform offers foldrun's models: hosted, switched on, a provider ready" },
  refused: nstr("why this organization cannot run on them now; null when it can"),
  providers: arr(obj({ name: str(), title: str(), available: bool, reason: nstr("why not, when not available"), tiers: { type: "object", additionalProperties: str(), description: "fast | default | max → the model id it runs, and a Claude family (fable, opus, sonnet, haiku) → its own id where it is not its tier's; empty: the provider's own" } })),
  prices: arr(CustomerModelPrice, "USD per million tokens, as the organization pays; `over`: a longer prompt's prices, where the model has them (Claude Haiku 5.5)"),
  dailyCapUsd: { ...nullable(num), description: "the day's cap (UTC) in what the organization pays; null: none" },
  spentTodayUsd: { ...num, description: "spent today (UTC) on foldrun's models, in what the organization pays" },
  platformCatalogue: { ...bool, description: "cloud steps using the operator's Claude credential can also name catalogue providers" },
  catalog: arr(
    obj({
      id: str("provider/model — what a model: line, /model or a gateway call names to run on it"),
      provider: str(), providerTitle: str(), model: str("the id the provider knows"),
      aliases: arr(str(), "alternative model names accepted by foldrun"),
      walletSupply: str("bedrock | login-pool-then-bedrock | login-pool"),
      capabilities: arr(str(), "approved features"),
      maxOutputTokens: int,
      topUp: bool,
      reason: str(), cloudReason: str(),
      ...customerRates,
      available: { ...bool, description: "its provider can be had on this platform now" },
      covered: { ...bool, description: "this organization's subscription pays for it now on its cloud steps: a live plan, its provider in plans.auto_providers (or Claude on the subscription's logins), and not a model the plan leaves out (Fable on a plan whose fable_models is off); the gateway still decides each call" },
      payer: str("who pays for this model on cloud steps"),
      api: {
        type: "object",
        description: "the same through foldrun's API with an organization key (foldrun code on a computer, your own programs): the provider's key, and plan cover by plans.auto_providers",
        properties: { available: bool, covered: bool, reason: str(), payer: str("who pays for this model through the API") },
      },
    }),
    "every model behind foldrun's proxy (23 Nov 2026), from the price list; USD per million tokens, as the organization pays",
  ),
  codeTiers: {
    type: "object",
    additionalProperties: obj({ id: str(), provider: str(), model: str() }),
    description: "fast | default | max → the catalogue model foldrun code's tier word runs on (models.code.tiers); a tier left unset is absent",
  },
});
const AccountModelView = {
  ...AccountModel,
  properties: {
    ...(AccountModel.properties as Record<string, Schema>),
    foldrunModels: FoldrunModels,
    ownKeys: { type: "boolean", description: "whether an organization may bring its own model key on this platform at all (setting models.byok, a platform admin's; off by default). False: storing a key or source own is refused (403), and a deploy naming a provider: is refused (config/own-model-key)" },
  },
};

const ProviderCheck = obj({
  provider: str("its preset name, or its host"), model: str("the model id a run would send"),
  verdict: str("ok | credential | not-found | busy | unreachable | provider-error"), ok: bool,
  status: { ...nullable(int), description: "the provider's HTTP status" }, ms: int, detail: str(),
  declaredIn: str("organization, <project> or <project>/<agent>"),
});
const LastCheck = { ...nullable(obj({ checkedAt: str(), results: arr(ProviderCheck) })), description: "the last check; null before the first" };

// ---------------------------------------------------------------- approvals, assistant, audit

const PendingGate = obj({
  workspace: str(), runId: str(), flow: str(), at: { ...int, description: "the agent's index in the run, from 0" }, agent: str(),
  question: str("the ask: text, else the agent's instruction; what the hooks said, when hooks ask"), asked: { ...bool, description: "it wants an answer to the flow's ask:, not an approval; whoever started the run may give it" },
  needsSecondPerson: { ...bool, description: "true: an approval on a run you started, so someone else must give it (you may still reject); absent otherwise" },
  startedAt: str(), waitingSince: str(),
  gate: str("this opening's id (sg-…; hg-… when agent.before hooks ask), what POST …/runs/<id>/approve takes as gate; absent on an agent that stopped before gates had ids"),
  hooks: { ...arr(obj({ hook: str(), reason: str() })), description: "the agent.before hooks that ask before this agent starts, and why; absent on any other gate. Decided only by naming gate, by a signed-in person or their own foldrun login" },
});
const PendingQuestion = obj({
  browser: obj({ available: bool, deadlineAt: str("ISO 8601") }),
  kind: str("question"), id: str("what POST …/runs/<id>/answer takes as question"), workspace: str(), runId: str(), flow: str(), agent: str(),
  at: { ...int, description: "the asking agent's index in the run, from 0" }, question: str(), options: arr(str()), askedAt: str(),
});

const ConversationSummary = obj({ id: str("c_…"), workspace: str(), title: str(), updatedAt: str(), messages: { ...int, description: "how many" }, unsaved: { ...int, description: "proposed files not saved yet" } });

const AuditEntry = obj({
  id: str("opaque, stable, increasing — what cursor takes"), at: str(), actor: str(), action: str("e.g. apikey.created"),
  subject: nstr(), detail: { ...obj({ workspace: str(), workspaces: { type: ["array", "null", "string"], items: str() } }), additionalProperties: true },
});

const workspaceRev = obj({
  name: str(),
  head: nstr("the newest revision with a snapshot — what a restore can reach"),
  lastChange: nullable(obj({ id: str(), at: str(), by: str(), message: str() })),
  history: { ...bool, description: "it has a revision a restore can reach" },
});

export const SHAPES: Record<string, Shape> = {
  "GET /v1/organization/defaults": { response: obj({ defaults: DefaultsView }) },
  "GET /v1/customers": {
    response: obj({
      limits: { ...obj({ startsPerMinute: int, gatewayRpm: int, gatewayConcurrency: int, maxOpenRuns: int, dailyModelUsd: nullable({ type: "number" }) }), description: "in force for this organization's end customers (FOL-168): runs a customer may start a minute, gateway calls a minute and at once — only for requests that name a customer" },
      defaults: obj({ startsPerMinute: int, gatewayRpm: int, gatewayConcurrency: int, maxOpenRuns: int, dailyModelUsd: nullable({ type: "number" }) }),
      blocked: arr(obj({ customer: str(), by: str(), reason: nullable(str()), at: str() })),
    }),
  },
  "PATCH /v1/customers": {
    body: { ...obj({ startsPerMinute: nullable(int), gatewayRpm: nullable(int), gatewayConcurrency: nullable(int), maxOpenRuns: nullable(int), dailyModelUsd: nullable({ type: "number" }) }), description: "whole numbers 1–100,000 (dailyModelUsd: dollars a day, more than 0); null puts one back to the default. An admin over every project" },
    response: obj({ limits: obj({ startsPerMinute: int, gatewayRpm: int, gatewayConcurrency: int, maxOpenRuns: int, dailyModelUsd: nullable({ type: "number" }) }), defaults: obj({ startsPerMinute: int, gatewayRpm: int, gatewayConcurrency: int, maxOpenRuns: int, dailyModelUsd: nullable({ type: "number" }) }) }),
  },
  "GET /v1/customers/usage": {
    query: [{ name: "days", description: "UTC days back, today included; 1–90, default 7" }],
    response: obj({ days: int, customers: arr(obj({ customer: str(), chargedUsd: { type: "number" }, todayUsd: { type: "number" }, calls: int }), "newest-spending first, at most 500 — calls on foldrun's models that named a customer, charged") }),
  },
  "GET /v1/customers/tracked": {
    query: [{ name: "limit", description: "1–500, default 100" }, { name: "cursor", description: "the next value of the page before" }],
    response: obj({
      customers: arr(obj({ customer: str(), firstSeenAt: str(), via: str("run, gateway, import or admin"), addedBy: nullable(str()) }), "the end customers the plan counts, newest first"),
      count: int,
      allowed: { description: "the plan's figure: a whole number, \"unlimited\", or null when not set" },
      phase: str("record-only or enforced"),
      recordingFrom: nullable(str()),
      enforcedFrom: nullable(str()),
      reset: bool,
      next: nullable(str("the cursor of the next page")),
    }),
  },
  "POST /v1/customers/tracked": {
    body: { ...obj({ customers: arr(str(), "1–1000 end customer ids") }), description: "add ids by hand: while ids are only recorded, every one; after that, as the plan allows. An admin over every project" },
    response: obj({ results: arr(obj({ customer: str(), result: str("added, already or refused"), planLimit: { description: "with refused: the plan limit, as a 402 says it" } })) }),
  },
  "POST /v1/customers/tracked/forget": {
    body: { ...obj({ customers: arr(str(), "1–1000 end customer ids") }), description: "forget ids: each frees its place in the plan's count; nothing else is deleted. An admin over every project" },
    response: obj({ results: arr(obj({ customer: str(), result: str("forgotten or not_tracked") })) }),
  },
  "PUT /v1/customers/{customer}/block": {
    body: obj({ reason: str("why, kept on the block and the audit log") }),
    response: obj({ ok: bool, customer: str(), blocked: bool }),
  },
  "DELETE /v1/customers/{customer}/block": {
    response: obj({ ok: bool, customer: str(), blocked: bool }),
  },
  "GET /v1/organization/agents-md": {
    response: obj({ content: str("the whole file, empty when there is none"), sha256: nullable(str("send it back as ifMatch")), exists: bool }),
  },
  "PUT /v1/organization/agents-md": {
    body: obj({ content: str("the whole AGENTS.md"), ifMatch: nullable(str("the sha256 a GET answered; null: there was no file")), message: str("a note for the audit log") }, ["content"]),
    response: obj({ ok: bool, sha256: str(), unchanged: { ...bool, description: "it already said that" }, issues: arr(obj({ rule: str(), level: str(), file: str(), message: str() })) }),
  },
  "PATCH /v1/organization/defaults": {
    body: { ...DefaultsPatch, description: "at least one key; null clears one. The keys are edited in place in AGENTS.md, comments kept" },
    response: obj({ ok: bool, defaults: Defaults }),
  },
  "GET /v1/organization/backups": {
    response: obj({
      policy: obj({
        mode: str("nightly | continuous: archives made once a night, or a database and files backed up as they change"),
        schedule: str(),
        keepLocal: { ...int, description: "archives kept on the server; 0 when continuous" },
        keepOffsiteDays: nullable(int),
        restoreDays: { ...nullable(int), description: "continuous: the database can be put back to any moment of this many days" },
        objectDays: { ...nullable(int), description: "continuous: how long a replaced or deleted file is kept" },
        encrypted: { ...bool, description: "the rule; each archive says whether it was" },
        covers: arr(str()), excludes: arr(str()),
      }),
      last: { ...nullable(BackupRecord), description: "the newest archive holding this organization" },
      backups: arr(BackupRecord, "newest first, at most 60"),
      requests: arr(RestoreRequest, "restore requests the caller may see, newest first"),
      workspaces: arr(workspaceRev, "the caller's projects and how far back their own history reaches"),
    }),
  },
  "GET /v1/organization/backups/requests": { response: obj({ requests: arr(RestoreRequest, "newest first, at most 20 — those the caller may see") }) },
  "POST /v1/organization/backups/requests": {
    body: obj(
      {
        what: str("runs | state | storage | everything"),
        target: str("the date and time to restore to, as the person puts it; at most 100 characters"),
        project: str("one project; omitted, the whole organization (needs access to every project)"),
        backupId: str("the archive, when one was picked"),
        note: str("at most 1,000 characters"),
      },
      ["what", "target"],
    ),
    status: "201",
    response: obj({ ok: bool, request: RestoreRequest }),
  },
  "POST /v1/organization/close": {
    body: obj({ confirm: str("the organization's name, typed back"), reason: str("at most 500 characters") }, ["confirm"]),
    response: obj({
      ok: bool,
      suspended: { ...bool, description: "always true: no new runs from now" },
      notified: { ...bool, description: "the platform's operator was mailed" },
      billing: str("what happened to the subscription, in words"),
    }),
  },
  "GET /v1/organization/export": {
    media: {
      type: "application/json",
      description: "an attachment, foldrun-<organization>-export.json",
      schema: obj({
        organization: str(), exportedAt: str(),
        workspaces: arr(obj({ name: str(), flows: arr(str()) })),
        members: arr(obj({ email: str(), role: nstr("owner | admin | editor | viewer"), workspaces: { type: ["array", "null"], items: str() }, since: str() })),
        runs: arr(obj({ id: str(), workspace: str(), flow: str(), status: str(), startedAt: str(), finishedAt: str(), summary: str(), startedBy: str() })),
        ledger: arr({
          ...obj({
            t: str(), kind: str("topup | run | adjustment | grant | expire"), usd: { ...num, description: "positive credits the organization, negative spends it" },
            meter: obj({ steps: int, computeSecs: num, netBytes: int, netInBytes: int, netOutBytes: int }), split: obj({ modelUsd: num, computeUsd: num, networkUsd: num }),
            waived: arr(str("models | compute | network")), workspace: str(), runId: str(), flow: str(), note: str(), key: str(), reason: str(), pricingVersion: int,
          }),
          additionalProperties: true,
          description: "a ledger line — the charge, never the provider cost behind it",
        }),
      }),
    },
  },
  "GET /v1/organization/jobs": {
    query: [{ name: "project", description: "also that project's values" }],
    response: obj({
      workspace: str("echoed when asked"),
      jobs: arr(
        obj({
          name: str("governance | guardrail | observability | evaluation"), title: str(), what: str(),
          fields: arr(
            obj({
              key: str("the AGENTS.md key"),
              organization: { description: "the organization's value as written; null when unset. To a caller limited to some projects, notify: and telemetry: come as { hidden: true, … } — set, never the URL, headers or token" },
              workspace: { description: "the project's value, when one was asked about; null when unset" },
              combine: str("project replaces | either turns it on | both apply | per key | per field | level nearest, sites from both | organization only"),
              writable: { ...bool, description: "this scope's settings PATCH writes it; otherwise it is written in AGENTS.md" },
            }),
          ),
        }),
      ),
    }),
  },
  "GET /v1/organization/model": { response: AccountModelView },
  "PUT /v1/organization/model": {
    body: obj({
      provider: str("a preset name (anthropic, openrouter, openai, groq, …) or custom"),
      apiKey: str("write-only; required unless source is given; may be an API key or a Claude login token (the organization's own claude.ai subscription)"),
      baseUrl: str("https://; required for custom and for a preset whose address is per account"),
      format: str("anthropic | openai"),
      source: str("own | foldrun — foldrun runs on foldrun's models, billed in credits; a key alone never changes it"),
      supply: str("with source foldrun: anthropic | openai | gemini | deepseek | moonshot | zai | qwen | minimax | mimo"),
      ifVersion: { ...int, description: "the choiceVersion you read; a stale one is a 409" },
    }),
    response: { ...AccountModelView, properties: { ok: bool, ...(AccountModelView.properties as Record<string, Schema>) } },
  },
  "DELETE /v1/organization/model": { response: { ...AccountModelView, properties: { ok: bool, ...(AccountModelView.properties as Record<string, Schema>) } } },
  "GET /v1/organization/pause": { response: PauseView },
  "POST /v1/organization/pause": {
    body: obj({ reason: str("at most 300 characters"), stop: { ...bool, description: "true also stops every running, queued or parked run (needs run:start)" } }),
    response: {
      ...PauseView,
      properties: {
        ok: bool,
        ...(PauseView.properties as Record<string, Schema>),
        stopped: arr(str("<workspace>/<runId>")),
        failed: arr(obj({ runId: str(), workspace: str(), error: str() })),
      },
    },
  },
  "DELETE /v1/organization/pause": { response: { ...PauseView, properties: { ok: bool, ...(PauseView.properties as Record<string, Schema>) } } },
  "GET /v1/organization/providers": {
    response: obj({
      configured: arr(obj({ provider: str("preset name or base URL"), declaredIn: str(), model: str(), format: str("anthropic | openai") }), "the provider: blocks in use the caller may see"),
      lastCheck: LastCheck,
    }),
  },
  "POST /v1/organization/providers": {
    noBody: "It checks every provider block the organization uses; there is nothing to choose.",
    response: obj({ ok: bool, lastCheck: LastCheck }),
  },
  "POST /v1/organization/telemetry/test": {
    body: obj({ project: str("use its telemetry: block; omitted, the organization's (needs access to every project)") }),
    response: obj({
      ok: { ...bool, description: "the collector took every span" },
      status: { ...int, description: "the collector's HTTP status, when it answered" },
      error: str(), spans: { ...int, description: "spans sent" },
      endpoint: str(),
    }),
  },
  "GET /v1/approvals": {
    response: obj({
      approvals: arr(PendingGate, "one per waiting step, oldest first"),
      questions: arr(PendingQuestion, "questions agents are asking mid-step"),
    }),
  },
  "GET /v1/approve/{organization}/{project}/{runId}": {
    query: [
      { name: "token", description: "the link's token — the only credential" },
      { name: "decision", description: "reject pre-selects the Reject button; nothing is decided on GET" },
    ],
    media: { type: "text/html", schema: { type: "string" }, description: "a page showing what waits, its preview files, and Approve / Reject buttons" },
  },
  "POST /v1/approve/{organization}/{project}/{runId}": {
    query: [{ name: "token", description: "the link's token — the only credential" }],
    body: obj(
      { decision: str("approve | reject; anything else is approve"), note: str("an answer to the ask:, or a note for the agent") },
      [],
    ),
    response: {
      ...obj({ ok: bool, decision: str("approve | reject"), at: arr(int, "the indexes in the run (from 0) of the agents decided") }),
      description: "for a JSON body or Accept: application/json; a browser form post (form-encoded, same fields) gets an HTML page",
    },
  },
  "GET /v1/assistant/conversations": {
    query: [
      { name: "project", description: "only this project's" },
      { name: "q", description: "search the titles and every message" },
      { name: "limit", description: "default 50, 1–200" },
    ],
    response: obj({ conversations: arr(ConversationSummary, "the caller's own, newest first") }),
  },
  "GET /v1/assistant/conversations/{id}": {
    response: obj({
      id: str(), workspace: str(), title: str(),
      messages: arr(obj({ role: str("user | assistant"), content: str(), meta: { ...obj({ workspace: nullable(obj({ name: str(), purpose: str() })) }), additionalProperties: true, description: "what the dashboard draws under a reply: sources, tokens, charge, a proposed project" } }, ["role", "content"])),
      files: arr(obj({ path: str(), content: str(), before: nstr("the file before the proposal; null for a new one"), sha256: nstr() }), "proposed files not saved yet"),
      createdAt: str(), updatedAt: str(),
    }),
  },
  "DELETE /v1/assistant/conversations/{id}": { response: OK },
  "GET /v1/audit": {
    query: [
      { name: "since", description: "7d, 24h, 30m or a date" },
      { name: "until", description: "the same" },
      { name: "action", description: "an exact action (apikey.created) or a family (apikey, apikey.*)" },
      { name: "actor", description: "who did it, exactly" },
      { name: "project", description: "entries whose detail names this project" },
      { name: "limit", description: "1–1000; default 100 (1000 for csv)" },
      { name: "cursor", description: "the previous page's next" },
      { name: "format", description: "json (default) | csv — csv answers text/csv with the cursor in X-Next-Cursor" },
    ],
    response: obj({
      entries: arr(AuditEntry, "newest first"),
      next: nstr("the cursor for the next page; null at the end"),
      retention: str("how long entries are kept"),
    }),
  },
  "GET /v1/organization/usage/budget": {
    response: obj({
      organization: {
        ...BudgetStanding,
        type: ["object", "null"],
        description: "the organization's own budget: and what every project together has spent in its window; null to a caller scoped to some projects",
      },
      organizationHidden: { ...bool, description: "true when organization is null because the caller is scoped to some projects" },
      workspaces: arr(
        obj({ workspace: str(), ...(BudgetStanding.properties as Record<string, Schema>) }),
        "each project the caller may open, its budget: and what it has spent in that window — most spent first",
      ),
    }),
  },
  "GET /v1/organization/usage/members": {
    response: obj({
      period: obj({ from: str("first UTC day"), to: str("last UTC day") }),
      scope: str("organization: every member (owner or admin with every project); own: only the caller's line"),
      members: arr(
        obj({
          member: nullable(str("the member's user id; null: work tied to no member")),
          email: nullable(str()),
          usd: { type: "number", description: "value of the metered work, plan-covered and wallet-paid" },
          coveredUsd: { type: "number", description: "the part the plan covered" },
          walletUsd: { type: "number", description: "the part the wallet paid" },
          lines: int,
        }),
        "most spent first",
      ),
    }),
  },
};
