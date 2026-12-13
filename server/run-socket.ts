// The run socket (FOL-687, integrations plan I4c): a WebSocket door into
// foldrun. One connection per project where a program starts a run, follows
// its events, answers its questions and approves its gates.
//
// A protocol layer and nothing more. Every frame a client sends becomes a
// request to the REST route that already does it, sent to this same server
// over loopback with the caller's own credential and the forwarding headers
// the handshake came with: auth, scope, the rate gate, Idempotency-Key, audit
// and the answer's shape are the routes', never re-implemented here. A follow
// is the run's SSE stream (…/runs/<id>/stream), re-framed as JSON.
//
// The handshake is authenticated before the upgrade: the credential (a key or
// an OAuth access token, `Authorization: Bearer`, `x-api-key`, or the
// subprotocol `foldrun.bearer.<base64url>`) is put to GET …/socket, whose 426
// means "this caller may open it"; anything else is answered as that route
// answered, and no socket opens. Never a cookie: a browser page on another
// site cannot open it with a signed-in person's session (cross-site WebSocket
// hijacking), because the door drops the Cookie header on every call.
//
// Plain Node and `ws`, no `@/` import: serve.mts loads this outside Next's
// bundle. The numbers are run-socket-spec.ts's.

import http from "node:http";
import crypto from "node:crypto";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import {
  BEARER_PROTOCOL_PREFIX,
  SOCKET_CLOSE,
  SOCKET_LIMITS,
  SOCKET_OPS,
  SOCKET_PATH,
  SOCKET_PROTOCOL,
  SOCKET_WRITES,
  socketName,
  routeName,
  type SocketLimits,
  type SocketOp,
} from "./run-socket-spec.ts";
import { DOOR_MARK_HEADER, socketDoorMark } from "./door-mark.ts";

/** Headers of the handshake passed on to every route call: who the caller
 *  is to the rate gate and the API host's rules, as nginx sent them. Not the
 *  cookie, not the tab headers (x-foldrun-account/as), nothing else. */
const FORWARDED = [
  "host",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-real-ip",
  "cf-connecting-ip",
  "cf-ipcountry",
  "x-foldrun-edge",
  "user-agent",
  "foldrun-version",
  "accept-language",
];

/** Response headers worth handing a client in a reply frame. */
const REPLY_HEADERS = ["retry-after", "idempotent-replayed", "idempotency-replayed", "foldrun-version", "deprecation", "sunset", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "x-request-id"];

/** A route's answer read into a frame is bounded: a run record is the largest. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024;
/** One SSE frame from the stream (a whole run record) is bounded the same way. */
const MAX_EVENT_BYTES = 16 * 1024 * 1024;
/** Follow requests that may wait on one opening stream. */
const MAX_PENDING_FOLLOWS = 16;
/** A stream that sends nothing (not even its 15 s keepalive) for this long is taken as lost — an open that never answers too. */
const STREAM_SILENCE_MS = 60_000;
/** How long one route call may take before the client is told 504. */
const CALL_TIMEOUT_MS = 120_000;
/** A follow whose stream ends without `done` is reopened this many times in a row before it gives up. */
const FOLLOW_RETRIES = 5;

export interface Upstream {
  host: string;
  port: number;
}

export interface DoorOptions {
  /** This server, as the door reaches its routes. */
  upstream: Upstream | (() => Upstream);
  limits?: Partial<SocketLimits>;
}

export interface RouteAnswer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

type Json = Record<string, unknown>;

/** RFC 6455 handshake failures are plain HTTP on the raw socket. */
function refuseHandshake(socket: Duplex, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (socket.destroyed) return;
  const text = typeof body === "string" ? JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: body } }) : JSON.stringify(body ?? {});
  const reason = http.STATUS_CODES[status] ?? "Error";
  const lines = [
    `HTTP/1.1 ${status} ${reason}`,
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(text)}`,
    "Cache-Control: no-store",
    "Connection: close",
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v.replace(/[\r\n]/g, " ")}`),
  ];
  socket.end(`${lines.join("\r\n")}\r\n\r\n${text}`);
}

