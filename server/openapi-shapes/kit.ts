// What every schema file under server/openapi-shapes/ builds from: the small
// helpers and the shapes several routes share. A route's request and response
// schemas live in the file for its group (30 Oct 2026, when every operation
// got one); server/openapi.ts merges them.

export type Schema = Record<string, unknown>;

/** One operation's documentation. `response` is the 200 JSON body; `media`
 *  replaces it for a route that answers something else (a stream, a file,
 *  CSV); `status` for one that answers 201, 204 or a 302 redirect. `noBody` /
 *  `noResponse` say, in a sentence, why a write takes no body or an answer
 *  has no schema — tests/openapi-coverage.test.ts wants one or the other. */
export type Shape = {
  body?: Schema;
  bodyOptional?: boolean;
  response?: Schema;
  query?: { name: string; description: string; required?: boolean; schema?: Schema }[];
  /** Request headers the operation reads beside the standard ones (the
   *  Files API's anthropic-workspace-id). */
  headers?: { name: string; description: string; required?: boolean }[];
  media?: { type: string; schema?: Schema; description?: string };
  status?: "200" | "201" | "202" | "204" | "302" | "303" | "307";
  noBody?: string;
  /** A request body that is not JSON (an archive): its media type, emitted
   *  as a required requestBody beside the `noBody` sentence. */
  bodyMedia?: { type: string; schema?: Schema; description?: string };
  noResponse?: string;
  /** A success sent with no body at all (no Content-Type): what it means.
   *  RFC 7009 revocation answers so. */
  emptyOk?: string;
  /** The shape this operation refuses in, when it is not the API's own
   *  { error } — the MCP endpoint answers every refusal as a JSON-RPC 2.0
   *  error object (FOL-199). Default "Error". */
  errorShape?: "Error" | "RpcError" | "LiveError";
};


export const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});
export const str = (description?: string): Schema => ({ type: "string", ...(description ? { description } : {}) });
export const bool = { type: "boolean" };
export const int = { type: "integer" };
export const GENERIC: Schema = { type: "object", additionalProperties: true, description: "JSON — see docs/api.md for this route's fields" };

export const LaunchCapsHeld: Schema = {
  type: "boolean",
  const: true,
  description: "Present when the start accepted the requested budget or caps under tighten-only rules.",
};

export const RunCaps: Schema = obj({
  limits: { type: "object", additionalProperties: { type: "integer", minimum: 1 }, description: "Per-agent tool and action call counts. Use dotted keys for actions." },
  max_turns: { type: "integer", minimum: 1, maximum: 500 },
  timeout: { type: ["number", "string"], description: "Maximum seconds or a duration per agent attempt." },
  size: { type: "string", enum: ["small", "large", "heavy"], description: "Largest sandbox class." },
  compute: { ...obj({ vcpu: { type: "number", minimum: 0.5 }, memory: str("e.g. 2Gi"), disk: str("e.g. 8Gi") }), description: "Concurrent compute pool for one run. Requires a Kubernetes executor." },
});

export const Tokens: Schema = {
  ...obj({
    input: { ...int, description: "all input tokens, cache reads and writes included" },
    output: int,
    cacheRead: { ...int, description: "the part of input the prompt cache served (a tenth of the price); absent before 18 Oct 2026" },
    cacheWrite: { ...int, description: "the part of input written to the prompt cache; absent before 18 Oct 2026" },
  }),
  type: ["object", "null"],
};

// FOL-54 step 3: core issues.ts.
export const IssueEvent = obj({ at: str(), by: str(), action: str("acknowledge | snooze | resolve | reopen"), until: str(), note: str() });
export const Issue = obj({
  id: str(), kind: str("platform | failed | blocked | bad | missed"), status: str("open | acknowledged | snoozed | resolved"),
  regressed: { ...bool, description: "it was resolved before and came back" }, sinceRevision: { type: ["string", "null"], description: "the revision the first run of this episode ran" },
  snoozedFor: { type: ["integer", "null"], description: "snoozed until it happens this many more times" },
  workspace: str(), workspaces: { type: "array", items: str() }, what: str(), agent: { type: ["string", "null"] },
  reason: str(), action: str("what to do, in plain words"), firstSeen: str(), lastSeen: str(), count: int,
  runs: { type: "array", items: obj({ workspace: str(), id: str(), at: str() }) },
  recoveredAt: { type: ["string", "null"], description: "the flow's newest good run after the last occurrence; it closes nothing" },
  acknowledged: { type: ["object", "null"] }, snoozedUntil: { type: ["string", "null"] }, resolved: { type: ["object", "null"] },
  history: { type: "array", items: IssueEvent },
});

