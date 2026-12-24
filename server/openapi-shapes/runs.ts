// OpenAPI request/response schemas: /v1/projects/{workspace}/runs*.
// Written from what each handler validates and answers (30 Oct 2026).

import { type Shape, obj, str, bool, int, arr } from "./kit.ts";

/** A session message (platform/session-messages.ts). */
const SessionMessageShape = obj({
  id: str(),
  workspace: str(),
  context: str("the conversation it was sent to"),
  from: str("who sent it, as the platform names them"),
  sender: str("<kind>:<id> of the credential that sent it"),
  fromContext: str("the sender's own conversation, when given"),
  text: str(),
  at: str(),
  run: str("the run that included it; absent while it waits"),
  usedLocally: bool,
  usedAt: str("when that run took it"),
  direction: str("in ?with=: in, sent to this conversation by the other; out, sent by this one to the other"),
  fromPlace: { type: "string", enum: ["cloud", "local"], description: "where the sender runs, stamped by the platform: cloud (a session's cloud turn, or a cloud job) or local (sent with a person's key — from their own computer or app); absent on a message from before the stamp" },
  outside: { ...bool, description: "true when the sender had taken in outside content, or did not say: such a message is never shown unasked" },
  reply: { ...bool, description: "true: an answer the platform sent back for a session's cloud turn (FOL-466) — never answered in turn" },
  sameOwner: { ...bool, description: "on a conversation's own list: true when it came from a session of this session's own owner; from another person's session, its words count as outside for whoever reads them (FOL-466)" },
});

/** One grant a koder session holds (FOL-466). */
const TrustGrantShape = obj({
  direction: { type: "string", enum: ["in", "out"], description: "in: this session takes with's messages unasked; out: this session may write to with unasked" },
  with: str("the other session"),
  grantedAt: str("when it was granted"),
});

const SharedTurnShape = obj({
  id: str(),
  kind: { type: "string", enum: ["turn", "publish"] },
  by: str("the author's name, else their email"),
  mine: { ...bool, description: "true for the reader's own turn" },
  prompt: { type: ["string", "null"] },
  status: { type: "string", enum: ["waiting", "running", "done", "failed", "stopped"], description: "waiting: sent while another turn ran, no run yet" },
  runId: { type: ["string", "null"], description: "the turn's run; null while it waits, and for a publish" },
  baseRevision: int,
  answer: { type: ["string", "null"] },
  revision: { type: ["integer", "null"], description: "the revision this turn made, when it moved the code" },
  note: { type: ["string", "null"], description: "why the code did not move, when it did not" },
  at: str(),
  endedAt: { type: ["string", "null"] },
});

const sharedAgentProps = {
  ok: bool,
  revision: { ...int, description: "the shared code's revision, 0 before any" },
  snapshot: { type: ["string", "null"], description: "the shared code's snapshot id" },
  busy: {
    type: ["object", "null"],
    description: "the turn running now",
    properties: { turn: str(), runId: str(), by: str(), since: str(), mine: bool },
  },
  turns: arr(SharedTurnShape),
  waiting: arr(
    obj({
      turn: str("the waiting turn's id: what POST …/shared-agent/stop {turn} takes back"),
      by: str("its sender's name, else their email"),
      mine: { ...bool, description: "true for the reader's own" },
      prompt: { type: ["string", "null"] },
      at: str("when it was sent"),
    }),
  ),
  members: arr(
    obj({
      by: str("the name of a person who joined, else their email"),
      mine: { ...bool, description: "true for the reader" },
      at: str("when they joined: the first time they entered the shared session or sent a turn"),
    }),
    "who has joined the shared session, first first (FOL-688)",
  ),
};
const SharedAgentShape = obj({ ...sharedAgentProps, workspace: str() });

