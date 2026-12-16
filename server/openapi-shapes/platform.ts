// OpenAPI request/response schemas: everything else outside /v1/workspaces: hooks, inbox, events, changelog, healthz, version, status, metrics, usage, issues, insights, schedule, search, openapi.json, mcp, extract, /s/{token}.
// Written from what each handler validates and answers (30 Oct 2026).

import { type Schema, type Shape, obj, str, bool, int, arr, nullable, Failure, ExtractResult, ExtractJobError, Notice } from "./kit.ts";

const num: Schema = { type: "number" };
const nstr = (description?: string): Schema => nullable(str(description));

/** What a hook or an inbox answers: a run started, or a delivery the flow's
 *  own idempotency:/throttle:/debounce:/disable_after: dropped (still 200). */
const TriggerAnswer = obj({
  ok: bool,
  runId: str("the run it started"),
  started: { ...bool, description: "false when the delivery was dropped; absent when a run started" },
  reason: str("why it was dropped"),
  detail: str(),
});

const Components = obj({
  core: nstr("commit sha"), platform: nstr(), web: nstr(), docs: nstr(), infra: nstr(), cli: nstr(), admin: nstr(),
});
const NoteLine = obj({ repo: str(), sha: str(), subject: str() });

const PublicIncident = obj({
  id: str(), kind: str("incident | maintenance"), title: str(), impact: str("minor | major | maintenance"),
  status: str("investigating | identified | monitoring | resolved, or scheduled | in_progress | completed"),
  components: arr(str("web | workers | scheduler | providers | email | storage")),
  startsAt: str(), endsAt: nstr(), resolvedAt: nstr(),
  updates: arr(obj({ at: str(), status: str(), body: str() })),
});

const SpendSeries = obj({
  name: str("a workspace, or <workspace>/<flow>, <workspace>/<agent>"),
  totalUsd: num, runs: int,
  periods: arr(obj({ period: str(), usd: num, runs: int })),
  change: { ...nullable(num), description: "the last complete period against the one before, as a fraction (0.5 is half again); null when there is nothing to compare" },
});

// ---------------------------------------------------------------- observe (account)

/** server/account-observe.ts runRef: a run named inside the analysis — enough to open it. */
const ObserveRunRef = obj({
  workspace: str(), id: str(), what: str("the flow's name, or \"agent: x\" for a direct agent run"),
  outcome: str("running | queued | waiting | good | done | quiet | blocked | bad | failed | stopped"),
  startedAt: str(), finishedAt: nstr(),
  failure: { ...Failure, type: ["object", "null"], description: "why it failed (FOL-124): the step, its last error, class, kind, message and fix; null when it did not" },
});
const ObserveSampled = obj({ n: int, p50: nullable(num), p95: nullable(num), max: nullable(num) });
const AccountObservation = obj({
  days: int,
  timezone: str("IANA zone the days are counted in: the one most of the account's schedules use, UTC when none say"),
  window: obj({ from: str(), to: str() }),
  previous: obj({ from: str(), to: str(), runs: { ...int, description: "runs started in the window before, of the same length" } }),
  kpis: obj({
    runs: int, finished: { ...int, description: "not still going (stopped included)" }, succeeded: int,
    rate: { ...nullable(num), description: "completed / (completed + failed), 0..1; null with none finished" },
    prevRate: { ...nullable(num), description: "the same for the window before" },
    failed: int, platformFailures: int, deskFailures: int,
    spendUsd: { ...num, description: "what was charged, USD (one credit is one cent)" }, prevSpendUsd: num,
    medianSecs: { ...nullable(num), description: "median run, start to finish; null under five finished runs" },
  }),
  causes: arr(obj({
    kind: str("platform | verify | timeout | error | blocked | bad | stopped"), key: str(), label: str(),
    platform: { ...bool, description: "the platform's fault — no desk edit fixes it" },
    count: int, desks: arr(str()), sample: nstr("what the newest such run said"), newest: ObserveRunRef,
  }), "why runs went wrong, the platform's causes first, then by count"),
  desks: arr(obj({
    workspace: str(), runs: int, rate: nullable(num), prevRate: nullable(num),
    deskFailures: int, platformFailures: int, spendUsd: num, medianSecs: nullable(num),
    worst: { type: ["object", "null"], description: "{ what, count } — the flow with the most desk failures" },
    lastBad: { ...nullable(ObserveRunRef), description: "the newest run that went wrong" },
  }), "every workspace, worst first; one that did not run comes last"),
  agents: arr(obj({
    workspace: str(), agent: str(), ran: { ...int, description: "how many times it ran" }, failed: int, retried: int, costUsd: num,
    chargedUsd: nullable(num), seconds: ObserveSampled,
  }), "agents to watch: most failures, then retries, then charged; at most 10"),
  tools: arr(obj({
    name: str(), calls: int, errors: int, workspaces: arr(str("the workspaces that called it")),
    p95ms: { ...nullable(num), description: "the slowest p95 any workspace measured; null when none timed it" },
  }), "tools across the account merged by name: errors first, then calls; at most 10"),
  daily: arr(obj({
    day: str("YYYY-MM-DD in timezone"), good: int, attention: { ...int, description: "finished BLOCKED or BAD" },
    failed: int, platform: { ...int, description: "of failed, the platform's" }, other: int, spendUsd: num,
  }), "one per day, oldest first, zero-filled; a week at least"),
});

