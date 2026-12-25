// OpenAPI request/response schemas: /v1/projects, and /v1/projects/{workspace}/<agents|assets|assistant|check|deploy|evals|export|import|… up to 'l'>.
// Written from what each handler validates and answers (30 Oct 2026).

import { DocumentMetadata, type Shape, type Schema, obj, str, bool, int, arr, nullable, Proposal, Failure, WaitedStep, SkillImportProps, SkillImportQuery, CostEstimated, RunCaps, LaunchCapsHeld } from "./kit.ts";

const num: Schema = { type: "number" };

const WorkspaceSummary = obj({
  name: str(), description: str(), owner: nullable(str()), metadata: DocumentMetadata, agents: int, flows: int,
  deployedAt: str("when its folder last changed"), runCount: int,
  avatar: nullable(str("its picture's URL")),
});

/** One agent as listed (core store.ts AgentInfo plus server/agent-activity.ts). Large; the fields callers use. */
const Agent: Schema = {
  ...obj({
    name: str(), description: str(), metadata: DocumentMetadata,
    owner: nullable(str()), ownerFrom: nullable(str("agent | project | organization")),
    model: str(), effort: nullable(str()),
    tools: arr(str()), ownTools: arr(str()), consults: arr(str("agents: — colleagues it may consult")), subagents: arr(str()),
    sandbox: str("own, when set"),
    skills: nullable(arr(str(), "the skills: allowlist; null inherits every skill in scope")),
    secrets: arr(str()), budget: nullable(num), timezone: nullable(str()),
    lastRunAt: nullable(str("when its latest step that ran started")),
    stale: { ...bool, description: "past the project's (else the organization's) alerts: stale_days" },
  }),
  additionalProperties: true,
};

const DraftFile = obj({
  path: str(), content: str(),
  before: nullable(str("what the project has at that path now; null for a new file")),
  sha256: nullable(str("sha256 of before, for the source PUT's ifMatch")),
});
const DraftIssue = obj({ where: str(), message: str(), level: str("error | warn") });

const Assertion = obj({ type: str("contains | not-contains | matches | file | run | judge"), value: str() });

/** An eval file, parsed (core evals.ts EvalInfo). */
const EvalInfo = obj({
  name: str(), file: str(), description: str(), owner: nullable(str()), ownerFrom: nullable(str()), metadata: DocumentMetadata,
  agent: nullable(str("the agent under test; null when a flow is")), flow: nullable(str()),
  model: str("the judge's model"), effort: nullable(str()),
  trigger: str("deploy | manual | runs"),
  sample: { ...int, description: "trigger: runs — percent of finished runs graded" },
  improve: nullable(int), problems: arr(str()), revision: str("a hash of the file as read"),
  live: bool, inputs: { ...bool, description: "a file of saved inputs for a flow, not a test" },
  cases: arr(obj({ name: str(), task: str(), expect: arr(Assertion) })),
});

const CaseResult = obj({
  name: str(), task: str(), runId: nullable(str()), passed: bool,
  error: nullable(str("the agent itself failed before any check ran")),
  assertions: arr(obj({ assertion: Assertion, passed: bool, detail: str(), costUsd: num, costEstimated: CostEstimated })),
  costUsd: num, costEstimated: CostEstimated, judgeCostUsd: num, secs: nullable(num),
});

/** One eval run's result (core evals.ts EvalResult). */
const EvalResultProps: Record<string, Schema> = {
  eval: str(), startedAt: str(), finishedAt: str(), passed: int, failed: int, costUsd: num, costEstimated: CostEstimated,
  cases: arr(CaseResult),
  error: str("why the eval could not run at all; set only when cases is empty for that reason"),
};
const EvalResult = obj(EvalResultProps);

const Progress = obj({ done: int, total: int });

/** A model comparison's result (core eval-compare.ts EvalComparison). */
const EvalComparison = obj({
  eval: str(),
  target: obj({ flow: nullable(str()), agent: nullable(str()) }),
  judge: obj({ model: str(), effort: nullable(str()) }),
  startedAt: str(), finishedAt: str(), repeat: int, maxUsd: num, spentUsd: num,
  stopped: nullable(str("why it stopped early, when it did")),
  configs: arr(obj({
    model: str(), effort: nullable(str()), agent: nullable(str()), label: str(),
    trials: int, passed: int, notRun: int, rate: nullable(num),
    costUsd: num, costEstimated: CostEstimated, judgeCostUsd: num, avgCostUsd: nullable(num), avgSecs: nullable(num), runIds: arr(str()),
  })),
  cases: arr(obj({ case: str(), passed: arr(int, "per setting, in order"), trials: arr(int) })),
});