/** core store.ts runFailure (failure.ts, FOL-124): why a failed run failed —
 *  the step, its last error, and what it means for the customer. */
export const Failure = obj({
  agent: str("the step that failed (for a run that failed between groups, the last step that ran)"),
  reason: str("its last error, as the trail has it; for a security stop, the generic sentence and nothing else"),
  class: str("the ops log's class: policy_denied | timeout | oom | disk_full | model_error | network_error | user_code_error | not_found | cancelled | platform_error"),
  kind: str("memory | cpu | disk | timeout | network | security | budget | check | model | credential | stopped | code | platform | other"),
  message: str("what happened, for the customer, in one sentence: a limit's figures, a refused site's name; generic for a security stop"),
  fix: { type: ["string", "null"], description: "what to do about it — a lighter or larger setting, a plan that allows more, the site to add; null when there is nothing to do" },
  used: { type: ["number", "null"], description: "a limit's: what the step used or asked for (null when it could not be read)" },
  allowed: { type: "number", description: "a limit's: what it may hold, in unit" },
  unit: str("GiB | vCPU | s"),
  scope: str("a limit's owner: step | run | project | organization | install | node"),
  host: str("a network refusal's site"),
});

/** Why one step, or one attempt of it, failed (core store.ts stepFailure,
 *  FOL-657): the run's Failure without the agent. */
export const StepFailure = (() => {
  const { agent: _agent, ...props } = (Failure as { properties: Record<string, Schema> }).properties;
  return obj(props);
})();

/** A step waiting for room to start (27 Oct 2026). */
export const RoomWait: Schema = { ...obj({ since: str(), why: str(), cpus: { type: "number" }, memGiB: { type: "number" }, diskGiB: { type: "number" }, level: str("run | project | organization | node") }), type: ["object", "null"], description: "waiting for room to start: since when, why, what it asks for; null or absent when it is not" };
/** A step whose sandbox waits for a machine (9 Dec 2026). */
export const PlacementWait: Schema = { ...obj({ since: str(), kind: { type: "string", enum: ["placement", "machine", "capacity"] } }), type: ["object", "null"], description: "its sandbox waiting for a machine: placement (none has room yet), machine (one is being started for it) or capacity (the shared machines are at their size limit), since when; null or absent when it is not" };

/** Beside a costUsd. */
export const CostEstimated: Schema = { ...bool, description: "true when the costUsd beside it is at least partly an estimate: a model it used is not in the price list. Absent otherwise" };