/** The Files API's project: Anthropic's workspace header, a project name here. */
const ProjectHeader = [{ name: "anthropic-workspace-id", description: "the project's name; needed only by a key that reaches more than one project" }];

/** Anthropic's FileMetadata (core src/api-files.ts). */
const ApiFile: Schema = obj({
  type: str("file"),
  id: str("file_…"),
  created_at: str("RFC 3339"),
  filename: str(),
  mime_type: str(),
  size_bytes: int,
  downloadable: bool,
  expires_at: nullable(str("RFC 3339; null when it never expires")),
}, ["type", "id", "created_at", "filename", "mime_type", "size_bytes", "downloadable", "expires_at"]);

const SkillScope = { name: "scope", description: "project (default) or team", schema: { type: "string", enum: ["project", "team"] } };
const SkillPage = [SkillScope, { name: "limit", description: "page size, default 20", schema: { type: "integer", minimum: 1, maximum: 1000 } },
  { name: "page", description: "next_page from the previous response" }];
const Skill = obj({ type: { const: "skill" }, id: str(), display_title: nstr(), source: { const: "custom" },
  created_at: str(), updated_at: str(), latest_version: nstr() }, ["type", "id", "display_title", "source", "created_at", "updated_at", "latest_version"]);
const SkillVersion = obj({ type: { const: "skill_version" }, id: str(), skill_id: str(), version: str(), name: str(), description: str(),
  directory: str(), created_at: str() }, ["type", "id", "skill_id", "version", "name", "description", "directory", "created_at"]);
const skillPage = (item: Schema) => obj({ data: arr(item), next_page: nstr() }, ["data", "next_page"]);
const skillDeleted = (type: string) => obj({ type: { const: type }, id: str() }, ["type", "id"]);
const skillUpload = (create: boolean): Shape => ({
  headers: ProjectHeader, query: [SkillScope], noBody: "multipart skill folder",
  bodyMedia: { type: "multipart/form-data", description: "Each filename includes its top-level skill directory",
    schema: obj({ "files[]": arr({ type: "string", format: "binary" }), scope: SkillScope.schema, ...(create ? { display_title: str() } : {}) }, ["files[]"]) },
  response: create ? Skill : SkillVersion,
});

