// The AsyncAPI 3.0 document served at /v1/asyncapi.json (FOL-683): every
// event foldrun sends, so a receiver is generated the way a REST client is
// generated from /v1/openapi.json.
//
// Two channels, one per kind of destination: a project's `notify:` url, and
// an organization's webhook subscription (POST /v1/webhooks). One message per
// event, from core's one list (webhook-events.ts); headers and bodies from
// server/webhook-spec.ts, which the OpenAPI document's `webhooks` reads too.
// The receiver is the server here: foldrun is the client that POSTs to it.
// tests/asyncapi.test.ts validates the document with the official parser.
//
// A third channel, `socket` (FOL-687): the run socket, a WebSocket a program
// opens on foldrun (server/run-socket-spec.ts). There foldrun is the server:
// it receives the client's frames and sends replies and events.

import { CURRENT_API_VERSION } from "./api-version.ts";
import { BEARER_PROTOCOL_PREFIX, SOCKET_CLOSE, SOCKET_LIMITS, SOCKET_OPS, SOCKET_PROTOCOL, SOCKET_WRITES } from "./run-socket-spec.ts";
import {
  eventsForSpec,
  headersSchema,
  noticeBodySchema,
  notifyHeaders,
  RECEIVER_RULE,
  runBodySchema,
  subscriptionHeaders,
  testBodySchema,
} from "./webhook-spec.ts";

type Json = Record<string, unknown>;

/** An AsyncAPI component name: letters, digits, `.`, `_`, `-`. */
const id = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

export function asyncapiDocument(origin?: string): Json {
  const events = eventsForSpec();
  const messages: Json = {};
  for (const kind of ["notify", "subscription"] as const) {
    for (const e of events) {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      // A run event may also come as a notice (a connection that needs
      // reconnecting is `failed`, with no run): either body (Codex review).
      const payload = e.body === "run" ? { anyOf: [ref(`${kind}RunBody`), ref("noticeBody")] } : ref(e.body === "notice" ? "noticeBody" : "testBody");
      messages[id(`${kind}.${e.name}`)] = {
        name: e.name,
        title: e.name,
        summary: e.about,
        contentType: "application/json",
        // The kind's headers, with X-Foldrun-Event fixed to this event: two
        // events that share a body are still two contracts (Codex review).
        headers: {
          allOf: [{ $ref: `#/components/schemas/${kind}Headers` }, { type: "object", properties: { "X-Foldrun-Event": { const: e.name } }, required: ["X-Foldrun-Event"] }],
        },
        payload,
        bindings: { http: { bindingVersion: "0.3.0" } },
      };
    }
  }
  const refs = (kind: string) => Object.fromEntries(events.map((e) => [id(e.name), { $ref: `#/components/messages/${id(`${kind}.${e.name}`)}` }]));
  const channelMessages = (kind: string) => Object.fromEntries(events.map((e) => [id(e.name), { $ref: `#/channels/${kind}/messages/${id(e.name)}` }]));
  const post = { http: { method: "POST", bindingVersion: "0.3.0" } };
  return {
    asyncapi: "3.0.0",
    id: "urn:foldrun:webhooks",
    info: {
      title: "foldrun webhooks",
      version: CURRENT_API_VERSION,
      description:
        "Every event foldrun POSTs out: to a project's `notify:` url (docs/notifications.md), and to an organization's webhook subscriptions " +
        "(`POST /v1/webhooks`). Each delivery has an id (`X-Foldrun-Delivery`, also `webhook-id`) that stays the same on every attempt and " +
        `redelivery: dedupe on it. ${RECEIVER_RULE()} Signed to the Standard Webhooks spec (https://www.standardwebhooks.com): a ` +
        "subscription always, with its own secret; a notify: webhook when it names a `signing_secret:`. Header names are written here in " +
        "their canonical case (`X-Foldrun-Event`); on the wire they arrive lower-cased, and HTTP compares them without case: map the names " +
        "case-insensitively before validating a header object against these schemas. The REST API is described at " +
        `${origin ?? ""}/v1/openapi.json. The run socket (channel \`socket\`) is the other way round: a WebSocket a program opens on foldrun, ` +
        "to start, follow, answer and approve runs over one connection.",
      externalDocs: { description: "Notifications", url: "https://docs.foldrun.io/notifications" },
    },
    defaultContentType: "application/json",
    servers: {
      receiver: {
        host: "{host}",
        protocol: "https",
        description: "Your receiver: the url in a project's notify:, or a subscription's url. foldrun is the client that POSTs to it.",
        variables: { host: { description: "your receiver's host", default: "receiver.example.com" } },
      },
      foldrun: {
        host: origin ? new URL(origin).host : "api.foldrun.io",
        // A self-hosted install on plain http serves the socket as ws.
        protocol: origin && new URL(origin).protocol === "http:" ? "ws" : "wss",
        description: `foldrun's API host, where a program opens the run socket. Subprotocol ${SOCKET_PROTOCOL}; the credential is an API key (or an OAuth app's access token where the REST API takes one), as Authorization: Bearer or the subprotocol ${BEARER_PROTOCOL_PREFIX}<base64url of it> — never in the URL.`,
        security: [{ $ref: "#/components/securitySchemes/bearer" }],
      },
    },
    channels: {
      notify: {
        address: null,
        title: "A project's notify: webhook",
        description: "The url a project's (or the organization's) AGENTS.md names in `notify:`, for the events its `events:` lists.",
        servers: [{ $ref: "#/servers/receiver" }],
        messages: refs("notify"),
      },
      subscription: {
        address: null,
        title: "An organization's webhook subscription",
        description:
          "The url of a subscription made with POST /v1/webhooks, for the events it lists (`*` for all but test; `asking` for an agent's questions), " +
          "from every project or the ones it names. The body is notify:'s, without approve and reject links.",
        servers: [{ $ref: "#/servers/receiver" }],
        messages: refs("subscription"),
      },
      socket: socketChannel(),
    },
    operations: {
      sendNotify: {
        action: "send",
        title: "foldrun POSTs a notify: event",
        channel: { $ref: "#/channels/notify" },
        messages: Object.values(channelMessages("notify")),
        bindings: post,
      },
      sendSubscription: {
        action: "send",
        title: "foldrun POSTs an event to a subscription",
        channel: { $ref: "#/channels/subscription" },
        messages: Object.values(channelMessages("subscription")),
        bindings: post,
      },
      ...socketOperations(),
    },
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", description: "A foldrun API key (the API keys page), or an OAuth app's access token where the REST API takes one." },
      },
      schemas: {
        notifyHeaders: headersSchema(notifyHeaders()),
        subscriptionHeaders: headersSchema(subscriptionHeaders()),
        notifyRunBody: runBodySchema({ links: true }),
        subscriptionRunBody: runBodySchema({ links: false }),
        noticeBody: noticeBodySchema(),
        testBody: testBodySchema(),
        ...socketSchemas(),
      },
      messages: { ...messages, ...socketMessages() },
    },
  };
}

