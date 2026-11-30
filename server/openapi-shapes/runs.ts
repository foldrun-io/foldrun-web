// OpenAPI request/response schemas: /v1/workspaces/{workspace}/runs*.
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
  fromPlace: { type: "string", enum: ["local", "cloud"], description: "where the sender ran, as the platform recorded it (FOL-461); absent when not known" },
  outside: { ...bool, description: "the sender had read content from outside, or did not say (unknown is outside)" },
  auto: { ...bool, description: "may come in without asking: both grants, nothing read from outside, a receiver that keeps the rules" },
  sameOwner: { ...bool, description: "sent by another session of this session's own owner; what another person's session wrote is outside content to the one that reads it" },
});

const SessionInfoShape = obj({
  context: str(),
  registered: bool,
  legacy: { ...bool, description: "used before sessions had owners: never anyone's" },
  reg: str("this registration's own id, never reused: what a person's yes to a grant names (`reg`, `otherReg` on …/trust)"),
  owner: str("whose it is, by name"),
  mine: bool,
  place: { type: "string", enum: ["local", "cloud"] },
  live: { ...bool, description: "a heartbeat in the last 30 seconds" },
  seenAt: str(),
  createdAt: str(),
  enforces: { ...bool, description: "to its owner: its client asks before acting on a message that is not trusted" },
  trust: arr(obj({ other: str(), direction: { type: "string", enum: ["in", "out"] }, grantedAt: str() }), "to its owner: its grants"),
});