const id = { ...str(), pattern: "^[A-Za-z0-9_.-]{1,128}$", maxLength: 128 };
const client = { ...id, minLength: 16, description: "Random per client" };
const counter = { ...int, minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const legacy = { name: "legacy", description: "With agent and attempt, set to 1 to also show view-only agent frames without a session. Ignored with sessionId." };
const iso = { ...str(), format: "date-time" };
const num = { type: "number", minimum: 0 };
const binding = { sessionId: id, generation: counter, epoch: counter, clientId: client };
const control = obj({
  sessionId: id, generation: counter, epoch: counter, state: { enum: ["idle", "busy", "claiming", "held", "releasing", "closed"] },
  mine: bool, controlId: { ...id, description: "Holder only" }, expiresAt: iso, deadlineAt: iso, renewMs: counter,
  lastAck: { ...counter, description: "Holder only, last confirmed sequence" }, nextSeq: { ...counter, minimum: 1, description: "Holder only" },
  outcome: { enum: ["applied", "pending", "outcome_unknown"], description: "Holder only" },
  warning: str(), remainingSec: counter, creditsPerSec: num, maxAdditionalCredits: num,
}, ["sessionId", "generation", "epoch", "state", "mine", "renewMs", "warning", "remainingSec", "creditsPerSec", "maxAdditionalCredits"]);
const single = obj({ control }, ["control"]);
const xy = { x: num, y: num };
const delta = { type: "number", minimum: -10000, maximum: 10000 };
const strict = (props: Parameters<typeof obj>[0], optional: string[] = []) =>
  ({ ...obj(props, Object.keys(props).filter(k => !optional.includes(k))), additionalProperties: false });
const inputEvent = { oneOf: [
  strict({ type: { const: "pointer" }, action: { enum: ["move", "down", "up"] }, button: { enum: ["left", "right", "middle"] }, ...xy }, ["button"]),
  strict({ type: { const: "wheel" }, ...xy, deltaX: delta, deltaY: delta }),
  strict({ type: { const: "key" }, action: { enum: ["down", "up"] },
    key: { ...str(), pattern: /^(?:[^\p{C}]|Enter|Backspace|Tab|Escape|Arrow(?:Up|Down|Left|Right)|Delete|Home|End|PageUp|PageDown|Shift|Control|Alt|Meta)$/u.source },
    code: id, modifiers: { ...int, minimum: 0, maximum: 15 } }, ["code", "modifiers"]),
  strict({ type: { const: "text" }, text: { ...str("Committed Unicode text"), minLength: 1, pattern: /^[^\x00-\x08\x0b-\x1f\x7f\ud800-\udfff]+$/u.source } }),
  strict({ type: { const: "navigate" }, url: { ...str("HTTP(S) URL without credentials, within browser policy"), format: "uri", pattern: "^[Hh][Tt][Tt][Pp][Ss]?://" } }),
] };
export const SHAPES: Record<string, Shape> = {
  "GET /v1/projects/{project}/runs/{runId}/live/control": {
    errorShape: "LiveError",
    query: [{ name: "sessionId", description: "Omit to discover sessions", schema: id },
      { name: "generation", description: "Expected generation, only with sessionId", schema: counter },
      { name: "clientId", description: "Include for holder-only fields", schema: client }],
    response: { oneOf: [single, obj({ sessions: arr(control) }, ["sessions"])] },
  },
  "POST /v1/projects/{project}/runs/{runId}/live/control": {
    errorShape: "LiveError",
    body: { description: "16 KiB maximum. Idempotency-Key applies to take and release. Renew is a moving heartbeat and cannot replay. Read status and wait for a fresh frame after uncertainty.",
      "x-maxBytes": 16384, oneOf: [
        strict({ ...binding, action: { const: "take" }, acknowledged: { const: true } }),
        strict({ ...binding, action: { const: "renew" }, controlId: id }),
        strict({ ...binding, action: { const: "release" }, controlId: id, mode: { enum: ["handback", "discard"], default: "handback" } }, ["mode"]),
      ] }, response: single,
  },
  "POST /v1/projects/{project}/runs/{runId}/live/input": {
    errorShape: "LiveError",
    body: { ...strict({ ...binding, controlId: id, pageEpoch: counter, frameId: id, firstSeq: { ...counter, minimum: 1 },
      events: { ...arr(inputEvent), minItems: 1, maxItems: 32 } }), "x-maxBytes": 16384,
      description: "JPEG coordinates within contentRect. 16 KiB per request, 20 batches/s, one outstanding. Frame-bound input skips idempotency storage. Never replay uncertain input. Read status and wait for a fresh frame." },
    response: obj({ input: obj({ batchId: id, accepted: { ...int, minimum: 1, maximum: 32 }, status: { const: "queued" } }, ["batchId", "accepted", "status"]) }, ["input"]),
  },
  "DELETE /v1/projects/{project}/runs/{runId}": {
    noBody: "the run is in the path; one still going is stopped first",
    response: obj({ ok: bool, deleted: str("the run's id") }),
  },
  "POST /v1/projects/{project}/runs/{runId}/answer": {
    body: {
      ...obj({
        question: { ...str("the question's id"), minLength: 1 },
        answer: str("Recorded guidance, up to 4000 characters. Never include passwords or codes."),
        handback: { ...bool, description: "Use the fixed handback message instead of guidance. Only the holder can send this after release with mode handback." },
      }, ["question"]),
      anyOf: [
        { required: ["answer"], properties: { answer: { pattern: "\\S" } } },
        { required: ["handback"], properties: { handback: { const: true } } },
      ],
    },
    response: obj({ ok: bool, question: str(), answer: str(), by: str("who answered") }),
  },
  "POST /v1/projects/{project}/runs/{runId}/approve": {
    body: obj({
      decision: str('approve | reject — required, except that a payload alone means approve'),
      reason: str("why, on a reject"),
      note: str("kept with the decision"),
      at: { ...int, description: "one waiting agent's index in the run, from 0; omitted, the one waiting — with several, 400 listing them in waiting unless all is true (a pin before 2026-12-14: every one waiting)" },
      all: { type: "boolean", description: "true decides every agent waiting on a person at once; not with at, gate or payload" },
      gate: str("the gate to decide by its id: an approval gate's opening (sg-…, decides that opening only; 409 once it was answered or the agent has stopped there again), a budget gate (bg-…) an agent whose start its agent.before hooks hold (hg-…, always named, decided by a person), or a call a hook holds (q_…)"),
      raise: { type: "number", description: "with a budget gate's id: continue with this much more, in USD" },
      payload: { description: "releases an agent parked on wait: event with this (a string, or JSON that is stringified), at most 20000 characters; not with a reject" },
    }),
    response: obj({
      ok: bool,
      decision: str("approve | reject"),
      at: arr(int, "the indexes in the run (from 0) of the agents decided or released"),
    }),
  },
  "GET /v1/projects/{project}/runs/{runId}/archive": {
    query: [
      { name: "agent", description: "the agent whose outputs/ the file is in" },
      { name: "path", description: "the file, relative to that agent's archived outputs/" },
    ],
    media: {
      type: "application/octet-stream",
      description:
        "One file a run archived, served inline as what it is and never as a page: text, code, HTML and SVG as text/plain; JSON, CSV, PDF, images, webm/mp4 by type; anything else application/octet-stream. Range requests answer 206 (416 for a bad range).",
    },
  },
  "GET /v1/projects/{project}/runs/{runId}/files": {
    response: obj({
      runId: str(),
      files: arr(
        obj({
          agent: str("the agent whose outputs/ it was in"),
          path: str("relative to that agent's archived outputs/ — the name the agent wrote"),
          bytes: int,
          href: str("where /archive serves it, as the run page links it"),
        }),
        "every file the run archived, by agent then path; empty when it archived none",
      ),
      totalBytes: int,
      refused: arr(
        obj({
          agent: str(),
          path: str("relative to that agent's outputs/"),
          bytes: int,
          reason: str("file-cap | run-cap | name | count | unsafe"),
          limit: int,
        }),
        "files that were NOT kept (over the install's size limits for run outputs, or a name that cannot be stored), at most 100; empty when none",
      ),
      refusedCount: int,
    }),
  },
  "GET /v1/projects/{project}/runs/{runId}/live": {
    query: [
      { name: "sessionId", description: "Newest JPEG for this live session, or 204 if none. Can be combined with agent." },
      { name: "agent", description: "Newest matching JPEG for this agent, or 204 if none." },
      legacy,
      { name: "attempt", description: "Restrict discovery or JPEG lookup to this sandbox attempt." },
    ],
    response: {
      description: "Without agent and sessionId, discover held frames and live sessions. Either selector requests image/jpeg with x-live-url, x-live-at, x-live-ended and x-live-engine headers, optional x-live-version and x-live-fallback-reason, and session, generation, attempt, step and heartbeat headers for hosted sessions.",
      ...obj({
        sessions: arr(obj({ sessionId: str(), agent: str(), attempt: str(), generation: int, step: int, at: str("Lifecycle cursor, even without a picture") },
          ["sessionId", "agent", "attempt", "generation", "step", "at"])),
        browsers: { type: "object", additionalProperties: obj({ kind: str("browser.launch"), requestedEngine: str(), engine: str(), version: str(), fallbackReason: str() }), description: "Latest launch by agent when available" },
        agents: { type: "object", additionalProperties: str(), description: "Agent name to timestamp of the newest held JPEG" },
      }, ["agents", "sessions"]),
    },
  },
  "GET /v1/projects/{project}/sessions/{context}/messages": {
    query: [
      { name: "waiting", description: "1 or true: only those no turn has included yet" },
      { name: "limit", description: "the newest this many, at most 200 (default 100), shown oldest first" },
      { name: "with", description: "another conversation: the thread between the two, both ways, each with direction in | out (FOL-307)" },
      { name: "sent", description: "1 or true: what this conversation sent, each with the conversation it went to (context)" },
    ],
    response: obj({
      context: str(),
      with: str("the other conversation, with ?with="),
      sent: bool,
      messages: arr(SessionMessageShape),
    }),
  },
  "POST /v1/projects/{project}/sessions/{context}/messages": {
    body: obj(
      {
        text: str("the message, at most 4000 characters, trimmed"),
        from: str("the sender's own conversation, when sent from one (a context id)"),
        outside: { ...bool, description: "with from: what the sending client reports of its conversation — false only when it took in nothing from outside its owner's own files and sessions. Reported, not verified; left out, the message counts as outside and is never shown unasked (FOL-466)" },
      },
      ["text"],
    ),
    response: obj({
      ok: bool,
      message: SessionMessageShape,
      delivery: obj(
        {
          state: { type: "string", enum: ["waiting"], description: "waiting: stored for that session, not read yet. Once a turn has it, ?sent=1 shows it with run or usedAt" },
          for: { ...obj({ name: str("whose session it is"), you: { ...bool, description: "true when it is the caller's own" } }, ["name", "you"]), type: ["object", "null"], description: "whose yes it waits for; null: a conversation with no registered owner, read by whoever continues it" },
          until: str("unread, it is gone after this (ISO 8601)"),
        },
        ["state", "for", "until"],
      ),
    }),
  },
  // FOL-550: the project's shared coding agent.
  "GET /v1/projects/{project}/shared-agent": {
    query: [{ name: "limit", description: "the newest this many turns, 1–100, shown oldest first" }],
    response: SharedAgentShape,
  },
  "POST /v1/projects/{project}/shared-agent": {
    body: obj(
      {
        prompt: str("what the shared agent is to do this turn, at most 20 000 characters"),
        request: str("a request id: a retry with the same one answers the same turn"),
      },
      ["prompt"],
    ),
    status: "202",
    response: obj({
      ok: bool,
      replayed: bool,
      turn: str("the turn's id"),
      queued: { ...bool, description: "true: another turn runs, so this one waits and starts by itself when the turns before it end" },
      position: { type: ["integer", "null"], description: "its place among the waiting turns, 1 = next (queued only)" },
      runId: { type: ["string", "null"], description: "the run the turn is; null while it waits" },
      revision: { ...int, description: "the revision of the shared code it works on (for a waiting turn, the revision now: it starts on the code as it is then)" },
    }),
  },
  "POST /v1/projects/{project}/shared-agent/seen": {
    body: obj({ join: { ...bool, description: "true: this is the person entering the shared session; their first entry is their join, told to every member" } }),
    response: obj({
      ok: bool,
      joined: { ...bool, description: "true when this call was their join" },
      joinedAt: { type: ["string", "null"], description: "when they joined; null while they have only looked" },
      seenBefore: { type: ["string", "null"], description: "when they last looked before this call; null: never" },
    }),
  },
  "GET /v1/projects/{project}/shared-agent/revision": {
    media: {
      type: "application/gzip",
      description: "The shared code as a snapshot archive (.tar.gz); x-foldrun-revision and x-foldrun-snapshot name it. 404 before there is any code, 410 when it is no longer kept.",
    },
  },
  "POST /v1/projects/{project}/shared-agent/revision": {
    body: obj(
      {
        snapshot: str("a snapshot id from POST …/snapshots: the folder to publish"),
        base: { ...int, description: "the revision the folder was made from; refused (409, code stale) when the code moved since" },
        note: str("a line for the history"),
      },
      ["snapshot", "base"],
    ),
    response: obj({ ok: bool, published: bool, revision: int }),
  },
  "POST /v1/projects/{project}/shared-agent/stop": {
    body: obj({ turn: str("a waiting turn's id: take it back (its sender, or an admin) instead of stopping the running turn") }),
    response: obj({ ...sharedAgentProps, cancelled: str("the waiting turn taken back, with `turn`") }),
  },
  "GET /v1/projects/{project}/shared-agent/stream": {
    media: {
      type: "text/event-stream",
      description:
        "Server-sent events. `state` carries the body GET …/shared-agent answers (turns: the last 20, and waiting), first at once and again whenever any of it changes. `live` carries one line of the running turn: { turn, runId, seq, kind: text | tool | tool_end, text?, tool?, title?, ok?, display? } with `id: <turn>:<seq>` — only the agent's words and its tool calls (name, the title koder shows, the recorded display, and on tool_end whether it succeeded), never a tool's input or output, a platform note, a cost or a file. A reconnect with Last-Event-ID resumes after that line. A `: keepalive` comment every 15 s; after 30 minutes the stream closes and a client reconnects.",
    },
  },
  "GET /v1/projects/{project}/sessions": {
    query: [{ name: "limit", description: "at most this many, 1–200 (default 50)" }],
    response: obj({
      sessions: arr(
        obj({
          context: str("the conversation's id: what context names on a run, and what foldrun code --context takes"),
          name: { type: ["string", "null"], description: "what a person named it, else null" },
          turns: { ...int, description: "its turns that became runs" },
          turnsMore: { ...bool, description: "true when the count stopped at its cap: turns is a lower bound" },
          agent: { type: ["string", "null"] },
          lastAt: str(),
          lastStatus: str(),
          lastRun: str(),
          startedBy: { type: ["string", "null"] },
          lastSummary: { type: ["string", "null"] },
        }),
      ),
      registered: arr(
        obj({
          context: str("the session's id: where a message goes"),
          name: { type: ["string", "null"], description: "what a person named it, else null" },
          by: str("whose session it is"),
          mine: { ...bool, description: "true when it is the caller's own" },
          lastSeenAt: str("when it was last opened (ISO 8601)"),
        }, ["context", "name", "by", "mine", "lastSeenAt"]),
        "every koder session opened in the project, on a computer or in the cloud, the most recently opened first; empty without the platform's database",
      ),
    }),
  },
  "PATCH /v1/projects/{project}/sessions/{context}": {
    body: obj({ name: { type: ["string", "null"], description: "a few words, at most 80 characters; null takes the name away" } }, ["name"]),
    response: obj({ context: str(), name: { type: ["string", "null"] } }),
  },
  "GET /v1/projects/{project}/sessions/{context}/owner": {
    response: obj({ context: str(), registered: { ...bool, description: "whether the session has an owner" } }),
  },
  "POST /v1/projects/{project}/sessions/{context}/owner": {
    noBody: "the session is named in the path and its owner is the person signed in; nothing to choose",
    response: obj({ ok: bool, context: str(), created: { ...bool, description: "true when this call registered it; false when its owner only renewed it" } }),
  },
  // FOL-466: what a session's owner allowed, kept on the platform (messaging plan, designs 3 and 4).
  "GET /v1/projects/{project}/sessions/{context}/trust": {
    response: obj({ context: str(), grants: arr(TrustGrantShape, "the grants this session holds now, newest first") }),
  },
  "POST /v1/projects/{project}/sessions/{context}/trust": {
    body: obj(
      {
        with: str("another session of the project (a context id)"),
        direction: { type: "string", enum: ["in", "out", "both"], description: "in: this session takes its messages without asking; out: this session may write to it unasked (its cloud turn's session_send, and the answer sent back); both (the default)" },
      },
      ["with"],
    ),
    response: obj({ ok: bool, context: str(), grants: arr(TrustGrantShape) }),
  },
  "DELETE /v1/projects/{project}/sessions/{context}/trust": {
    query: [
      { name: "with", description: "the other session whose grant is revoked" },
      { name: "direction", description: "in | out | both (the default)" },
    ],
    response: obj({ ok: bool, context: str(), revoked: int, grants: arr(TrustGrantShape) }),
  },
  "POST /v1/projects/{project}/sessions/{context}/messages/take": {
    body: obj({
      ids: arr(str(), "the messages a turn on a person's own computer is to carry, 1–100 ids: held for it"),
      hold: str("the hold this route gave, to settle it"),
      outcome: { type: "string", enum: ["used", "freed"], description: "with hold: used (the turn reached the model) or freed (it did not)" },
    }),
    response: obj({
      taken: arr(SessionMessageShape),
      refused: arr(str()),
      hold: str("lt-…: settle it with {hold, outcome}; it lapses in 10 minutes"),
      used: { ...int, description: "with outcome used: how many were marked used" },
      freed: { ...int, description: "with outcome freed: how many wait again" },
    }),
  },
  "POST /v1/projects/{project}/runs/{runId}/message": {
    body: obj(
      {
        text: str("at most 4000 characters, trimmed"),
        at: { ...int, description: "the running agent's index in the run, from 0; this or agent is required when several agents run at once" },
        agent: str("the running agent's name (refused when two of that name run at once: say at)"),
      },
      ["text"],
    ),
    response: obj({
      ok: bool,
      at: { ...int, description: "the index in the run (from 0) of the agent it went to" },
      message: obj({ text: str(), by: { type: ["string", "null"] }, at: str() }),
    }),
  },
  "POST /v1/projects/{project}/runs/{runId}/promote": {
    body: obj({
      evalName: str("the eval file to write; default <target>-regressions"),
      caseName: str(),
      expect: arr(str(), "assertion lines in the eval syntax, e.g. contains: $34, judge: names the buyer — in place of the default judge line"),
      should: str("for a run that went wrong: what it should have done, the case's judge claim"),
    }),
    response: obj({
      ok: bool,
      file: str("the eval file written"),
      created: { ...bool, description: "false when the case was appended to an existing file" },
      caseName: str(),
    }),
  },
  "POST /v1/projects/{project}/runs/{runId}/stop": {
    noBody: "the run is in the path; stopping it destroys its sandbox",
    response: obj({ ok: bool, runId: str(), status: str("the run's status after the stop") }),
  },
  "GET /v1/projects/{project}/runs/{runId}/live/stream": {
    headers: [{ name: "Last-Event-ID", description: "Resume from a frame, refresh, end or suspend cursor." }],
    query: [legacy, { name: "attempt", description: "Filter by sandbox attempt" }, { name: "agent", description: "Filter pictures and control events by agent", schema: { ...str(), pattern: "^[A-Za-z0-9._-]{1,64}$" } },
      { name: "sessionId", description: "Filter pictures and control events by session", schema: id },
      { name: "clientId", description: "Include for holder acknowledgements", schema: client }],
    media: {
      type: "text/event-stream",
      description:
        "Server-sent events. Both filters apply together. `frame` carries {agent, at, url, engine, browser?, ended, digest, jpegDigest?, size, jpeg}. The optional browser.launch record describes the actual engine, version and any fallback. The digest identifies the picture and launch. Above 1.5 MB jpeg is null and jpegDigest identifies the JPEG bytes. Fetch by sessionId (agent only for unbound frames) and verify the first 16 hex digits of SHA-256 against jpegDigest. " +
        "`refresh` carries {agent, at, digest} without pixels. Session events add sessionId, generation and, when available, attempt, step and heartbeatAt. A matching capture adds pageEpoch, frameId, viewport {width,height} in CSS pixels and contentRect {x,y,width,height} in JPEG pixels. " +
        "`suspend` carries {agent, at, sessionId, generation, attempt, step, heartbeatAt}. Clear that session’s picture and rewind history on suspend or `end` {agent, at, url}. Frame and refresh ids are f~<sessionId-or-agent>~<digest>~<at>. End and suspend use e~ with the same fields and a zero digest when no picture remains. Last-Event-ID resumes from the newest picture only. An unknown generation can cause another suspend and frame. " +
        "`control` carries {agent, sessionId, generation, epoch, state}, optional ISO-8601 expiresAt and deadlineAt, and for the matching holder lastAck, nextSeq and outcome (pending, applied or outcome_unknown). " +
        "`done` carries {status} or {reason} (access or gone) and ends the stream. A finished run with no picture returns 204. Keepalives arrive every 15 seconds. Reconnect after 30 minutes.",
    },
  },
  "GET /v1/projects/{project}/runs/{runId}/stream": {
    query: [{ name: "delta", description: "1: after the first whole record, `delta` events carry only what changed; a reconnect with Last-Event-ID resumes from that cursor (FOL-158)" }],
    media: {
      type: "text/event-stream",
      description:
        "Server-sent events, each with an `id:` (the cursor: each step's event count): `run` carries the whole run record (JSON) each time it changes, first at once — or, with ?delta=1, after the first one `delta` carries what changed (the run's fields; steps by index with their new events and `from`). Both carry optional questions[].browser (sessionId, generation, deadlineAt) and event.browser details including browser.launch as in GET …/runs/{runId}; `done` carries { status, chargedUsd, estimatedUsd, settled } when the run is over (usually not settled yet — GET …/runs/{runId} has the charge once it is), and the stream ends. A `: keepalive` comment every 15 s; after 30 minutes the stream closes without `done` and a client reconnects.",
    },
  },
  "GET /v1/projects/{project}/socket": {
    noResponse:
      "no 2xx: a WebSocket handshake is answered 101 Switching Protocols (subprotocol foldrun.runs.v1; the frames are the `socket` channel of /v1/asyncapi.json), and a plain GET by a caller who may open it 426 Upgrade Required with { protocol, credential, ops, limits, asyncapi } beside the error",
  },
  "POST /v1/projects/{project}/runs/bulk": {
    body: obj(
      {
        action: str("stop | rerun | delete — delete needs project:manage (dry runs too): runIds alone erase those runs as DELETE …/runs/{runId} does (a live run stopped first); a filter (until, since, status, flow) erases finished runs only, 100 a call"),
        status: arr(str(), "only runs with one of these statuses; \"stopped\" also names a run a person stopped (stored as failed)"),
        flow: str("only this flow's runs"),
        since: str("ISO instant — runs that started at or after it"),
        until: str("ISO instant — runs that started at or before it"),
        runIds: arr(str()),
        from: { ...int, description: "rerun only: the step to start from, as the trace numbers them, from 1; refused on a delete" },
        dryRun: { ...bool, description: "answer with what would be touched, and touch nothing" },
      },
      ["action"],
    ),
    response: obj({
      ok: bool,
      dryRun: { ...bool, description: "present on a dry run" },
      action: str("stop | rerun | delete"),
      remaining: { ...int, description: "delete only: finished runs that still match after this call's share of 100 — ask again" },
      matched: {
        type: ["integer", "array"],
        items: str(),
        description: "how many runs matched (at most 100 — more is a 422, except for delete, which takes 100 and answers remaining); on a dry run, their ids, newest first",
      },
      succeeded: int,
      failed: int,
      runs: arr(obj({ runId: str(), ok: bool, newRunId: str("rerun: the new run"), error: str() }), "each run's outcome; absent on a dry run"),
    }),
  },
};