// ---------------------------------------------------------------- the run socket

const CLIENT_FRAMES = Object.keys(SOCKET_OPS);
const SERVER_FRAMES = ["hello", "reply", "event", "end", "error", "pong"] as const;
const socketMessageId = (dir: "client" | "server", t: string) => `socket.${dir}.${t}`;

function socketChannel(): Json {
  const all = [...CLIENT_FRAMES.map((t) => socketMessageId("client", t)), ...SERVER_FRAMES.map((t) => socketMessageId("server", t))];
  return {
    address: "/v1/projects/{project}/socket",
    title: "The run socket",
    description:
      `One WebSocket per project (subprotocol ${SOCKET_PROTOCOL}, JSON text frames): start a run, follow its events, answer its questions, approve its gates. ` +
      "Every request frame is the REST route it names, with its body unchanged, and its reply carries that route's status and body; " +
      "the route's rate limits, Idempotency-Key and audit apply as they would to the HTTP call. A follow is the run's server-sent events, one `event` frame each. " +
      `The server pings every ${SOCKET_LIMITS.pingSeconds} s. Close codes: ${Object.entries(SOCKET_CLOSE).map(([k, v]) => `${v} ${k}`).join(", ")}. ` +
      "A plain GET (no upgrade) answers 426 to a caller who may open it.",
    servers: [{ $ref: "#/servers/foldrun" }],
    parameters: { project: { description: "the project" } },
    messages: Object.fromEntries(all.map((m) => [id(m), { $ref: `#/components/messages/${id(m)}` }])),
    bindings: {
      ws: {
        method: "GET",
        headers: {
          type: "object",
          properties: {
            "Sec-WebSocket-Protocol": { type: "string", description: `${SOCKET_PROTOCOL}, optionally with ${BEARER_PROTOCOL_PREFIX}<base64url of the key or token>` },
            Authorization: { type: "string", description: "Bearer <key or token>, where the client can set headers" },
            "Foldrun-Version": { type: "string", description: "the API version the replies' bodies follow (else the organization's pin)" },
          },
          required: ["Sec-WebSocket-Protocol"],
        },
        bindingVersion: "0.1.0",
      },
    },
  };
}

function socketOperations(): Json {
  const ref = (dir: "client" | "server", t: string) => ({ $ref: `#/channels/socket/messages/${id(socketMessageId(dir, t))}` });
  return {
    receiveSocketRequest: {
      action: "receive",
      title: "foldrun receives a client's request frame",
      channel: { $ref: "#/channels/socket" },
      messages: CLIENT_FRAMES.map((t) => ref("client", t)),
    },
    sendSocketFrame: {
      action: "send",
      title: "foldrun sends a reply, an event of a followed run, or the end of a follow",
      channel: { $ref: "#/channels/socket" },
      messages: SERVER_FRAMES.map((t) => ref("server", t)),
    },
  };
}