/** The bearer the caller presented, from whichever of the three places, or why not. */
export function credentialOf(headers: http.IncomingHttpHeaders): { token: string } | { refused: number; message: string } {
  const found: string[] = [];
  const authz = typeof headers.authorization === "string" ? headers.authorization.trim() : "";
  if (authz) {
    const m = /^bearer\s+(\S+)$/i.exec(authz);
    if (!m) return { refused: 401, message: "Authorization must be `Bearer <key or token>`" };
    found.push(m[1]);
  }
  const x = typeof headers["x-api-key"] === "string" ? headers["x-api-key"].trim() : "";
  if (x) found.push(x);
  for (const p of protocolsOf(headers)) {
    if (!p.startsWith(BEARER_PROTOCOL_PREFIX)) continue;
    const raw = p.slice(BEARER_PROTOCOL_PREFIX.length);
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) return { refused: 401, message: `the ${BEARER_PROTOCOL_PREFIX} subprotocol carries base64url (no padding)` };
    const token = Buffer.from(raw, "base64url").toString("utf8");
    if (!token || /[\s\u0000-\u001f]/.test(token)) return { refused: 401, message: `the ${BEARER_PROTOCOL_PREFIX} subprotocol does not decode to a key or token` };
    found.push(token);
  }
  if (found.length === 0) return { refused: 401, message: `sign in: send Authorization: Bearer <key or token>, or the subprotocol ${BEARER_PROTOCOL_PREFIX}<base64url of it> beside ${SOCKET_PROTOCOL}` };
  if (new Set(found).size > 1) return { refused: 400, message: "send the credential once, or the same one in each place" };
  return { token: found[0] };
}

export function protocolsOf(headers: http.IncomingHttpHeaders): string[] {
  const raw = headers["sec-websocket-protocol"];
  const v = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

/** The raw path as the API host's guard reads it: no dot segment, no encoded separator, dot or NUL. */
function rawPathRefusal(url: string): string | null {
  const p = url.split("?")[0];
  if (/(^|\/)\.\.?(\/|$)|%2[eEfF]|%5[cC]|%00/.test(p)) return "a path segment may not be . or .., nor hold an encoded separator, dot or NUL";
  return null;
}

/** One request to this server's own route, on behalf of the socket's caller. */
export function callRoute(
  upstream: Upstream,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
  signal?: AbortSignal,
): Promise<RouteAnswer> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const h: Record<string, string> = { ...headers, accept: "application/json" };
    if (payload) {
      h["content-type"] = "application/json";
      h["content-length"] = String(payload.length);
    }
    const req = http.request({ host: upstream.host, port: upstream.port, method, path, headers: h, signal, timeout: CALL_TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_REPLY_BYTES) {
          res.destroy();
          reject(Object.assign(new Error("the answer is too large for the socket — read it with GET"), { status: 502 }));
          return;
        }
        chunks.push(c);
      });
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed: unknown = text;
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
        } else parsed = null;
        resolve({ status: res.statusCode ?? 502, headers: res.headers, body: parsed });
      });
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("the route took too long to answer"), { status: 504 })));
    req.on("error", reject);
    req.end(payload);
  });
}

/** The parts of an SSE frame (WHATWG): every `data:` line joined with "\n". */
export function sseFrameFields(frame: string): { event: string; data: string; id: string | null } {
  let event = "message";
  let id: string | null = null;
  const data: string[] = [];
  for (const raw of frame.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    else if (field === "id") id = value;
  }
  return { event, data: data.join("\n"), id };
}

interface Follow {
  run: string;
  delta: boolean;
  cursor: string | null;
  req: http.ClientRequest | null;
  res: http.IncomingMessage | null;
  ended: boolean;
  failures: number;
  retry: ReturnType<typeof setTimeout> | null;
  /** Its stream has opened once: until then, follow requests for the run wait in `pending`. */
  opened: boolean;
  /** Ids of the follow requests (the first, and any asked again while it opens) not yet answered. */
  pending: (string | undefined)[];
}

export interface RunSocketDoor {
  /** True when the request was this door's (answered or upgraded); false leaves it to the caller. */
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** Close every socket (a restart: 1001), and refuse new ones. */
  closeAll(code?: number, reason?: string): void;
  stats(): { sockets: number; credentials: number };
}

/** The answer's headers a client acts on, as `{ headers }`, or nothing. */
function replyHeaders(a: RouteAnswer): { headers?: Record<string, string> } {
  const headers: Record<string, string> = {};
  for (const h of REPLY_HEADERS) {
    const v = a.headers[h];
    if (typeof v === "string") headers[h] = v;
  }
  return Object.keys(headers).length ? { headers } : {};
}