export const SHAPES: Record<string, Shape> = {
  "DELETE /v1/workspaces/{workspace}/runs/{runId}": {
    noBody: "the run is in the path; one still going is stopped first",
    response: obj({ ok: bool, deleted: str("the run's id") }),
  },
  "POST /v1/workspaces/{workspace}/runs/{runId}/answer": {
    body: obj(
      {
        question: str("the question's id"),
        answer: str("at most 4000 characters, trimmed"),
      },
      ["question", "answer"],
    ),
    response: obj({ ok: bool, question: str(), answer: str(), by: str("who answered") }),
  },
  "POST /v1/workspaces/{workspace}/runs/{runId}/approve": {
    body: obj({
      decision: str('approve | reject — required, except that a payload alone means approve'),
      reason: str("why, on a reject"),
      note: str("kept with the decision"),
      step: { ...int, description: "one step's index in the run's steps, from 0; omitted, every step waiting" },
      payload: { description: "releases a step parked on wait: event with this (a string, or JSON that is stringified), at most 20000 characters; not with a reject" },
    }),
    response: obj({
      ok: bool,
      decision: str("approve | reject"),
      steps: arr(int, "the indexes of the steps decided or released"),
    }),
  },
  "GET /v1/workspaces/{workspace}/runs/{runId}/archive": {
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
  "GET /v1/workspaces/{workspace}/runs/{runId}/files": {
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
  "GET /v1/workspaces/{workspace}/runs/{runId}/live": {
    query: [
      {
        name: "agent",
        description:
          "one agent's newest browser frame as image/jpeg (headers x-live-url, x-live-at, x-live-ended, x-live-engine), or 204 when there is none; omitted, the JSON below",
      },
    ],
    response: obj({
      agents: { type: "object", additionalProperties: { type: "string" }, description: "agent → when its last frame arrived" },
    }),
  },
  "GET /v1/workspaces/{workspace}/sessions/{context}/messages": {
    query: [
      { name: "waiting", description: "1 or true: only those no turn has included yet" },
      { name: "limit", description: "the newest this many, at most 200 (default 100), shown oldest first" },
      { name: "with", description: "another conversation: the thread between the two, both ways, each with direction in | out (FOL-307)" },
      { name: "sent", description: "1 or true: what this conversation sent, each with the conversation it went to (context)" },
    ],
    response: obj({
      context: str(),
      owner: str("a registered session's owner, by name"),
      registered: bool,
      with: str("the other conversation, with ?with="),
      sent: bool,
      messages: arr(SessionMessageShape),
    }),
  },
  "POST /v1/workspaces/{workspace}/sessions/{context}/messages": {
    body: obj(
      {
        text: str("the message, at most 4000 characters, trimmed"),
        from: { oneOf: [str(), obj({ context: str(), auto: { type: "boolean", enum: [true] } }, ["context", "auto"])], description: "the sender's own conversation, when sent from one (a context id); the caller's when it is registered. `{context, auto: true}` for a send nobody asked for (an answer going back by itself): refused with 409 unless the sender's owner lets it write here unasked, at the moment it is stored (FOL-461)" },
        outside: { ...bool, description: "false only when the sender read nothing from outside; absent counts as true" },
      },
      ["text"],
    ),
    response: obj({ ok: bool, message: SessionMessageShape }),
  },
  "GET /v1/workspaces/{workspace}/sessions": {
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
          owner: { type: ["string", "null"], description: "whose it is, by name; null for one from before owners" },
          mine: bool,
          place: { type: ["string", "null"], enum: ["local", "cloud", null], description: "where it runs" },
          live: bool,
          seenAt: { type: ["string", "null"] },
          legacy: bool,
        }),
      ),
    }),
  },
  "PATCH /v1/workspaces/{workspace}/sessions/{context}": {
    body: obj({ name: { type: ["string", "null"], description: "a few words, at most 80 characters; null takes the name away" } }, ["name"]),
    response: obj({ context: str(), name: { type: ["string", "null"] } }),
  },
  "GET /v1/workspaces/{workspace}/sessions/{context}": { response: SessionInfoShape },
  "PUT /v1/workspaces/{workspace}/sessions/{context}": {
    body: obj(
      {
        client: str("this client's own id, 8–64 letters, digits, - or _"),
        place: { type: "string", enum: ["local", "cloud"], description: "local; cloud is the platform's to say (403)" },
        enforces: { ...bool, description: "the client asks before acting on a message that is not trusted" },
      },
      ["client", "place"],
    ),
    response: obj({ context: str(), reg: str(), owner: str(), place: str(), enforces: bool, created: bool }),
  },
  "POST /v1/workspaces/{workspace}/sessions/{context}/trust": {
    body: obj(
      {
        other: str("another session of the project"),
        direction: { type: "string", enum: ["in", "out"], description: "in: take its messages without asking; out: write to it without asking" },
        on: { ...bool, description: "true gives the grant, false takes it back" },
        reg: str("this session's registration, as GET …/sessions/<id> gave it: what the person confirmed (409 when it changed since)"),
        otherReg: str("the other session's registration, as GET gave it — needed to give a grant"),
      },
      ["other", "direction", "on", "reg"],
    ),
    response: obj({
      context: str(),
      other: str(),
      otherOwner: str(),
      direction: str(),
      on: bool,
      trust: arr(obj({ other: str(), direction: str(), grantedAt: str() })),
    }),
  },
  "POST /v1/workspaces/{workspace}/sessions/{context}/messages/take": {
    body: obj({
      ids: arr(str(), "the messages a turn on a person's own computer is to carry, 1–100 ids: held for it"),
      trusted: arr(str(), "of ids, those in only because this session trusts their sender (no person said yes): held only while that still holds, checked in the hold itself (FOL-461)"),
      hold: str("the hold this route gave, to settle it"),
      outcome: { type: "string", enum: ["used", "freed"], description: "with hold: used (the turn reached the model) or freed (it did not)" },
    }),
    response: obj({
      taken: arr(SessionMessageShape),
      refused: arr(str()),
      untrusted: arr(str(), "of trusted, those no longer from a session this one trusts: not held, they wait to be asked about"),
      hold: str("lt-…: settle it with {hold, outcome}; it lapses in 10 minutes"),
      used: { ...int, description: "with outcome used: how many were marked used" },
      freed: { ...int, description: "with outcome freed: how many wait again" },
    }),
  },
  "POST /v1/workspaces/{workspace}/runs/{runId}/message": {
    body: obj(
      {
        text: str("at most 4000 characters, trimmed"),
        step: { type: ["integer", "string"], description: "the running step's index in the run's steps; required when several steps run at once" },
      },
      ["text"],
    ),
    response: obj({
      ok: bool,
      step: { ...int, description: "the step it went to" },
      message: obj({ text: str(), by: { type: ["string", "null"] }, at: str() }),
    }),
  },
  "POST /v1/workspaces/{workspace}/runs/{runId}/promote": {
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
  "POST /v1/workspaces/{workspace}/runs/{runId}/stop": {
    noBody: "the run is in the path; stopping it destroys its sandbox",
    response: obj({ ok: bool, runId: str(), status: str("the run's status after the stop") }),
  },
  "GET /v1/workspaces/{workspace}/runs/{runId}/stream": {
    query: [{ name: "delta", description: "1: after the first whole record, `delta` events carry only what changed; a reconnect with Last-Event-ID resumes from that cursor (FOL-158)" }],
    media: {
      type: "text/event-stream",
      description:
        "Server-sent events, each with an `id:` (the cursor: each step's event count): `run` carries the whole run record (JSON) each time it changes, first at once — or, with ?delta=1, after the first one `delta` carries what changed (the run's fields; steps by index with their new events and `from`); `done` carries { status, chargedUsd, estimatedUsd, settled } when the run is over (usually not settled yet — GET …/runs/{runId} has the charge once it is), and the stream ends. A `: keepalive` comment every 15 s; after 30 minutes the stream closes without `done` and a client reconnects.",
    },
  },
  "POST /v1/workspaces/{workspace}/runs/bulk": {
    body: obj(
      {
        action: str("stop | rerun | delete — delete needs workspace:manage (dry runs too): runIds alone erase those runs as DELETE …/runs/{runId} does (a live run stopped first); a filter (until, since, status, flow) erases finished runs only, 100 a call"),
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