export const Run = obj({
  id: str(), flow: str(), status: str("queued | running | awaiting-approval | completed | failed | stopped"),
  startedAt: str(), finishedAt: str(), test: bool,
  verdict: { type: ["string", "null"], description: "GOOD | QUIET | BLOCKED | BAD, the word the run's summary leads with; null for none" },
  costUsd: { type: "number", description: "the run's token cost at the models' list prices, its agents' costUsd summed — the same in the runs list, the run's own answer and its wait verdict; not the bill (chargedUsd)" },
  costEstimated: { ...CostEstimated, description: `in the runs list: ${CostEstimated.description}` },
  outcome: str("in the runs list, the run's own answer and its wait verdict: running | queued | waiting | good | done | quiet | blocked | bad | failed | stopped — the one outcome every surface shows"),
  failure: { ...Failure, type: ["object", "null"], description: "why it failed (FOL-124) — in the runs list and on one run; null when it did not" },
  chargedUsd: { type: ["number", "null"], description: "in the runs list: what the organization was charged for the run, in USD (one credit is one cent); null until the ledger settles it (its own line and every model call it made). With plan credit included; costUsd is the token cost at the model's list price" },
  coveredUsd: { type: ["number", "null"], description: "in the runs list: the part of chargedUsd a plan's credit paid (the rest came from the wallet); null until it settles" },
  tokens: Tokens,
  context: { ...obj({ id: str("the context the caller gave"), key: str("what it is found by: the project's plain scope, or one A2A caller's"), a2a: bool }), description: "the conversation the run is a turn of (FOL-162); absent when it is none" },
  input: { ...obj({ text: str(), data: { description: "an A2A message's JSON part" } }), description: "on a run with a context: what it was asked, as given" },
  customer: str("the end customer the run is for (FOL-168), when one was named"),
  allowedHosts: { type: "array", items: str(), description: "the hosts every step of the run is held to (FOL-695), when the run was started with a list; [] is none" },
  budgetUsd: { type: ["number", "null"], description: "the run's budget now, USD (FOL-669): the flow's budget: or the start's, raised by any answer at a budget gate; null: none" },
  budgetFrom: { type: "string", enum: ["flow", "run"], description: "where budgetUsd came from: the flow's budget:, or the start's own budget" },
  budgetAsked: { type: ["number", "null"], description: "what the start asked for as its budget, never moved by a raise" },
  budgetStop: { ...obj({ at: str(), by: str(), spentUsd: { type: "number" }, ceilingUsd: { type: "number" } }), description: "a person (or approve_within:) stopped the run at a budget gate" },
  request: str("the request id the run was started under (FOL-482), when the client sent one"),
  inputs: { type: "array", items: obj({ path: str("the storage path it was handed"), sha: str("sha256 of the bytes held for the run"), size: { type: "integer" }, mime: str() }), description: "the files the run was handed (FOL-163); the held copy downloads at …/storage/download?path=.foldrun/run-inputs/<runId>/<path>" },
  agents: {
    type: "array",
    description: "one record per place in the flow the run reached: the agent, its group, status, result, tries and trail (`steps` for a caller pinned before 2026-12-14)",
    items: {
      ...obj({
        reusedFrom: {
          ...obj({ run: str(), at: { ...int, description: "the source agent's index in that run, from 0" }, time: str("when the answer was kept"), attempt: str() }),
          description: "with reuse: true, the earlier run whose kept answer this agent took (`{ run, step, at }`, at the time, for a caller pinned before 2026-12-14)",
        },
        costUsd: { type: ["number", "null"], description: "the agent's token cost at the models' list prices, before the margin, all its attempts together; not the bill (chargedUsd). null: none was reported" },
        costEstimated: CostEstimated,
        tokens: Tokens,
        estimatedUsd: { type: "number", description: "on one run (GET …/runs/{runId}, FOL-658): the agent's part of the run's estimatedUsd — its own model and tool calls foldrun's door has finished (every attempt's, the one still going included) at what each is charged, plus its share of the run's own line at list price. Absent in the runs list" },
        chargedUsd: { type: ["number", "null"], description: "on one run (FOL-658): the agent's part of the run's chargedUsd once the run is settled (its calls' share of each posted line, wallet and plan credit, and its share of the run's own line); null until then. The agents sum to the run's chargedUsd less any call the door could not tie to one (calls from before 4 Dec 2026). Absent in the runs list" },
        failure: { ...StepFailure, type: ["object", "null"], description: "a failed agent only: why it failed, in the run's fixed kinds (FOL-657). Absent on any other agent of the full run; null on one in a ?wait=true answer" },
        tries: { type: "array", description: "one row per attempt", items: { ...obj({ costUsd: { type: ["number", "null"] }, costEstimated: CostEstimated, failure: { ...StepFailure, type: ["object", "null"], description: "a failed attempt only: why that attempt failed, in the same kinds (FOL-657); null on another attempt in a ?wait=true answer" } }), additionalProperties: true } },
        events: { type: "array", items: obj({
          t: str(), type: str(), text: str(),
          browser: obj({
            kind: { type: "string", enum: ["browser.launch", "browse.phase", "browser.crash", "browse.timeout", "browser.memory", "browser.oom"] },
            requestedEngine: str("Requested engine after applying defaults"), engine: str("Engine actually launched"),
            version: str("Browser version or unknown"), fallbackReason: { type: "string", enum: ["architecture", "missing", "incompatible", "extensions", "webmcp"] },
            callId: str("Opaque browser call id"), edge: { type: "string", enum: ["start", "end"] },
            phase: { type: "string", enum: ["setup", "service", "launch", "attach", "live", "navigate", "actions", "output", "cleanup"] },
            ms: { ...int, description: "Elapsed time in this phase" },
            percent: { type: "integer", enum: [80, 90, 95] }, usedBytes: int, limitBytes: int,
          }, ["kind"]),
        }) },
        questions: { type: "array", items: obj({ id: str(), question: str(), askedAt: str(), answer: str(), unanswered: bool,
          browser: obj({ sessionId: str(), generation: int, deadlineAt: str("Original paid wait deadline, ISO 8601") }),
        }) },
        roomWait: RoomWait,
        placementWait: PlacementWait,
      }),
      additionalProperties: true,
    },
  },
});