export function createRunSocketDoor(opts: DoorOptions): RunSocketDoor {
  const limits: SocketLimits = { ...SOCKET_LIMITS, ...opts.limits };
  const upstream = () => (typeof opts.upstream === "function" ? opts.upstream() : opts.upstream);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: limits.maxMessageBytes,
    perMessageDeflate: false,
    clientTracking: false,
    // Only ours is ever chosen; the bearer subprotocol is never echoed.
    handleProtocols: (protocols) => (protocols.has(SOCKET_PROTOCOL) ? SOCKET_PROTOCOL : false),
  });
  const perCredential = new Map<string, number>();
  const live = new Set<Connection>();
  let reserved = 0;
  let closing = false;

  const reserve = (key: string): boolean => {
    if (reserved >= limits.perProcess) return false;
    const n = perCredential.get(key) ?? 0;
    if (n >= limits.perCredential) return false;
    perCredential.set(key, n + 1);
    reserved++;
    return true;
  };
  const release = (key: string) => {
    const n = (perCredential.get(key) ?? 1) - 1;
    if (n <= 0) perCredential.delete(key);
    else perCredential.set(key, n);
    reserved = Math.max(0, reserved - 1);
  };

  class Connection {
    ws: WebSocket;
    workspace: string;
    headers: Record<string, string>;
    key: string;
    follows = new Map<string, Follow>();
    inFlight = 0;
    tokens: number;
    refusedInRow = 0;
    lastFrame = Date.now();
    alive = true;
    pausedSince: number | null = null;
    timers: ReturnType<typeof setInterval>[] = [];
    controllers = new Set<AbortController>();
    closed = false;
    rechecking = false;
    released = false;
    drainTimer: ReturnType<typeof setInterval> | null = null;

    constructor(ws: WebSocket, workspace: string, headers: Record<string, string>, key: string) {
      this.ws = ws;
      this.workspace = workspace;
      this.headers = headers;
      this.key = key;
      this.tokens = limits.burst;
      ws.on("message", (data, isBinary) => this.onMessage(data as Buffer, isBinary));
      ws.on("pong", () => {
        this.alive = true;
      });
      // The slot is given back only when the transport is gone: a closing
      // socket still holds its buffers through the close handshake.
      ws.on("close", () => {
        this.cleanup();
        this.release();
      });
      ws.on("error", () => this.cleanup());
      this.timers.push(setInterval(() => this.beat(), limits.pingSeconds * 1000));
      this.timers.push(setInterval(() => void this.recheck(), limits.recheckSeconds * 1000));
      this.timers.push(setInterval(() => this.refill(), 1000 / Math.max(1, limits.framesPerSecond)));
      this.send({ type: "hello", protocol: SOCKET_PROTOCOL, workspace, ops: Object.keys(SOCKET_OPS), limits });
    }

    path(rest: string): string {
      return `/v1/workspaces/${encodeURIComponent(this.workspace)}${rest}`;
    }

    send(frame: Json): void {
      if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
      const text = JSON.stringify(frame);
      // A hard ceiling on what waits for the client, replies included: pausing
      // the streams alone would not stop `get` answers piling up.
      if (this.ws.bufferedAmount + Buffer.byteLength(text) > limits.maxBufferedBytes) {
        this.close(SOCKET_CLOSE.slowConsumer, "the client is not reading what it is sent");
        return;
      }
      this.ws.send(text);
      this.watchBuffer();
    }

    close(code: number, reason: string): void {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close(code, reason);
      this.cleanup();
    }

    /** Stop all work for this socket at once (its slot is released on the transport's close). */
    cleanup(): void {
      if (this.closed) return;
      this.closed = true;
      for (const t of this.timers) clearInterval(t);
      if (this.drainTimer) clearInterval(this.drainTimer);
      this.drainTimer = null;
      for (const f of [...this.follows.values()]) this.endFollow(f, null);
      for (const c of this.controllers) c.abort();
      live.delete(this);
    }

    release(): void {
      if (this.released) return;
      this.released = true;
      release(this.key);
    }

    refill(): void {
      this.tokens = Math.min(limits.burst, this.tokens + 1);
    }

    beat(): void {
      if (!this.alive) {
        this.ws.terminate();
        this.cleanup();
        return;
      }
      this.alive = false;
      try {
        this.ws.ping();
      } catch {
        // closing already
      }
      if (this.follows.size === 0 && this.inFlight === 0 && Date.now() - this.lastFrame > limits.idleSeconds * 1000) {
        this.close(SOCKET_CLOSE.idle, "idle: nothing sent and nothing followed");
      }
    }

    /** The credential, asked again: a key revoked mid-socket does not keep it. */
    async recheck(): Promise<void> {
      if (this.closed || this.rechecking) return;
      this.rechecking = true;
      try {
        const a = await this.call("GET", this.path("/socket"));
        if (a.status === 401) this.close(SOCKET_CLOSE.unauthorized, "the key or token is no longer good");
        else if (a.status === 403 || a.status === 404) this.close(SOCKET_CLOSE.forbidden, "this credential no longer reaches the project");
      } catch {
        // the server is busy or restarting: the next check decides
      } finally {
        this.rechecking = false;
      }
    }

    /** Backpressure: stop reading what is followed while the client is behind. */
    watchBuffer(): void {
      if (this.ws.bufferedAmount <= limits.highWaterBytes) return;
      if (this.pausedSince !== null || this.closed) return;
      this.pausedSince = Date.now();
      for (const f of this.follows.values()) f.res?.pause();
      const stopDrain = () => {
        if (this.drainTimer) clearInterval(this.drainTimer);
        this.drainTimer = null;
      };
      this.drainTimer = setInterval(() => {
        if (this.closed) return stopDrain();
        if (this.ws.bufferedAmount <= limits.highWaterBytes / 4) {
          stopDrain();
          this.pausedSince = null;
          for (const f of this.follows.values()) f.res?.resume();
          return;
        }
        if (Date.now() - (this.pausedSince ?? Date.now()) > limits.slowConsumerSeconds * 1000) {
          stopDrain();
          this.close(SOCKET_CLOSE.slowConsumer, "the client did not read what it follows");
        }
      }, 100);
    }

    async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<RouteAnswer> {
      const c = new AbortController();
      this.controllers.add(c);
      try {
        // The door mark last, so no header of the caller's stands in for it (a run.before hook reads door: socket).
        return await callRoute(upstream(), method, path, { ...this.headers, ...extra, [DOOR_MARK_HEADER]: socketDoorMark() }, body, c.signal);
      } finally {
        this.controllers.delete(c);
      }
    }

    error(id: unknown, type: string, message: string, extra: Json = {}): void {
      this.send({ type: "error", ...(typeof id === "string" ? { id } : {}), error: { type, message }, ...extra });
    }

    onMessage(data: Buffer, isBinary: boolean): void {
      if (this.closed) return;
      if (isBinary) return this.close(SOCKET_CLOSE.unsupportedData, "this protocol speaks JSON text frames only");
      this.lastFrame = Date.now();
      if (this.tokens < 1) {
        if (++this.refusedInRow >= limits.burst) return this.close(SOCKET_CLOSE.policyViolation, "too many frames");
        // Dropped, but answered under its id when it has one, so a client waiting on it is not left waiting.
        let dropped: unknown;
        try {
          dropped = (JSON.parse(data.toString("utf8")) as Json | null)?.id;
        } catch {
          // no id to answer under
        }
        return this.error(typeof dropped === "string" && dropped.length >= 1 && dropped.length <= 128 ? dropped : undefined, "rate_limit_error", `at most ${limits.framesPerSecond} frames a second; this one was dropped`);
      }
      this.tokens -= 1;
      this.refusedInRow = 0;
      let frame: unknown;
      try {
        frame = JSON.parse(data.toString("utf8"));
      } catch {
        return this.error(undefined, "invalid_request_error", "a frame is one JSON object");
      }
      if (!frame || typeof frame !== "object" || Array.isArray(frame)) return this.error(undefined, "invalid_request_error", "a frame is one JSON object");
      const f = frame as Json;
      const id = f.id;
      if (id !== undefined && (typeof id !== "string" || id.length === 0 || id.length > 128)) return this.error(undefined, "invalid_request_error", "id, when sent, is a string of 1-128 characters");
      const op = f.type;
      if (typeof op !== "string" || !Object.hasOwn(SOCKET_OPS, op)) {
        return this.error(id, "invalid_request_error", `type is one of ${Object.keys(SOCKET_OPS).join(", ")}`);
      }
      void this.dispatch(op as SocketOp, f, id as string | undefined).catch(() => this.error(id, "api_error", "the request could not be completed"));
    }

    async dispatch(op: SocketOp, f: Json, id: string | undefined): Promise<void> {
      if (op === "ping") return this.send({ type: "pong", ...(id ? { id } : {}) });
      if (op === "unfollow") {
        if (!socketName(f.run)) return this.error(id, "invalid_request_error", "run is a run id");
        const had = this.follows.get(f.run);
        if (had) this.endFollow(had, "unfollowed");
        return this.send({ type: "reply", ...(id ? { id } : {}), op, status: had ? 200 : 404, body: had ? { run: f.run, following: false } : { type: "error", error: { type: "not_found_error", message: "that run is not followed on this socket" } } });
      }
      if (op === "follow") return this.follow(f, id);

      // A route call: bounded in flight.
      let path: string;
      let method = "POST";
      if (op === "start") {
        const flow = f.flow, agent = f.agent;
        if ((flow === undefined) === (agent === undefined)) return this.error(id, "invalid_request_error", "start names one of flow or agent");
        if (flow !== undefined && !routeName(flow)) return this.error(id, "invalid_request_error", "flow is a flow's name");
        if (agent !== undefined && !routeName(agent)) return this.error(id, "invalid_request_error", "agent is an agent's name");
        // Checked before the run is started: a bad option must not start a run and then fail to follow it.
        if (f.follow !== undefined && typeof f.follow !== "boolean") return this.error(id, "invalid_request_error", "follow is true or false");
        if (f.delta !== undefined && typeof f.delta !== "boolean") return this.error(id, "invalid_request_error", "delta is true or false");
        path = flow !== undefined ? this.path(`/flows/${encodeURIComponent(flow as string)}/run`) : this.path(`/agents/${encodeURIComponent(agent as string)}/run`);
      } else {
        if (!socketName(f.run)) return this.error(id, "invalid_request_error", "run is a run id");
        if (op === "get") {
          method = "GET";
          path = this.path(`/runs/${encodeURIComponent(f.run)}`);
        } else path = this.path(`/runs/${encodeURIComponent(f.run)}/${op}`);
      }
      if (f.body !== undefined && (f.body === null || typeof f.body !== "object" || Array.isArray(f.body))) return this.error(id, "invalid_request_error", "body, when sent, is the route's JSON object");
      if (method === "GET" && f.body !== undefined) return this.error(id, "invalid_request_error", "get takes no body");
      const extra: Record<string, string> = {};
      if (f.idempotencyKey !== undefined) {
        if (!SOCKET_WRITES.includes(op)) return this.error(id, "invalid_request_error", `${op} takes no idempotencyKey`);
        if (typeof f.idempotencyKey !== "string" || !/^[\x21-\x7e]{1,255}$/.test(f.idempotencyKey)) return this.error(id, "invalid_request_error", "idempotencyKey is 1-255 printable characters");
        extra["idempotency-key"] = f.idempotencyKey;
      }
      if (this.inFlight >= limits.maxInFlight) return this.error(id, "rate_limit_error", `at most ${limits.maxInFlight} requests waiting at once on one socket`);
      this.inFlight++;
      let answer: RouteAnswer;
      try {
        answer = await this.call(method, path, method === "GET" ? undefined : (f.body ?? {}), extra);
      } catch (err) {
        const status = (err as { status?: number }).status ?? 502;
        return this.send({ type: "reply", ...(id ? { id } : {}), op, status, body: { type: "error", error: { type: status === 504 ? "timeout_error" : "api_error", message: status === 502 || status === 504 ? (err as Error).message : "the route could not be reached" } } });
      } finally {
        this.inFlight--;
      }
      this.reply(id, op, answer);
      // A run started is followed at once unless the client said not to.
      if (op === "start" && answer.status >= 200 && answer.status < 300 && f.follow !== false) {
        const runId = (answer.body as { runId?: unknown } | null)?.runId;
        // Its answers come under the start's id, op "follow", with the run: the client can tell which watch they are.
        if (socketName(runId)) await this.follow({ run: runId, delta: f.delta }, id);
      }
    }

    reply(id: string | undefined, op: SocketOp, a: RouteAnswer, extra: Json = {}): void {
      this.send({ type: "reply", ...(id ? { id } : {}), op, status: a.status, body: a.body, ...replyHeaders(a), ...extra });
    }

    async follow(f: Json, id: string | undefined): Promise<void> {
      if (!socketName(f.run)) return this.error(id, "invalid_request_error", "run is a run id");
      // Printable ASCII only: it becomes a Last-Event-ID header, which Node refuses (throws) otherwise.
      if (f.after !== undefined && (typeof f.after !== "string" || !/^[\x20-\x7e]{1,4096}$/.test(f.after))) return this.error(id, "invalid_request_error", "after is the last cursor (event id) you had");
      if (f.delta !== undefined && typeof f.delta !== "boolean") return this.error(id, "invalid_request_error", "delta is true or false");
      const held = this.follows.get(f.run);
      if (held) {
        // Still opening: this request is answered with the first, whatever the stream route says.
        if (!held.opened) {
          if (held.pending.length >= MAX_PENDING_FOLLOWS) return this.error(id, "rate_limit_error", "this run's follow is still opening; ask once", { op: "follow", run: f.run });
          held.pending.push(id);
          return;
        }
        return this.send({ type: "reply", ...(id ? { id } : {}), op: "follow", run: f.run, status: 200, body: { run: f.run, following: true, already: true } });
      }
      if (this.follows.size >= limits.maxFollows) return this.error(id, "rate_limit_error", `at most ${limits.maxFollows} runs followed at once on one socket`, { op: "follow", run: f.run });
      const follow: Follow = { run: f.run, delta: f.delta === true, cursor: (f.after as string | undefined) ?? null, req: null, res: null, ended: false, failures: 0, retry: null, opened: false, pending: [id] };
      this.follows.set(f.run, follow);
      await this.open(follow, id, true);
    }

    /** Open (or reopen) the run's SSE stream. The first open answers the follow request. */
    open(follow: Follow, id: string | undefined, first: boolean): Promise<void> {
      return new Promise((resolve) => {
        if (follow.ended || this.closed) return resolve();
        const qs = follow.delta ? "?delta=1" : "";
        const headers: Record<string, string> = { ...this.headers, accept: "text/event-stream" };
        if (follow.cursor) headers["last-event-id"] = follow.cursor;
        let settled = false;
        const settle = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        /** This attempt failed (once, whichever of the request and the response says so first): before the
         *  first stream, the follow requests are answered 502; after it, the stream is reopened (lost). */
        let attemptOver = false;
        const failed = () => {
          if (attemptOver) return settle();
          attemptOver = true;
          if (follow.ended) return settle();
          if (!follow.opened) {
            this.drop(follow);
            follow.ended = true;
            if (follow.retry) clearTimeout(follow.retry);
            this.answerPending(follow, (pid) => ({ type: "reply", ...(pid ? { id: pid } : {}), op: "follow", status: 502, body: { type: "error", error: { type: "api_error", message: "the run's stream could not be opened" } } }));
            if (!first) this.send({ type: "end", run: follow.run, reason: "lost", ...(follow.cursor ? { cursor: follow.cursor } : {}) });
          } else this.lost(follow);
          settle();
        };
        const up = upstream();
        let req: http.ClientRequest;
        try {
          req = http.request({ host: up.host, port: up.port, method: "GET", path: this.path(`/runs/${encodeURIComponent(follow.run)}/stream${qs}`), headers });
        } catch {
          return failed();
        }
        follow.req = req;
        req.on("error", failed);
        // Silence ends the attempt: before headers it answers the waiting follows 502; after, it reopens.
        req.setTimeout(STREAM_SILENCE_MS, () => req.destroy(new Error("the run's stream went silent")));
        req.on("response", (res) => {
          follow.res = res;
          if (res.statusCode !== 200) {
            // Refused (404, 401, 403, 429…): as the stream route said it.
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (c: Buffer) => {
              size += c.length;
              if (size <= 64 * 1024) chunks.push(c);
            });
            res.on("end", () => {
              let body: unknown = Buffer.concat(chunks).toString("utf8");
              try {
                body = JSON.parse(body as string);
              } catch {
                // as text
              }
              const a: RouteAnswer = { status: res.statusCode ?? 502, headers: res.headers, body };
              if (attemptOver || follow.ended) return settle();
              attemptOver = true;
              this.drop(follow);
              follow.ended = true;
              if (!follow.opened) this.answerPending(follow, (pid) => ({ type: "reply", ...(pid ? { id: pid } : {}), op: "follow", status: a.status, body: a.body, ...replyHeaders(a) }));
              else this.send({ type: "end", run: follow.run, reason: "refused", status: a.status, body: a.body, ...replyHeaders(a) });
              settle();
            });
            res.on("error", failed);
            return;
          }
          if (!follow.opened) {
            follow.opened = true;
            this.answerPending(follow, (pid) => ({ type: "reply", ...(pid ? { id: pid } : {}), op: "follow", status: 200, body: { run: follow.run, following: true } }));
          }
          settle();
          if (this.pausedSince !== null) res.pause();
          // The unfinished tail, kept as chunks: each chunk is scanned once for the blank line that ends an
          // event (with three characters of the one before, for a delimiter split across chunks), its UTF-8
          // size counted once, and the chunks joined once per completed event.
          let parts: string[] = [];
          let tailBytes = 0;
          let carry = "";
          const tooBig = () => {
            // An event this socket will not carry: the follow ends for good, refused 413 — reopening would only
            // fetch the same event again (destroy alone may emit no error, so it is ended here).
            attemptOver = true;
            this.endFollow(follow, null);
            this.send({ type: "end", run: follow.run, reason: "refused", status: 413, body: { type: "error", error: { type: "request_too_large", message: `an event of this run is over ${MAX_EVENT_BYTES / 1024 / 1024} MiB: read it with GET …/runs/{run} or its SSE stream` } }, ...(follow.cursor ? { cursor: follow.cursor } : {}) });
          };
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            let rest = chunk;
            for (;;) {
              const probe = carry + rest;
              const m = /\r?\n\r?\n/.exec(probe);
              if (!m) break;
              // The delimiter starts at m.index in probe; carry is already in parts.
              const before = probe.slice(carry.length, Math.max(carry.length, m.index));
              const into = m.index < carry.length ? m.index - carry.length : 0; // a delimiter that began in the carry
              let raw = parts.join("") + before;
              if (into < 0) raw = raw.slice(0, raw.length + into);
              rest = probe.slice(m.index + m[0].length);
              parts = [];
              tailBytes = 0;
              carry = "";
              if (Buffer.byteLength(raw) > MAX_EVENT_BYTES) return tooBig();
              this.onEvent(follow, raw);
              if (follow.ended) return;
            }
            if (rest) {
              parts.push(rest);
              tailBytes += Buffer.byteLength(rest);
              carry = (carry + rest).slice(-3);
            }
            if (tailBytes > MAX_EVENT_BYTES) return tooBig();
          });
          res.on("end", failed);
          res.on("error", failed);
        });
        req.end();
      });
    }

    onEvent(follow: Follow, raw: string): void {
      const { event, data, id } = sseFrameFields(raw);
      if (!data) return; // a comment (keepalive) or an empty frame
      if (id) follow.cursor = id;
      follow.failures = 0;
      let parsed: unknown = data;
      try {
        parsed = JSON.parse(data);
      } catch {
        // as text
      }
      this.send({ type: "event", run: follow.run, event, ...(id ? { cursor: id } : {}), data: parsed });
      if (event === "done") this.endFollow(follow, "done");
    }

    /** The stream ended without `done` (its 30-minute cap, a restart): open it again from the cursor. */
    lost(follow: Follow): void {
      if (follow.ended || this.closed) return;
      follow.req = null;
      follow.res = null;
      if (++follow.failures > FOLLOW_RETRIES) return this.endFollow(follow, "lost");
      const wait = Math.min(30_000, 500 * 2 ** (follow.failures - 1));
      follow.retry = setTimeout(() => {
        follow.retry = null;
        void this.open(follow, undefined, false);
      }, wait);
    }

    /** Answer every follow request still waiting on this follow's first open. */
    answerPending(follow: Follow, frame: (id: string | undefined) => Json): void {
      const ids = follow.pending;
      follow.pending = [];
      // Every answer to a follow names its run.
      for (const pid of ids) this.send({ ...frame(pid), run: follow.run });
    }

    /** Forget this follow — never a newer one of the same run that replaced it. */
    drop(follow: Follow): void {
      if (this.follows.get(follow.run) === follow) this.follows.delete(follow.run);
    }

    endFollow(follow: Follow, reason: string | null): void {
      if (follow.ended && reason !== null) return;
      follow.ended = true;
      // Follow requests still waiting on its first open are answered: it was given up before it opened.
      this.answerPending(follow, (pid) => ({ type: "reply", ...(pid ? { id: pid } : {}), op: "follow", status: 409, body: { type: "error", error: { type: "invalid_request_error", message: `the follow ended (${reason ?? "closed"}) before its stream opened` } } }));
      if (follow.retry) clearTimeout(follow.retry);
      follow.req?.destroy();
      follow.res?.destroy();
      this.drop(follow);
      if (reason) this.send({ type: "end", run: follow.run, reason, ...(follow.cursor ? { cursor: follow.cursor } : {}) });
    }
  }

  function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = req.url ?? "";
    const pathOnly = url.split("?")[0];
    const m = SOCKET_PATH.exec(pathOnly);
    if (!m) return false;
    socket.on("error", () => socket.destroy());
    const bad = rawPathRefusal(url);
    if (bad) {
      refuseHandshake(socket, 400, bad);
      return true;
    }
    let workspace: string;
    try {
      workspace = decodeURIComponent(m[1]);
    } catch {
      refuseHandshake(socket, 400, "the project name is not valid");
      return true;
    }
    if (!socketName(workspace)) {
      refuseHandshake(socket, 404, { type: "error", error: { type: "not_found_error", message: "workspace not found" } });
      return true;
    }
    if (req.method !== "GET" || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
      refuseHandshake(socket, 400, "a WebSocket handshake: GET with Upgrade: websocket");
      return true;
    }
    if (closing) {
      refuseHandshake(socket, 503, "this server copy is restarting — connect again", { "Retry-After": "1" });
      return true;
    }
    if (!protocolsOf(req.headers).includes(SOCKET_PROTOCOL)) {
      refuseHandshake(socket, 400, `ask for the subprotocol ${SOCKET_PROTOCOL} (Sec-WebSocket-Protocol)`);
      return true;
    }
    const cred = credentialOf(req.headers);
    if ("refused" in cred) {
      refuseHandshake(socket, cred.refused, cred.message, cred.refused === 401 ? { "WWW-Authenticate": 'Bearer realm="foldrun"' } : {});
      return true;
    }
    const key = crypto.createHash("sha256").update(cred.token).digest("hex");
    if (!reserve(key)) {
      const full = reserved >= limits.perProcess;
      refuseHandshake(
        socket,
        full ? 503 : 429,
        full ? "this server copy holds all the sockets it can — connect again" : `at most ${limits.perCredential} sockets open at once for one key or token on one server copy`,
        { "Retry-After": full ? "5" : "30" },
      );
      return true;
    }
    const headers: Record<string, string> = {};
    for (const h of FORWARDED) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }
    headers.authorization = `Bearer ${cred.token}`;
    let gone = false;
    const onGone = () => {
      gone = true;
    };
    socket.once("close", onGone);
    // The route decides who may open it: 426 is "yes, upgrade".
    callRoute(upstream(), "GET", `/v1/workspaces/${encodeURIComponent(workspace)}/socket`, headers)
      .then((a) => {
        socket.off("close", onGone);
        if (gone || socket.destroyed) return release(key);
        if (a.status !== 426) {
          release(key);
          const pass: Record<string, string> = {};
          for (const h of ["retry-after", "www-authenticate", "foldrun-version", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"]) {
            const v = a.headers[h];
            if (typeof v === "string") pass[h] = v;
          }
          // A route that answered 2xx would be a wrong answer from it: never an open socket.
          refuseHandshake(socket, a.status >= 400 ? a.status : 502, a.body, pass);
          return;
        }
        if (closing) {
          release(key);
          refuseHandshake(socket, 503, "this server copy is restarting — connect again", { "Retry-After": "1" });
          return;
        }
        let upgraded = false;
        wss.handleUpgrade(req, socket, head, (ws) => {
          upgraded = true;
          live.add(new Connection(ws, workspace, headers, key));
        });
        // ws answered the handshake itself (a bad Sec-WebSocket-Key or
        // version) and wrote its 400: no socket. With no verifyClient, ws
        // completes or aborts an upgrade synchronously.
        if (!upgraded) release(key);
      })
      .catch(() => {
        socket.off("close", onGone);
        release(key);
        refuseHandshake(socket, 502, "the server could not check the credential — connect again");
      });
    return true;
  }

  return {
    handleUpgrade,
    closeAll(code: number = SOCKET_CLOSE.goingAway, reason = "the server is restarting — connect again") {
      closing = true;
      for (const c of [...live]) c.close(code, reason);
    },
    stats() {
      return { sockets: live.size, credentials: perCredential.size };
    },
  };
}