/** A poll of one eval run or comparison (server/eval-runs.ts LaneView), with `running`. */
const laneView = (result: Schema): Record<string, Schema> => ({
  running: bool,
  runId: str(),
  state: str("running | done | failed | lost | unavailable — with ?run="),
  startedAt: str(),
  progress: Progress,
  result,
  error: str("failed, lost or unavailable: why"),
});

const GradeAssertion = obj({ type: str(), value: str(), passed: bool, detail: str() });
/** One graded run (core grades.ts Grade). */
const Grade = obj({
  eval: str(), runId: str(), flow: str("the run's flow; adhoc:<agent> for a direct agent run"), at: str(),
  status: str("pass | fail | error"),
  checks: arr(obj({ name: str(), passed: bool, error: str("the check could not be decided"), assertions: arr(GradeAssertion) })),
  costUsd: { ...num, description: "what the judges cost" }, costEstimated: CostEstimated, model: str("the judge's model"),
  evalRevision: str(), runRevision: nullable(str()), runFinishedAt: nullable(str()),
  by: str("sample, or who asked"),
});

const RevisionFile = obj({ path: str(), before: nullable(str("null: the file did not exist")), after: nullable(str("null: the change deleted it")) });

const ImportPlanProps: Record<string, Schema> = {
  kind: str("project | flow | agent | skill"), name: str(), from: str("the project it was exported from"), workspace: str(),
  creates: { ...bool, description: "the project does not exist yet and the import makes it" },
  added: arr(str()), overwritten: arr(str("exists with different text — written only with overwrite=1")), unchanged: arr(str()),
  skipped: arr(str("in the zip, not written")),
  needs: obj({ secrets: arr(str()), tools: arr(str()), skills: arr(str()), scripts: arr(str()), agents: arr(str()), flows: arr(str()) }),
};

/** core evals.ts EvalHistoryEntry: one eval run, stamped with the commit the workspace was running. */
const EvalHistoryEntry = obj({
  eval: str(), at: str(),
  commit: nullable(str("a git sha, or a revision id (r-…); null when no change is on record")),
  passed: int, failed: int, costUsd: num, costEstimated: CostEstimated,
});

