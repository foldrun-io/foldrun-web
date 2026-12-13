// The run socket's contract (FOL-687, integrations plan I4c): one WebSocket
// per project where a program starts a run, follows its events, answers its
// questions and approves its gates — beside the REST routes and the SSE
// stream, never instead of them.
//
// This file is the one description of it: the door (server/run-socket.ts)
// enforces these numbers, the route at /v1/workspaces/{workspace}/socket
// answers a plain GET with them, and the AsyncAPI document
// (server/asyncapi.ts) and docs/api.md describe the same frames. No import
// beyond the language: the custom server (serve.mts) loads it outside Next.

/** The subprotocol a client asks for, and the only one the server answers. A
 *  breaking change to a frame is a new name (foldrun.runs.v2) served beside
 *  this one, never a change to it. */
export const SOCKET_PROTOCOL = "foldrun.runs.v1";

/**
 * A browser's WebSocket cannot set headers, so the credential may ride in the
 * subprotocol list instead: `foldrun.bearer.<base64url of the key or token>`,
 * beside SOCKET_PROTOCOL (Kubernetes does the same). Never the query string:
 * a URL is logged by every proxy on the way. The server never echoes it.
 */
export const BEARER_PROTOCOL_PREFIX = "foldrun.bearer.";

/** /v1/workspaces/{workspace}/socket — the one path the door answers. */
export const SOCKET_PATH = /^\/v1\/workspaces\/([^/]+)\/socket$/;

/** A workspace, flow, agent or run id as the door accepts it in a frame or
 *  the path: the store's own SAFE_ID (core store.ts), minus "." and "..". */
export const SOCKET_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
export const socketName = (s: unknown): s is string => typeof s === "string" && SOCKET_NAME.test(s) && s !== "." && s !== "..";
/** A flow's or an agent's name as the REST routes take it (core isOneSegment): one path segment — spaces and
 *  any script allowed, never `.`, `..`, a slash, a backslash, NUL or another control character; at most 255. */
export const routeName = (s: unknown): s is string =>
  typeof s === "string" && s.length >= 1 && s.length <= 255 && s !== "." && s !== ".." && !/[/\\\u0000-\u001f\u007f]/.test(s);

/** What one connection may do. The REST routes it calls keep their own rate
 *  limits, idempotency and audit on top: these only bound the socket. */
export const SOCKET_LIMITS = {
  /** The largest frame a client may send; past it the socket closes 1009. */
  maxMessageBytes: 1024 * 1024,
  /** Runs followed at once on one socket. */
  maxFollows: 16,
  /** Requests (start, answer, approve, …) waiting on their answer at once. */
  maxInFlight: 8,
  /** Frames a client may send per second, after a burst of `burst`. */
  framesPerSecond: 20,
  burst: 40,
  /** The server pings this often; a socket that has not answered the last ping is cut. */
  pingSeconds: 30,
  /** No frame from the client and nothing followed for this long: closed 4008. */
  idleSeconds: 15 * 60,
  /** The credential is asked again this often; a revoked one closes 4001, one that lost the project 4003. */
  recheckSeconds: 5 * 60,
  /** Sockets one credential may hold open on one server copy, and one copy in all. */
  perCredential: 20,
  perProcess: 2000,
  /** Bytes queued for a client before the door stops reading what it follows… */
  highWaterBytes: 1024 * 1024,
  /** …and how long it may stay that full before the socket is closed 4009. */
  slowConsumerSeconds: 60,
  /** Bytes queued for a client, at most, whatever is being sent (a reply too):
   *  a frame that would pass it closes the socket 4009 at once. Above the
   *  largest reply a route gives (16 MiB). */
  maxBufferedBytes: 32 * 1024 * 1024,
} as const;
export type SocketLimits = { -readonly [K in keyof typeof SOCKET_LIMITS]: number };

/** How a socket ends. 1000–1011 are RFC 6455's; 4000–4999 are this protocol's. */
export const SOCKET_CLOSE = {
  normal: 1000,
  /** The server copy is restarting (a deploy): reconnect, and follow again with `after`. */
  goingAway: 1001,
  /** A frame RFC 6455 does not allow. */
  protocolError: 1002,
  /** A binary frame: this protocol speaks JSON text only. */
  unsupportedData: 1003,
  /** Too many frames refused for the rate (SOCKET_LIMITS.framesPerSecond). */
  policyViolation: 1008,
  /** A frame over SOCKET_LIMITS.maxMessageBytes. */
  messageTooBig: 1009,
  internalError: 1011,
  /** The key or token is no longer good (revoked, expired). */
  unauthorized: 4001,
  /** The credential no longer reaches this project. */
  forbidden: 4003,
  /** Nothing sent and nothing followed for SOCKET_LIMITS.idleSeconds. */
  idle: 4008,
  /** The client did not read what it followed for SOCKET_LIMITS.slowConsumerSeconds. */
  slowConsumer: 4009,
} as const;

/** One request a client may send, and the REST route it is. `body` is that
 *  route's body, unchanged; the answer is that route's status and body. */
export const SOCKET_OPS = {
  start: { method: "POST", route: "/v1/workspaces/{workspace}/flows/{flow}/run or /v1/workspaces/{workspace}/agents/{agent}/run", about: "start a run of `flow` (or `agent`); followed at once unless `follow: false`" },
  get: { method: "GET", route: "/v1/workspaces/{workspace}/runs/{run}", about: "the run's record now" },
  follow: { method: "GET", route: "/v1/workspaces/{workspace}/runs/{run}/stream", about: "its events from now on (`after`: the last cursor you had; `delta: true` for deltas), until `done`" },
  unfollow: { method: null, route: null, about: "stop following `run`" },
  answer: { method: "POST", route: "/v1/workspaces/{workspace}/runs/{run}/answer", about: "answer a question the run's agent asked: body {question, answer}" },
  approve: { method: "POST", route: "/v1/workspaces/{workspace}/runs/{run}/approve", about: "release (or reject) a gate: body {decision, note?, reason?, at?, payload?}" },
  message: { method: "POST", route: "/v1/workspaces/{workspace}/runs/{run}/message", about: "say something to a running agent: body {text, at?, agent?}" },
  stop: { method: "POST", route: "/v1/workspaces/{workspace}/runs/{run}/stop", about: "stop the run" },
  ping: { method: null, route: null, about: "answered with `pong`" },
} as const;
export type SocketOp = keyof typeof SOCKET_OPS;
export const SOCKET_OP_NAMES = Object.keys(SOCKET_OPS) as SocketOp[];

/** The ops that change something, and so carry an `idempotencyKey` as the route's Idempotency-Key. */
export const SOCKET_WRITES: readonly SocketOp[] = ["start", "answer", "approve", "message", "stop"];

/** What the plain GET (no upgrade) answers, beside 426: how to open it. */
export function socketHowTo(): Record<string, unknown> {
  return {
    protocol: SOCKET_PROTOCOL,
    credential: `Authorization: Bearer <key or token>, or the subprotocol ${BEARER_PROTOCOL_PREFIX}<base64url of it> beside ${SOCKET_PROTOCOL}`,
    ops: SOCKET_OP_NAMES,
    limits: SOCKET_LIMITS,
    asyncapi: "/v1/asyncapi.json",
  };
}