export const SHAPES: Record<string, Shape> = {
  "GET /v1/changelog": {
    query: [{ name: "limit", description: "releases, default 10, 1–50" }],
    response: obj({
      version: str("what this install runs"),
      api: obj({
        current: str("YYYY-MM-DD"), supportMonths: int,
        versions: arr(obj({ version: str(), changes: arr(str()) }), "newest first"),
        deprecations: arr(obj({ route: str(), deprecatedAt: str(), sunsetAt: nstr(), link: nstr() })),
      }),
      releases: arr(
        obj({
          version: str(), released_at: nstr(), previous: nstr(), components: Components,
          notes: { ...nullable(obj({ features: arr(NoteLine), fixes: arr(NoteLine), docs: arr(NoteLine), other: arr(NoteLine) })), description: "null when they could not be built" },
        }),
        "newest first",
      ),
    }),
  },
  "POST /v1/events/{tenant}/{workspace}/{runId}": {
    query: [
      { name: "token", description: "the event URL's token — the only credential" },
      { name: "at", description: "the parked agent's index in the run, from 0 (an event URL carries it as step, also read): the token is that agent's, for one park, and releases it alone. A URL without it (made before 30 Oct 2026) still releases an agent parked under it" },
    ],
    body: { description: "anything — read as text, the first 20,000 characters become the waiting step's event payload" },
    response: obj({ ok: bool, runId: str(), at: arr(int, "the indexes in the run (from 0) of the agents released") }),
  },
  "GET /v1/healthz": {
    response: obj({
      ok: { ...bool, description: "always true — healthz reports, never gates. Without a credential this is the whole answer; the fields below need a key, a session or the scraper's token" },
      version: str(), role: str("all | web | worker …, FOLDRUN_ROLE"),
      workerAlive: { ...bool, description: "a live worker holds the lease on this data directory (not: this process is it)" },
      database: { ...nullable(bool), description: "null with no database configured" },
      redis: { ...nullable(bool), description: "null with no Redis configured" },
    }),
  },
  "POST /v1/hooks/{tenant}/{workspace}/{flow}": {
    query: [{ name: "token", description: "the hook's token, when the sender cannot send Authorization: Bearer or X-Foldrun-Token" }],
    body: { description: "anything — the whole body is what a signature:, a webhook.before hook, idempotency: body:<field> and filter: read (filter: as JSON); the first 20,000 characters become the run's task, unless a webhook.before hook hands it an input of its own" },
    response: {
      ...TriggerAnswer,
      properties: { ...(TriggerAnswer.properties as Record<string, Schema>), challenge: str("Slack's url_verification handshake, answered without starting anything") },
    },
  },
  "GET /v1/hooks/{tenant}/{workspace}/{flow}": {
    query: [{ name: "token", description: "the hook's token — a sender that checks its URL with a GET (a challenge to echo) calls the URL it was given" }],
    response: { description: "only for a flow with webhook.before hooks (hooks:, on: webhook.before): whatever its hook answers — a status, a data content type (text/plain, application/json, xml, form) and a body it chose; 405 for a flow with none" },
  },
  "POST /v1/inbox/{tenant}/{workspace}/{flow}": {
    query: [{ name: "token", description: "the inbox's token, when the sender cannot send Authorization: Bearer or X-Foldrun-Token" }],
    body: {
      ...obj({ from: str(), to: str(), subject: str(), text: str(), html: str() }),
      additionalProperties: true,
      description: "an inbound email: JSON (Resend's data wrapper understood) or an inbound-parse form body (Mailgun, SendGrid, Postmark …); at most 200,000 characters read",
    },
    response: TriggerAnswer,
  },
  "GET /v1/network/bytes": {
    query: [{ name: "size", description: "how many bytes, 1 to 65536 (default 65536)" }],
    media: {
      type: "application/octet-stream",
      schema: { type: "string", format: "binary", description: "that many random bytes, made for the call" },
      description: "Bytes to time a download with (`foldrun doctor`), no credential; never cached. 400 for a size out of range; 429 with Retry-After past 30 a minute from one address",
    },
  },
  "POST /v1/network/bytes": {
    noBody: "The request body is up to 65536 raw bytes (any content type), not JSON: an upload to time, read and counted, never kept.",
    response: { ...obj({ received: { ...int, description: "how many bytes arrived" } }, ["received"]), description: "413 past 65536 bytes; 400 when the upload broke off or took over 30 s; 429 with Retry-After past 30 a minute from one address" },
  },
  "GET /v1/metrics": {
    media: {
      type: "text/plain",
      schema: { type: "string", description: "Prometheus text exposition, version 0.0.4 (Content-Type: text/plain; version=0.0.4): foldrun_queue_*, run counts, room-wait and billing gauges" },
      description: "Every account's operational numbers, for a scraper. Only with Authorization: Bearer <FOLDRUN_METRICS_TOKEN> — no account key or session is taken; 404 while that token is unset or a wrong one is sent (wrong tokens are rate-limited)",
    },
  },
  "GET /v1/observe": {
    query: [{ name: "days", description: "the window in days, 1–365 (default 7)" }],
    response: AccountObservation,
  },
  "GET /v1/schemas/{kind}": {
    response: obj({ $schema: str(), title: str(), type: str(), properties: { type: "object", additionalProperties: true }, additionalProperties: bool },
      ["$schema", "title", "type", "properties", "additionalProperties"]),
  },
  "GET /v1/openapi.json": {
    response: { ...obj({ openapi: str("3.1.0"), info: { type: "object", additionalProperties: true }, paths: { type: "object", additionalProperties: true }, components: { type: "object", additionalProperties: true } }), additionalProperties: true, description: "this document" },
  },
  "GET /v1/schedule": {
    response: obj({
      scheduled: arr(
        obj({
          workspace: str(), project: str("deprecated — use workspace"), flow: str(), schedule: str("the cron line"),
          timezone: str("UTC when the flow names none"), agents: { ...int, description: "how many agents the flow calls (its lines)" },
          valid: { ...bool, description: "the cron parses" },
          upcoming: arr(str(), "the next three fire times, ISO; [] when invalid"),
        }),
        "every scheduled flow in the workspaces the caller may see",
      ),
    }),
  },
  "POST /v1/schedule": {
    noBody: "It ticks the scheduler now; there is nothing to choose.",
    response: obj({ ok: bool, fired: arr(str("<workspace>/<flow>"), "this account's flows the tick started") }),
  },
  "GET /v1/account/search": {
    query: [{ name: "q", description: "at most 100 characters; empty lists the workspaces alone" }],
    response: obj({
      hits: arr(
        obj({
          kind: str("workspace | agent | flow | run | tool | hook | skill | knowledge | memory"),
          title: str("the name; a run's id"), subtitle: str(), href: str("the dashboard page"),
          workspace: str("absent for the shared library"), status: str("for a run: its display status"), score: num,
        }),
        "ranked, at most six per kind",
      ),
    }),
  },
  "GET /v1/status": {
    response: obj({
      status: str("operational | maintenance | degraded | outage — unknown (with a 503) when it could not be worked out"),
      description: str(), updatedAt: str(),
      components: arr(obj({
        id: str("web | workers | scheduler | providers | email | storage"), name: str(),
        status: str("operational | degraded | outage | maintenance | unknown"), detail: str(), checkedAt: nstr(),
      })),
      incidents: arr(PublicIncident, "open incidents"),
      maintenance: arr(PublicIncident, "maintenance now or announced"),
    }),
  },
  "GET /v1/signup": {
    response: obj({
      free: { ...bool, description: "a stranger may open an account without paying (signup.open)" },
      paid: { ...bool, description: "a stranger may open an account by choosing a plan — hosted only, and only while payments are ready and the paid flow exists" },
      plans: arr(
        obj({
          id: str(), name: str(),
          price: obj({ amount: { ...int, description: "minor units of the currency (cents for usd)" }, currency: str("ISO 4217, lower case"), interval: str("month | year") }),
          credits: { ...int, description: "credits the fee buys each cycle" },
          storageGb: nullable({ ...int, description: "storage included, GB; null where the catalogue does not say" }),
          vcpu: num, memoryGiB: num,
          priority: { ...bool, description: "the high-priority lane" },
        }),
        "only the plans the catalogue marks purchasable, and only while paid is true; empty otherwise and on the community edition",
      ),
      seatsLeft: nullable({ ...int, description: "places left while free or paid is true under a seats limit; null: no limit, or no door open (FOL-534)" }),
      waitlist: { ...bool, description: "no door is open (sign-up closed, or its seats used up) on a hosted install: POST /v1/signup/waitlist takes an address. A self-hosted install keeps no list" },
    }),
  },
  "GET /v1/signup/spots": {
    response: obj({ spotsLeft: nullable({ ...int, description: "places left while a door is open under a limit; 0 when no door is open (full or closed: offer the waiting list); null: no limit (FOL-770)" }) }),
  },
  "GET /v1/signup/waitlist/estimate": {
    query: [{ name: "place", description: "the place on the waiting list, 1–1000000", required: true }],
    response: obj({
      estimate: nullable(obj({
        fromWeeks: int, toWeeks: int, fromDays: int, toDays: int,
        months: { ...int, description: "refills from now: 1 = the next month's" },
      })),
    }),
  },
  "POST /v1/signup/waitlist": {
    body: obj({ email: str() }, ["email"]),
    response: obj({ ok: { ...bool, description: "always true: the same answer whether the address was listed already or has a login" } }),
  },
  "GET /v1/status/history": {
    query: [{ name: "days", description: "1–90, default 90" }],
    response: obj({
      days: int, sampleMinutes: int,
      components: arr(obj({
        id: str(), name: str(),
        uptime: { ...nullable(num), description: "0..1 over the window; null with no measured sample" },
        days: arr(obj({ date: str("YYYY-MM-DD"), samples: int, operational: int, degraded: int, outage: int, maintenance: int, uptime: nullable(num) }), "oldest first"),
      })),
      incidents: arr(PublicIncident),
    }),
  },
  "GET /v1/account/diagnostics": {
    query: [{ name: "days", description: "the window, default 7, 1–14" }],
    response: obj({ days: num, byClient: arr(obj({ key: str(), calls: num, failed: num, limited: num, p50: num, p95: num, inputTokens: num, outputTokens: num, toolCalls: num, parallelRuns: num, repeated: num, toolErrors: num })), byModel: arr(obj({ key: str(), calls: num, failed: num, limited: num, p50: num, p95: num, inputTokens: num, outputTokens: num, toolCalls: num, parallelRuns: num, repeated: num, toolErrors: num })) }),
  },
  "GET /v1/account/diagnostics/calls": {
    query: [{ name: "days", description: "default 1, 1–14" }, { name: "client", description: "one client name" }, { name: "model", description: "one model" }, { name: "parallel", description: "keep replies with at least this many tool calls" }, { name: "errors", description: "1 keeps failed calls and calls with tool errors" }, { name: "limit", description: "default 100, 1–500" }],
    response: obj({ calls: arr(obj({ id: str(), at: str(), client: str(), model: str(), provider: str(), status: num, ms: num, inputTokens: num, outputTokens: num, tools: num, toolCalls: num, parallelCalls: num, repeatedCalls: num, toolErrors: num, stopReason: str() })) }),
  },
  "GET /v1/account/diagnostics/trace": {
    query: [{ name: "limit", description: "most steps to return, default 200, 1–500" }],
    response: obj({ on: bool, until: nullable(str("ISO time the trace stops")), steps: arr(obj({ id: str(), at: str(), callId: str(), client: str(), tool: str(), input: str("the tool's input as the model wrote it, secrets masked, at most 2000 characters") })) }),
  },
  "POST /v1/account/diagnostics/trace": {
    body: obj({ minutes: { ...int, description: "how long, 1–120, default 30" } }),
    response: obj({ ok: bool, on: bool, until: str() }),
  },
  "DELETE /v1/account/diagnostics/trace": {
    query: [{ name: "forget", description: "1 also deletes what the trace kept" }],
    response: obj({ ok: bool, on: bool }),
  },
  "GET /v1/account/usage/history": {
    query: [{ name: "days", description: "the window, default 56, 1–365; over 21 days it buckets by week" }],
    response: obj({
      from: str(), to: str(), bucket: str("day | week"), periods: arr(str()),
      byFlow: arr(SpendSeries), byAgent: arr(SpendSeries), byWorkspace: arr(SpendSeries),
      unattributedUsd: { ...num, description: "charges with no flow on their line" },
      totalUsd: num,
      modelUsd: num, platformUsd: num,
      unsplitUsd: { ...num, description: "charges written before the model/platform split existed" },
    }),
  },
  "GET /v1/version": {
    // Without a credential only `version`, `api`, `capabilities` and `urls` are sent; the rest needs a key, a session or the scraper's token.
    response: obj({
      version: str("vYYYY.MM.DD.N, or dev"), released_at: nstr(), build: nstr(), api: str("the current API version, YYYY-MM-DD"),
      capabilities: obj({ skillAttachments: { type: "boolean" }, skillEffort: { type: "boolean" } }),
      components: Components,
      packages: obj({ core: nstr(), cli: nstr() }),
      browsers: { type: ["array", "null"], items: str(), description: "the browser engines the runner image has; null when the deploy did not say" },
      browser_versions: { type: ["object", "null"], additionalProperties: { type: "string" }, description: "engine → version where known" },
      urls: obj({
        api: { ...nstr(), description: "where programs call — keys, the CLI, Claude Code, for the platform and models (FOLDRUN_PUBLIC_API_URL); null: the address this was asked at answers them" },
        app: { ...nstr(), description: "the dashboard's address, where people sign in (FOLDRUN_PUBLIC_URL); null when unset" },
        gateway: { ...nstr(), description: "where a key's model calls go for this caller (ANTHROPIC_BASE_URL); null when unset" },
        fronts: { type: "array", items: str(), description: "to a caller in Iran only: every front of this API (exact https origins), the first being urls.api" },
      }),
      notice: Notice,
    }),
  },
  "POST /v1/mcp": {
    body: obj(
      {
        jsonrpc: str('"2.0"'),
        id: { type: ["string", "integer"], description: "left out on a notification, which is answered 202 with no body" },
        method: str("initialize | ping | tools/list | tools/call | notifications/…"),
        params: { type: "object", additionalProperties: true, description: "tools/call: { name, arguments }; initialize: { protocolVersion, capabilities, clientInfo }" },
      },
      ["jsonrpc", "method"],
    ),
    response: obj({
      jsonrpc: str('"2.0"'),
      id: { type: ["string", "integer", "null"] },
      result: { type: "object", additionalProperties: true, description: "initialize: { protocolVersion, capabilities, serverInfo, instructions }; tools/list: { tools }; tools/call: { content: [{ type: text, text }], isError }" },
      error: obj({ code: int, message: str() }),
    }),
    // Its refusals are JSON-RPC errors too: malformed JSON (-32700), a
    // version it does not speak, no credential, another origin.
    errorShape: "RpcError",
  },
  "POST /v1/mcp/oauth/register": {
    body: obj(
      {
        redirect_uris: arr(str("https, or http to localhost; no fragment"), "one to ten"),
        client_name: str("at most 100 characters"),
        token_endpoint_auth_method: str("none | client_secret_post | client_secret_basic (default) | private_key_jwt"),
        jwks: { type: "object", additionalProperties: true, description: "private_key_jwt: { keys: [public JWKs] }, one to ten, no private parts" },
        jwks_uri: str("private_key_jwt: an https URL of the app's JWKS, instead of jwks"),
        grant_types: arr(str("authorization_code | refresh_token")),
        response_types: arr(str("code")),
        client_uri: str("https"),
      },
      ["redirect_uris"],
    ),
    status: "201",
    response: obj({
      client_id: str(),
      client_id_issued_at: int,
      client_name: str(),
      redirect_uris: arr(str()),
      grant_types: arr(str()),
      response_types: arr(str()),
      token_endpoint_auth_method: str(),
      client_secret: str("the two secret methods only, shown once"),
      client_secret_expires_at: { ...int, description: "0: never" },
    }),
  },
  "GET /v1/mcp/oauth/authorize": {
    response: obj({
      client: obj({ name: str(), id: str(), kind: str("dcr | cimd"), uri: nstr() }),
      redirectHost: str("where the answer goes — what the person is shown"),
      loopback: bool,
      scopes: arr(str("mcp:read | mcp:write, or the REST API's scopes (account:read, workspaces:read, runs:read, storage:read, workspaces:write, flows:run, storage:write)")),
      resource: str("mcp (/v1/mcp) | api (the REST API, FOL-682)"),
      withheld: arr(str(), "api: the scopes asked that the person's role cannot give"),
      account: str(),
      person: obj({ id: str(), email: str(), role: str() }),
      workspaces: arr(str(), "the workspaces the person may open"),
      allWorkspaces: bool,
      projectStamps: { type: "object", additionalProperties: int, description: "per project: how many times a project of that name was renamed or deleted — hand it back in shown, so a project replaced since is refused" },
      redirect: str("instead of the rest: the app's redirect URI with OAuth's error, for a fault the app should hear about"),
    }),
  },
  "POST /v1/mcp/oauth/authorize": {
    body: obj(
      {
        request: str("the app's authorization request, as its query string"),
        decision: str("approve | deny"),
        access: str("read | write"),
        scopes: { type: ["array", "null"], items: str(), description: "api: the scopes the person approved, a subset of those asked; absent or null for every one asked their role allows" },
        workspaces: { type: ["array", "null"], items: str(), description: "a subset of the person's; null for all" },
        shown: { ...obj({ role: str(), workspaces: arr(str()), allWorkspaces: bool, projectStamps: { type: "object", additionalProperties: int } }), description: "what the consent page showed the person they hold; 412 when it has changed since (a project renamed or deleted since, too)" },
      },
      ["request", "decision"],
    ),
    response: obj({ ok: bool, redirect: str("the app's redirect URI with code, state and iss — or error=access_denied") }),
  },
  "POST /v1/mcp/oauth/token": {
    body: obj(
      {
        grant_type: str("authorization_code | refresh_token"),
        code: str(),
        redirect_uri: str(),
        code_verifier: str("PKCE, S256"),
        refresh_token: str(),
        client_id: str(),
        client_secret: str("or HTTP Basic"),
        client_assertion_type: str("urn:ietf:params:oauth:client-assertion-type:jwt-bearer, for private_key_jwt"),
        client_assertion: str("private_key_jwt: a JWT signed with a key in the app's JWKS — iss = sub = client_id, aud = the issuer or this endpoint, ≤ 5 minutes, jti used once"),
        resource: str("the one the code or connection is for: this install's /v1/mcp, or /v1 for a REST API app"),
        scope: str("refresh_token: a narrower scope for the new access token; never wider"),
      },
      ["grant_type"],
    ),
    response: obj({
      access_token: str("fmcp_at_…, opens POST /v1/mcp only; fapp_at_… for a REST API app, opens the routes its scopes name"),
      token_type: str("Bearer"),
      expires_in: int,
      refresh_token: str("rotated on every use (fmcp_rt_… or fapp_rt_…)"),
      scope: str("what was granted: mcp:read, or mcp:read mcp:write; a REST API app's scopes"),
    }),
  },
  "POST /v1/mcp/oauth/revoke": {
    body: obj(
      {
        token: str("an fmcp_at_ / fapp_at_ access token or fmcp_rt_ / fapp_rt_ refresh token this app holds"),
        token_type_hint: str("access_token | refresh_token"),
        client_id: str(),
        client_secret: str("or HTTP Basic"),
      },
      ["token"],
    ),
    emptyOk: "An empty body, no Content-Type: the connection the token speaks for has ended (also for a token already unknown, RFC 7009 §2.2)",
  },
  "POST /v1/mcp/clients": {
    body: obj({
      name: str("what the machine client is, as people will read it"),
      role: str("viewer (default) | editor | admin | owner — never above yours"),
      workspaces: { type: ["array", "null"], items: str(), description: "the workspaces it may open; null or absent for all you can open" },
      access: str("read (default) | write"),
      token_auth: str("client_secret_basic (default) | client_secret_post | private_key_jwt"),
      jwks: { type: "object", additionalProperties: true, description: "private_key_jwt: { keys: [public JWKs] }" },
      jwks_uri: str("private_key_jwt: an https URL of its JWKS"),
    }, ["name"]),
    status: "201",
    response: obj({
      client_id: str(),
      client_secret: nullable(str("the secret methods only — shown once; null on an Idempotency-Key replay: it is never kept for one")),
      grant: str("its connection id: DELETE /v1/mcp/connections/<id> ends it"),
      token_endpoint: str("POST grant_type=client_credentials here"),
      token_endpoint_auth_method: str(),
    }, ["client_id", "grant", "token_endpoint"]),
  },
  "GET /v1/mcp/connections": {
    response: obj({
      connections: arr(
        obj({
          id: str(),
          client: str(),
          clientId: str(),
          redirectHost: str(),
          person: str(),
          role: str(),
          workspaces: { type: ["array", "null"], items: str() },
          access: str("read | write"),
          createdAt: str(),
          lastUsedAt: nstr(),
          revokedAt: nstr(),
          machine: { type: "boolean", description: "a machine client (client credentials), not an app a person signed in" },
          resource: str("what it signed in to: mcp (/v1/mcp) | api (the REST API, FOL-682)"),
          scopes: arr(str(), "its scopes: mcp:read / mcp:write, or the REST API's (account:read, workspaces:read, runs:read, storage:read, workspaces:write, flows:run, storage:write)"),
        }),
      ),
      everyone: { ...bool, description: "true: every connection in the account (keys:manage); false: your own" },
    }),
  },
  "GET /v1/mcp/connections/{id}": {
    response: obj({
      connection: obj({
        id: str(),
        client: str(),
        clientId: str(),
        redirectHost: str(),
        person: str(),
        role: str(),
        workspaces: { type: ["array", "null"], items: str() },
        access: str("read | write"),
        createdAt: str(),
        lastUsedAt: nstr(),
        revokedAt: nstr(),
        revokedBy: nstr("who or what ended it: a person, the app's own revocation request, a refresh token or code used twice"),
        machine: bool,
        resource: str("mcp | api"),
        scopes: arr(str()),
      }),
    }, ["connection"]),
  },
  "DELETE /v1/mcp/connections/{id}": { response: obj({ ok: bool, id: str(), revoked: bool }) },
  "POST /v1/extract": {
    query: [
      { name: "name", description: "the file's name; its extension helps tell the type (the bytes decide)" },
      { name: "lang", description: "fa | en | auto (default): OCR fas+eng or eng; speech in Persian, English, or the language heard" },
      { name: "ocr", description: "auto (default: only pages with no text layer) | always | never" },
      { name: "engine", description: "docling: read a PDF with Docling instead of the default Poppler + OCR" },
      { name: "wait", description: "seconds to wait for the text, 0–60 (default 50); past it the answer is 202 with a job to poll" },
    ],
    noBody: "The request body is the file's raw bytes, not JSON, with a Content-Length — at most FOLDRUN_EXTRACT_MAX_MB (default 100) and the API's per-request limit (10 MB); a larger file goes to storage first, then …/storage/extract.",
    response: { ...ExtractResult, description: "the text, when it is done within wait. 202 { id, status: running, poll } when it is not; 429 with Retry-After past 20 a minute per key or 3 running per account; 413, 415, 422 from the parser; 503 when extraction is not set up" },
  },
  "GET /v1/extract/{id}": {
    response: obj({
      id: str(), status: str("running | done | failed"),
      workspace: str("the workspace of a storage file's job"),
      result: { ...ExtractResult, description: "when done" },
      error: { ...ExtractJobError, description: "when failed" },
      wrote: { type: ["string", "null"], description: "a storage job's: the .txt path written; null until it is" },
      createdAt: str(), finishedAt: { type: ["string", "null"] },
    }, ["id", "status", "createdAt", "finishedAt"]),
  },
  "GET /v1/skills": { headers: ProjectHeader, query: [...SkillPage, { name: "source", description: "custom or anthropic", schema: { type: "string", enum: ["custom", "anthropic"] } }], response: skillPage(Skill) },
  "POST /v1/skills": skillUpload(true),
  "GET /v1/skills/{id}": { headers: ProjectHeader, query: [SkillScope], response: Skill },
  "DELETE /v1/skills/{id}": { headers: ProjectHeader, query: [SkillScope], response: skillDeleted("skill_deleted") },
  "GET /v1/skills/{id}/versions": { headers: ProjectHeader, query: SkillPage, response: skillPage(SkillVersion) },
  "POST /v1/skills/{id}/versions": skillUpload(false),
  "GET /v1/skills/{id}/versions/{version}": { headers: ProjectHeader, query: [SkillScope], response: SkillVersion },
  "DELETE /v1/skills/{id}/versions/{version}": { headers: ProjectHeader, query: [SkillScope], response: skillDeleted("skill_version_deleted") },
  // The Files API in Anthropic's shape (16 Dec 2026), on a project's storage.
  "GET /v1/files": {
    headers: ProjectHeader,
    query: [
      { name: "limit", description: "1–1000, default 20" },
      { name: "page", description: "the next_page of the previous answer" },
      { name: "after_id", description: "the files older than this one (the beta SDK's paging)" },
      { name: "before_id", description: "the files newer than this one" },
      { name: "ids[]", description: "up to 100 file ids, the parameter repeated; not with page, limit, after_id or before_id", schema: { type: "array", items: { type: "string" }, maxItems: 100 } },
    ],
    response: obj({
      data: arr(ApiFile),
      next_page: nullable(str("page_…: pass it back as page")),
      has_more: bool,
      first_id: nullable(str()),
      last_id: nullable(str()),
    }, ["data", "next_page", "has_more", "first_id", "last_id"]),
  },
  "POST /v1/files": {
    headers: ProjectHeader,
    noBody: "multipart/form-data: a part named file (with a filename), and optional expires_in_seconds (3600–7776000).",
    bodyMedia: {
      type: "multipart/form-data",
      schema: obj({ file: { type: "string", format: "binary", description: "the file, with its filename" }, expires_in_seconds: { type: "integer", minimum: 3600, maximum: 7776000 } }, ["file"]),
      description: "the file to keep in the project's storage",
    },
    response: ApiFile,
  },
  "GET /v1/files/{id}": { headers: ProjectHeader, response: ApiFile },
  "DELETE /v1/files/{id}": { headers: ProjectHeader, response: obj({ id: str(), type: str("file_deleted") }, ["id", "type"]) },
  "GET /v1/files/{id}/content": {
    headers: ProjectHeader,
    media: { type: "*/*", schema: { type: "string", format: "binary" }, description: "the file's bytes as an attachment, under the file's own type (its mime_type; nosniff); 404 once it has expired" },
  },
  "GET /s/{token}": {
    media: { type: "application/octet-stream", description: "the shared file itself, streamed, under its own content type; every failure is the same 404" },
  },
};