export const SHAPES: Record<string, Shape> = {
  "GET /v1/projects": { response: obj({ workspaces: arr(WorkspaceSummary, "the ones the caller may see, most recently deployed first") }) },
  "POST /v1/projects": {
    body: obj({
      name: str("required unless demo: true"),
      files: arr(obj({ path: str(), content: str() }, ["path", "content"]), "the project's files; not needed with template, starter or demo"),
      template: { ...bool, description: "blank: just an AGENTS.md (what the dashboard sends)" },
      starter: { ...bool, description: "the example researcher, writer and publish flow" },
      demo: { ...bool, description: "the demo pipeline, under its fixed name" },
      ifAbsent: { ...bool, description: "refuse with 409 when the name exists, rather than deploying over it" },
    }),
    response: obj({
      ok: bool, name: str(), tenant: str("the organization"),
      agents: { ...int, description: "how many agents it now has" }, flows: { ...int, description: "how many flows" },
      dashboard: str("its dashboard path"),
    }),
  },
  "GET /v1/projects/{project}/agents": { response: obj({ agents: arr(Agent) }) },
  "POST /v1/projects/{project}/agents": {
    body: obj({ name: str("agents/<name>/agent.md"), description: str(), model: str("Omit to keep the template model. Send an empty string to inherit the project model.") }, ["name"]),
    response: obj({ ok: bool, path: str() }),
  },
  "POST /v1/projects/{project}/agents/{agent}/run": {
    body: obj({ task: str("what the agent is asked to do"), caps: RunCaps, budget: { type: "number", minimum: 0.01, maximum: 100000, description: "USD at or below the agent’s configured budget. Omit to inherit it." }, test: { ...bool, description: "a test run" }, snapshot: str("a folder to work on: the id POST …/snapshots answered; the step finds it in snapshot/ and the run's outputs hold snapshot.patch (k8s sandbox only)"), context: str("a conversation this run is a turn of: 1–200 printable ASCII characters; the agent reads the earlier runs of the same context before the task (FOL-162)"), compact: { ...bool, description: "with context: this run is a compaction turn — one step that answers with a checkpoint summary of the conversation so far (your `task` says what to keep in particular). Later turns of the context start from that summary and are given every earlier turn it did not cover. 400 without context; flow runs refuse compact (compaction is for agent runs)" }, customer: str("which of your own users this run is for (FOL-168): an opaque id, 1–128 of letters, digits and . _ : @ -; never personal data. Limits and blocks follow it, and the model provider is told a hash of it as its end-user id"), inputs: { type: "array", items: str(), description: "files to hand the run: storage paths, as GET …/storage lists them — at most 20, 100 MiB together; staged at agents/<name>/inputs/ for the first step, held as they are now (FOL-163). Needs the k8s or container sandbox (409 otherwise); 404 names a path with no stored file" }, messages: { type: "array", items: str(), description: "with context: ids of this conversation's waiting session messages to include in this turn (GET …/sessions/<context>/messages?waiting=1), at most 20; the step reads them after the earlier turns, as data. All or none: 409 with `refused` when one is no longer waiting, and nothing starts. What does not fit in one turn's block waits again, named in `left`" }, request: { ...str("an id you made for this start before sending it (a UUID; 8–128 of letters, digits and . _ -). A start under an id this project already ran answers with that run and replayed: true, at any time while the run is kept, never a second run; an id that started another agent, conversation, test mode or end customer is a 409 (code request_reused); an id whose run is no longer kept is a 410 (code request_run_gone) (FOL-482). For launches with budget, caps or allowedHosts, use the Idempotency-Key header instead of request"), pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$", minLength: 8, maxLength: 128 }, session: { ...bool, description: "with context: start this turn as the koder session's own cloud turn (FOL-466). Only the session's owner, as the person signed in (a foldrun login key or a browser session), and never a test run: 403 for another person's session or a service key, 409 when the session is not registered (POST …/sessions/<context>/owner), 400 with test or compact. An admitted turn is given session_send (to another session of the project, only where this session's owner allowed writing to it unasked — POST …/sessions/<context>/trust) and takes the session's messages that may be shown unasked between its tool calls, as other sessions' data. Messages are free" }, replies: { type: "string", enum: ["platform"], description: "with session: true — when the turn ends, the platform sends its answer back to each trusted session whose message it carried (once each), so the client need not stay open. The answer says whether it will (session.replies); a client that asked and reads no session.replies answers the senders itself" }, outside: { ...bool, description: "with session: true — what the client reports of the conversation so far: false only when it took in nothing from outside its owner's own files and sessions (web, fetch, MCP, another person's message). Left out, it counts as outside" }, allowedHosts: { type: "array", items: str(), maxItems: 50, description: "the hosts this run's step may reach, exact names such as preview-42.example.com (no wildcard, address or port), at most 50 (FOL-703, as on a flow run). It only narrows: a host must also be one the agent's network: allows. [] reaches no host. Refused at the egress proxy and the sandbox's wall; the step gets no web search, no outside agents (remotes:), and only foldrun's own browser. A compaction turn of a held run is held the same. 409 (code held_runs_off) while the install has not turned held runs on; not taken with request yet (400): retry a held start with an Idempotency-Key header. Needs the hosted sandbox; the step is refused before it runs on an install that cannot hold it" } }),
    query: [
      { name: "wait", description: "true (or 1) answers when the run stops — 202 if it is still going at the timeout or waits on approval" },
      { name: "timeout", description: "with wait: seconds, default and at most 100, counted from when the request arrived (the start's own time comes out of it); still going then: 202 with timedOut, the runId and a Location header — ask again with GET …/runs/{runId}?wait=true" },
    ],
    response: obj({
      ok: bool, runId: str(), test: bool, launchCapsHeld: LaunchCapsHeld, request: str("the request id, when one was given"), replayed: { ...bool, description: "true: a start under this request id had already made this run; nothing new was started (FOL-482)" }, snapshot: str("the folder it works on, when one was given"), context: str("the context, when one was given"), compact: { ...bool, description: "true when this run is a compaction turn (only when it is); a client that asked for compact and gets no compact here is talking to a platform that does not support it" }, inputs: { type: "array", items: str(), description: "the storage paths it was handed, when any" }, customer: str("the end customer, when one was named"), allowedHosts: { type: "array", items: str(), description: "the hosts the run is held to, when a list was given (FOL-703); a client that sent a list and reads none here is talking to a platform that did not hold it" }, messages: { type: "array", items: str(), description: "the session messages this turn included, when any" }, session: obj({ turn: { ...bool, description: "true: the platform admitted this run as the session's own cloud turn" }, replies: nullable(str("platform: the platform sends the turn's answer back to its trusted senders; null: the client does")) }, undefined), left: { type: "array", items: str(), description: "chosen session messages that did not fit in this turn's block: they wait again (413 when none fits)" },
      status: str("with wait: the run's status"), result: nullable(str("with wait: what it produced")),
      failure: nullable(Failure), costUsd: num,
      outcome: str("with wait: the one outcome the runs list gives — stopped for a run a person stopped, whose status stays failed"),
      agents: arr(WaitedStep, "with wait: each agent, why it failed and each try's (FOL-657)"),
      timedOut: bool, awaitingApproval: bool,
    }),
  },
  "GET /v1/projects/{project}/agents/import": {
    response: obj({
      workspaces: arr(obj({ name: str(), agents: arr(obj({ name: str(), description: str() })) }), "every other project the caller may read that has agents"),
    }),
  },
  "POST /v1/projects/{project}/agents/import": {
    body: obj({ from: str("the source project"), agent: str("the agent to copy"), as: str("a new name for it here") }, ["from", "agent"]),
    response: obj({
      ok: bool, from: str(), name: str("its name in this project"), files: arr(str(), "project-relative paths written"),
      warnings: arr(str(), "what it names that this project does not have"),
    }),
  },
  "POST /v1/projects/{project}/assets": {
    body: obj(
      {
        kind: str("agents | evals | flows | tools | hooks | knowledge | memory | skills | state"),
        name: str(),
        agent: str("create it inside this agent's folder, for a kind that may live there"),
        template: str("start from: a tool transport (http | script | mcp | graphql | websocket | grpc) or a gallery entry; for state, the format (json | csv | txt | md)"),
        language: str("a script tool's language"),
      },
      ["kind", "name"],
    ),
    response: obj({
      ok: bool, path: str("the document's main file"), type: nullable(str("its document type, when the kind has one")),
      dashboard: str("the new thing's page on the dashboard; absent for agents, flows and evals"),
    }),
  },
  "POST /v1/projects/{project}/assistant": {
    body: obj(
      {
        messages: arr(obj({ role: str("user | assistant"), content: str() }, ["role", "content"]), "the conversation; the last is the person's"),
        files: arr(obj({ path: str(), content: str() }, ["path", "content"]), "proposals from earlier replies not saved yet"),
        model: str("optional project model family or pinned model ID"),
        page: str("where the person is in the dashboard"),
        conversation: nullable(str("continue this kept conversation; omitted, a new one")),
      },
      ["messages"],
    ),
    response: {
      ...obj({
        ok: { ...bool, description: "no issue is an error" },
        reply: str(),
        files: arr(DraftFile, "every unsaved proposal, as it stands — nothing is written"),
        issues: arr(DraftIssue),
        sources: arr(obj({ doc: str(), section: str(), url: str() }), "the doc sections it read"),
        supply: str("provider | platform | foldrun | mock"),
        workspace: nullable(obj({ name: str(), purpose: str() }, ["name", "purpose"])),
        usage: nullable(obj({ inputTokens: int, outputTokens: int, cacheReadTokens: int, cacheWriteTokens: int, costUsd: num })),
        chargedUsd: nullable(num),
        conversation: str("the conversation's id"),
      }),
      description: "With Accept: text/event-stream the reply streams instead: status and text events ({ text }), then done (this object) or error ({ error, status })",
    },
  },
  "GET /v1/projects/{project}/evals": { response: obj({ evals: arr(EvalInfo) }) },
  "POST /v1/projects/{project}/evals": {
    body: obj({ name: str("evals/<name>.md") }, ["name"]),
    response: obj({ ok: bool, path: str() }),
  },
  "GET /v1/projects/{project}/evals/trends": {
    response: obj({
      workspace: str(),
      trends: arr(
        obj({
          eval: str(),
          latest: EvalHistoryEntry,
          previous: { ...nullable(EvalHistoryEntry), description: "the most recent run on a different commit; null when every run was on one commit" },
          delta: { ...nullable(int), description: "passed now minus passed on the previous commit; null without one" },
        }),
        "per eval, biggest drop first",
      ),
    }),
  },
  "GET /v1/projects/{project}/evals/{evalName}/compare": {
    query: [{ name: "run", description: "one comparison by id; omitted, who holds it now and the kept comparisons" }],
    response: obj({
      ...laneView(EvalComparison),
      comparisons: arr(
        obj({ runId: str(), startedAt: str(), finishedAt: str(), status: str("done | failed"), result: EvalComparison, error: str() }),
        "without ?run=: the kept comparisons, newest first",
      ),
    }),
  },
  "POST /v1/projects/{project}/evals/{evalName}/compare": {
    body: obj(
      {
        configs: arr(
          obj({ model: str("a model family (haiku, sonnet, opus, fable), a pinned version or a model id"), effort: nullable(str("low | medium | high | xhigh | max")), agent: nullable(str("flow evals: only this agent's steps take the model")) }, ["model"]),
          "two to four settings, each different",
        ),
        repeat: { ...int, description: "1–5, default 1" },
        maxUsd: { ...num, description: "spend limit, USD: above 0, at most 100, default 5" },
      },
      ["configs"],
    ),
    status: "202",
    response: obj({ started: bool, eval: str(), runId: str("poll GET …/compare?run=<runId>"), startedAt: str(), trials: { ...int, description: "cases × settings × repeat" }, maxUsd: num }),
  },
  "POST /v1/projects/{project}/evals/{evalName}/grade": {
    body: obj({ run: str("the id of a finished run to grade") }, ["run"]),
    response: Grade,
  },
  "GET /v1/projects/{project}/evals/{evalName}/grades": {
    query: [
      { name: "days", description: "the window: 1–90, default 30" },
      { name: "status", description: "pass | fail | error — filters grades, not summary" },
      { name: "limit", description: "newest grades returned: 1–500, default 100" },
    ],
    response: obj({
      eval: str(), flow: nullable(str()), agent: nullable(str()), sample: int, improve: nullable(int), days: int,
      summary: obj({
        graded: int, passed: int, failed: int, errors: int, rate: nullable({ ...num, description: "passed / (passed + failed)" }), costUsd: num, costEstimated: CostEstimated,
        byDay: arr(obj({ day: str(), graded: int, passed: int, failed: int })),
      }),
      grades: arr(Grade, "newest first"),
    }),
  },
  "POST /v1/projects/{project}/evals/{evalName}/improve": {
    noBody: "the eval in the path says what to fix: a grader's failed grades no proposal has covered, or the last result's failed cases",
    status: "202",
    response: { ...Proposal, description: "the proposal, drafting — poll GET …/proposals/{id}; nothing is written until a person applies it. 409 when there is nothing to fix, one is already open, or the project is paused" },
  },
  "GET /v1/projects/{project}/evals/{evalName}/run": {
    query: [{ name: "run", description: "one run by id (what an async caller polls); omitted, who holds the eval now and its latest result" }],
    response: obj(laneView(nullable(EvalResult))),
  },
  "POST /v1/projects/{project}/evals/{evalName}/run": {
    body: obj({ caps: RunCaps, async: { ...bool, description: "true answers 202 { started, eval, runId, startedAt } at once and the eval runs on" }, budget: { type: "number", minimum: 0.01, maximum: 100000, description: "USD per case, at or below the target flow or agent budget. Omit to inherit it." } }),
    response: obj({ ...EvalResultProps, launchCapsHeld: LaunchCapsHeld }),
  },
  "GET /v1/projects/{project}/export": {
    query: [
      { name: "kind", description: "project (default) | flow | agent" },
      { name: "name", description: "the flow or agent, for kind flow or agent" },
    ],
    media: { type: "application/zip", description: "the package, as an attachment: authored source only — never memory, state, storage or a secret's value" },
  },
  "GET /v1/projects/{project}/history": {
    query: [
      { name: "path", description: "revisions that touched this file; with id, that revision narrowed to it" },
      { name: "id", description: "one revision in full, with each file's line diff" },
      { name: "limit", description: "without id: 1–500, default 100" },
    ],
    response: obj({
      revisions: arr(obj({ id: str(), at: str(), by: str(), message: str(), commit: nullable(str()), paths: arr(str()) }), "without id: newest first"),
      id: str("with id: the revision"), at: str(), by: str("a signed-in email, api-key, agent:<name>, deploy or system"), message: str(),
      commit: nullable(str("set when the revision is a git commit")),
      files: arr({
        ...RevisionFile,
        properties: { ...(RevisionFile.properties as Record<string, Schema>), diff: arr(obj({ kind: str("same | add | del"), text: str() })) },
      }),
    }),
  },
  "GET /v1/projects/{project}/snapshots": {
    query: [{ name: "limit", description: "1–500, default 100; newest first" }],
    response: obj({
      ok: bool,
      snapshots: arr(obj({
        snapshotId: str("what a run takes, and DELETE …/snapshots?id="),
        files: { ...int, description: "files in it" },
        bytes: { ...int, description: "unpacked size" },
        compressedBytes: { ...int, description: "the archive's size" },
        createdAt: str("when it was first sent"),
        expiresAt: str("when it goes if no run uses it (7 days from the last send)"),
        runIds: arr(str(), "the runs that used it; it is kept as long as any of them is"),
        current: { ...bool, description: "the shared session's code now: it cannot be deleted" },
      })),
      total: { ...int, description: "how many this project has, past limit too" },
      organization: obj({
        unused: { ...int, description: "snapshots no run has used, in every project of the organization" },
        maxUnused: { ...int, description: "the most of those at once: a send past it is refused (422)" },
        bytes: { ...int, description: "unpacked size of all of them, used or not" },
        maxBytes: { ...int, description: "the most of that" },
      }),
    }),
  },
  "DELETE /v1/projects/{project}/snapshots": {
    query: [
      { name: "id", description: "the one to delete; this or before, never both" },
      { name: "before", description: "every one last sent before this moment: a date and time with its zone (2026-12-10T00:00:00Z)" },
    ],
    noBody: "What goes is named by ?id= or ?before=.",
    response: obj({
      ok: bool,
      deleted: arr(str(), "the ids that went"),
      kept: arr(obj({
        snapshotId: str(),
        reason: { type: "string", enum: ["in_use", "shared_current", "moving", "delete_failed"], description: "in_use: a run that has not ended works on it; shared_current: the shared session's code, or sent in the last hour while a shared turn runs; moving: a project of the organization is being moved; delete_failed: the store did not answer, ask again" },
      }), "with before: the ones that matched and stayed (with id a kept one is a 409 or 503)"),
      more: { ...bool, description: "with before: more match than one call deletes (100), or the store stopped answering; ask again" },
    }),
  },
  "POST /v1/projects/{project}/snapshots": {
    noBody: "the body is the folder as a .tar.gz (core snapshot-archive.ts, what `foldrun snapshot push` makes), sent as application/gzip with a Content-Length, at most 50 MB compressed; not JSON",
    response: obj({
      snapshotId: str("the archive's sha256: pass it to a run"),
      files: { ...int, description: "files in it" },
      bytes: { ...int, description: "unpacked size" },
      compressedBytes: { ...int, description: "the archive's size" },
      expiresAt: str("when it goes if no run uses it (7 days from the last send)"),
      reused: { ...bool, description: "this project already had this exact folder (200, not 201)" },
    }),
  },
  "POST /v1/projects/{project}/import": {
    noBody: "the body is the package itself — the .zip GET …/export answers — or, with kind=skill, one skill as a .skill or .zip (at most 10 MB, the API's body limit); sent as application/zip with a Content-Length, at most 20 MB; not JSON",
    bodyMedia: { type: "application/zip", schema: { type: "string", format: "binary" }, description: "the package (.zip from …/export), or with kind=skill one skill as a .skill or .zip; with a Content-Length" },
    query: [
      { name: "dryRun", description: "1: what it would add, overwrite and still need (kind=skill: the review and the plan); writes nothing" },
      { name: "overwrite", description: "1: replace files that differ (otherwise 409)" },
      ...SkillImportQuery.filter((q) => q.name !== "dryRun" && q.name !== "overwrite"),
    ],
    response: obj({
      ok: { ...bool, description: "applied" },
      dryRun: { ...bool, description: "dryRun=1 only" },
      ...ImportPlanProps,
      ...SkillImportProps,
      written: arr(str(), "applied: the paths written"),
      revision: nullable(str("applied: the History revision, for undo")),
    }),
  },
};