export const EffectiveFlag = obj({
  name: str(), description: str(), owner: str(), default: bool, on: bool,
  beta: { type: "boolean", description: "a beta flag: on for organizations in the beta before its rollout (GET/PUT /v1/organization/beta)" },
  source: str("organization | global | beta | rollout | default — what decided it"),
  rollout: { type: ["integer", "null"], description: "the rollout percentage in force, when one is" },
});

/** Hand-written shapes, by "METHOD path". */

/** Shorthand: an array of these. */
export const arr = (items: Schema, description?: string): Schema => ({ type: "array", items, ...(description ? { description } : {}) });
/** Shorthand: this, or null. */
export const nullable = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });
/** The common write answer. */
export const OK = obj({ ok: bool }, ["ok"]);

/** platform improve.ts Proposal: a proposed fix for an eval's failures — GET …/proposals, POST …/evals/{evalName}/improve. */
export const Proposal = obj({
  id: str("prop_…"), workspace: str(), eval: str(),
  by: str("auto (the grade pass) or who asked"), createdAt: str(), updatedAt: str(),
  status: str("drafting | ready | failed | applying | applied | partial | dismissed"),
  failures: arr(obj({ runId: str(), case: str("for an eval case, in place of runId"), check: str(), detail: str(), at: str() })),
  jobId: nullable(str()),
  reply: str("the assistant's explanation"),
  files: arr(obj({
    path: str(), content: str("the proposed file"),
    before: nullable(str("what the project has there now; null for a new file")),
    sha256: nullable(str("sha256 of before"))
  })),
  issues: arr(obj({ where: str(), message: str(), level: str("error | warn") }), "the deploy's checks on the proposed files"),
  error: str("why it failed, or what was dropped from it"), notes: arr(str()),
  decidedBy: str(), decidedAt: str(),
  applied: arr(str(), "for applied and partial: the files written"),
  draftFailed: { ...bool, description: "dismissed after its draft failed; its failures still count toward the next proposal" },
  timedOut: { ...bool, description: "failed only because the draft did not finish in time" },
});

// Files to text (12 Nov 2026): platform extract.ts ExtractResult.
export const ExtractResult = obj({
  sha256: str("sha256 of the file's bytes"),
  kind: str("image | pdf | office | audio | video | text | html"),
  format: str("png, pdf, docx, mp3, mp4, … — or unknown"),
  text: str("the text: OCR, the text layer, the document's own text; speech under a marker — [audio · m:ss · transcript, <lang>], or [video · m:ss · speech] followed by the on-screen text"),
  pages: { ...int, description: "a document's pages" },
  ocrPages: { type: "array", items: int, description: "the page numbers read by OCR (a scanned PDF's)" },
  seconds: { type: "number", description: "a recording's or video's length" },
  confidence: { type: "number", description: "OCR's mean confidence, 0–100" },
  language: str("the language Whisper heard (fa, en, …), when there was speech"),
  engine: obj({ parser: str("what read it: tesseract:fas+eng, poppler, docling:<version>, ffmpeg+tesseract:…"), speech: str("the Whisper model, when there was speech") }, ["parser"]),
  truncated: { ...bool, description: "the text was cut at 8 MiB" },
  warnings: { type: "array", items: str() },
  cached: { ...bool, description: "this organization had already extracted this file with these options: no work was done" },
  ms: int,
}, ["sha256", "kind", "format", "text", "engine", "truncated", "warnings", "cached", "ms"]);
export const ExtractJobError = obj({ status: int, code: str("unsupported | too_large | unreadable | timeout | worker_stopped | write_failed | …"), message: str() });

/** The operator's notice to a caller in Iran (FOL-402): on /v1/version and
 *  /v1/me, for that caller only. */
export const Notice: Schema = obj(
  {
    id: str("changes whenever the notice does: show it once per id"),
    message: str("plain text, set by the operator"),
    action: { type: ["string", "null"], description: "restart_claude_code | run_doctor | sign_in_again, or null" },
    command: { type: ["string", "null"], description: "the fixed command that action names (foldrun doctor, foldrun login), or null" },
    expires: { type: ["string", "null"], description: "ISO time it stops being shown; null: until cleared" },
  },
  ["id", "message"],
);

/** One step in a ?wait=true answer (server/wait.ts): its status, why it
 *  failed (null otherwise), and each try with the same (FOL-657). */