function socketSchemas(): Json {
  const name = { type: "string", pattern: "^[A-Za-z0-9_.-]{1,128}$" };
  // A flow or agent: one path segment as the REST routes take it (spaces and any script; no slash, backslash or control character).
  const routeNameSchema = { type: "string", minLength: 1, maxLength: 255, pattern: "^[^/\\\\\\u0000-\\u001f\\u007f]+$", not: { enum: [".", ".."] } };
  const frameId = { type: "string", minLength: 1, maxLength: 128, description: "yours, echoed on the reply" };
  const route = { type: "object", description: "the REST route's body, unchanged", additionalProperties: true };
  const idem = { type: "string", minLength: 1, maxLength: 255, description: "sent as the route's Idempotency-Key" };
  const client: Record<string, Json> = {};
  for (const [t, op] of Object.entries(SOCKET_OPS)) {
    const props: Json = { type: { const: t }, id: frameId };
    const required = ["type"];
    if (t === "start") Object.assign(props, { flow: routeNameSchema, agent: routeNameSchema, body: route, follow: { type: "boolean", default: true }, delta: { type: "boolean" } });
    else if (t !== "ping") {
      Object.assign(props, { run: name });
      required.push("run");
    }
    if (t === "follow") Object.assign(props, { after: { type: "string", description: "the last cursor you had" }, delta: { type: "boolean" } });
    if (["answer", "approve", "message", "stop"].includes(t)) props.body = route;
    if ((SOCKET_WRITES as readonly string[]).includes(t)) props.idempotencyKey = idem;
    client[id(socketMessageId("client", t))] = {
      type: "object",
      description: `${op.about}${op.route ? ` — ${op.method} ${op.route}` : ""}`,
      properties: props,
      required,
      ...(t === "start" ? { oneOf: [{ required: ["flow"] }, { required: ["agent"] }] } : {}),
    };
  }
  const errorObj = { type: "object", properties: { type: { type: "string" }, message: { type: "string" } }, required: ["type", "message"] };
  return {
    ...client,
    [id(socketMessageId("server", "hello"))]: {
      type: "object",
      description: "the first frame: the protocol, the project and this socket's limits",
      properties: { type: { const: "hello" }, protocol: { const: SOCKET_PROTOCOL }, workspace: { type: "string" }, ops: { type: "array", items: { type: "string" } }, limits: { type: "object" } },
      required: ["type", "protocol", "workspace", "limits"],
    },
    [id(socketMessageId("server", "reply"))]: {
      type: "object",
      description: "the answer to one request frame: the route's HTTP status and body (in the caller's API version), and the headers that matter (Retry-After, rate limits, a replayed Idempotency-Key)",
      properties: { type: { const: "reply" }, id: { type: "string", description: "the request's id; a start's follow answers under the start's" }, op: { type: "string" }, run: { type: "string", description: "on every answer to a follow (op follow): the run it is about" }, status: { type: "integer" }, body: {}, headers: { type: "object", additionalProperties: { type: "string" } } },
      required: ["type", "op", "status"],
    },
    [id(socketMessageId("server", "event"))]: {
      type: "object",
      description: "one server-sent event of a followed run: `run` (the whole record), `delta` (with delta: true), `done` (its end and its money); cursor is the event's id, to follow again from with `after`",
      properties: { type: { const: "event" }, run: { type: "string" }, event: { type: "string", enum: ["run", "delta", "done"] }, cursor: { type: "string" }, data: {} },
      required: ["type", "run", "event", "data"],
    },
    [id(socketMessageId("server", "end"))]: {
      type: "object",
      description: "a follow ended: done (the run finished), unfollowed, refused (the stream route said no on a reopen: status and body), lost (the stream could not be reopened — follow again with `after`)",
      properties: { type: { const: "end" }, run: { type: "string" }, reason: { type: "string", enum: ["done", "unfollowed", "refused", "lost"] }, cursor: { type: "string" }, status: { type: "integer" }, body: {} },
      required: ["type", "run", "reason"],
    },
    [id(socketMessageId("server", "error"))]: {
      type: "object",
      description: "a frame the protocol refused before any route was called (not JSON, an unknown type, a bad name, over a limit); the socket stays open",
      properties: { type: { const: "error" }, id: { type: "string" }, op: { type: "string", description: "follow, when a follow (a start's own too) was refused for a limit" }, run: { type: "string", description: "the run, when the refusal is about following one" }, error: errorObj },
      required: ["type", "error"],
    },
    [id(socketMessageId("server", "pong"))]: {
      type: "object",
      description: "the answer to ping",
      properties: { type: { const: "pong" }, id: { type: "string" } },
      required: ["type"],
    },
  };
}

function socketMessages(): Json {
  const out: Json = {};
  for (const t of CLIENT_FRAMES) {
    const k = id(socketMessageId("client", t));
    out[k] = { name: t, title: `client: ${t}`, summary: SOCKET_OPS[t as keyof typeof SOCKET_OPS].about, contentType: "application/json", payload: { $ref: `#/components/schemas/${k}` } };
  }
  for (const t of SERVER_FRAMES) {
    const k = id(socketMessageId("server", t));
    out[k] = { name: t, title: `server: ${t}`, contentType: "application/json", payload: { $ref: `#/components/schemas/${k}` } };
  }
  return out;
}