export const WaitedStep = obj({
  agent: str(),
  status: str(),
  skipReason: nullable(str()),
  failure: nullable(StepFailure),
  tries: arr(obj({ n: { type: "integer" }, status: str(), failure: nullable(StepFailure) }), "one row per attempt, when the step ran"),
  roomWait: RoomWait,
  placementWait: PlacementWait,
});

export const FileEncoding: Schema = {
  type: "string", enum: ["base64"],
  description: "Only for a skill attachment. Encode its bytes as standard base64 with padding and no whitespace. Omit for UTF-8 text.",
};

/** Importing one skill (server/skill-import.ts): the query both doors take,
 *  and the fields of the dry run's and the install's answers. */
/** The skill itself, as the request body of both import routes. */
export const SkillArchiveBody = { type: "application/zip", schema: { type: "string", format: "binary" }, description: "one skill as a .skill or .zip (SKILL.md at its top or in its one top folder), with a Content-Length, at most 10 MB" };
export const SkillImportQuery = [
  { name: "kind", description: "skill: import one skill (only on the project's import; the library's route is skills already)" },
  { name: "dryRun", description: "1: review it and answer the plan; writes nothing" },
  { name: "as", description: "a new name for it (kebab-case, at most 64): for a clash, or a name you prefer" },
  { name: "overwrite", description: "1: replace the files of a skill already in that folder (nothing is deleted)" },
  { name: "expect", description: "install: the digest the dry run answered — refused (409 stale) when what would be written differs" },
  { name: "expectPlan", description: "install with overwrite: the planDigest the dry run answered — refused (409 stale) when the folder changed since" },
  { name: "from", description: "claude | codex | plain: where it came from, over what its files say" },
];
const SkillFinding = obj({
  rule: str("the check's rule id (skill/network, secret/hardcoded, import/left-out …)"),
  level: { type: "string", enum: ["block", "confirm", "info"], description: "block: cannot be installed; confirm: installing accepts it; info: said, nothing to decide" },
  file: str("relative to the skill's folder"),
  line: int,
  message: str(),
}, ["rule", "level", "file", "message"]);
export const SkillImportProps: Record<string, Schema> = {
  originalName: str("kind=skill: what it was called where it came from"),
  source: str("kind=skill: claude | codex | plain"),
  target: str("kind=skill: project | library"),
  dir: str("kind=skill: its folder, skills/<name> or library/skills/<name>"),
  findings: arr(SkillFinding, "kind=skill: the security review, block first"),
  conversion: arr(obj({ file: str(), change: str(), reason: str() }), "kind=skill: every change made to it, and every file left out, with why"),
  files: arr(obj({ path: str("relative to the skill's folder"), bytes: int }), "kind=skill dry run: the files it would write, converted"),
  left: arr(str(), "kind=skill dry run: its files that are not written (see conversion)"),
  digest: str("kind=skill: sha256 of what would be written — install with expect=<digest>"),
  planDigest: str("kind=skill dry run: the folder as it is now — with overwrite, install with expectPlan=<planDigest>"),
  plan: obj({ add: arr(str()), overwrite: arr(str("there with other text: written only with overwrite=1")), unchanged: arr(str()), keep: arr(str("already in the folder, not in the import: kept")) }, ["add", "overwrite", "unchanged", "keep"]),
  clash: { ...obj({ folder: bool, otherSkill: { type: ["string", "null"] } }), type: ["object", "null"], description: "kind=skill dry run: the name is taken — by a skill in this folder (overwrite replaces its files), or by another skill elsewhere (only as helps)" },
  blocking: { ...bool, description: "kind=skill dry run: a blocking finding stands — it cannot be installed" },
  installable: { ...bool, description: "kind=skill dry run: an install with these options would go through" },
  refusal: { type: ["string", "null"], description: "kind=skill dry run: why it would not" },
  accepted: arr(obj({ rule: str(), file: str(), line: int }), "kind=skill install: the findings it was installed with (kept in its .import.json)"),
};
export const skillImportAnswer = (project: boolean): Schema => obj({
  ok: { ...bool, description: "installed" },
  dryRun: { ...bool, description: "dryRun=1 only" },
  kind: str("skill"),
  name: str("the name it is (or would be) installed under"),
  ...(project ? { workspace: str("the project") } : {}),
  ...SkillImportProps,
  written: arr(str(), "installed: the paths written, relative to dir"),
  revision: nullable(str("installed: the History revision, for undo")),
});

export const DocumentMetadata: Schema = { type: "object", additionalProperties: true, description: "Author-defined metadata from the file header." };
