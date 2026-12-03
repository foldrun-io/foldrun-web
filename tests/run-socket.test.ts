// The run socket's door (FOL-687), against a stand-in for this server's own
// routes: the handshake is refused or let in by what GET …/socket answers,
// every frame becomes the REST call it names with the caller's credential and
// forwarding headers (never the cookie), a follow is the SSE stream re-framed,
// and the socket's own limits (rate, in flight, heartbeat, idle, recheck,
// backpressure, a restart) close it with the codes the spec names.
//
//   node --import ./tests/register.mjs --test tests/run-socket.test.ts

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { createRunSocketDoor, credentialOf, sseFrameFields, type DoorOptions } from "../server/run-socket.ts";
import { BEARER_PROTOCOL_PREFIX, SOCKET_CLOSE, SOCKET_PROTOCOL } from "../server/run-socket-spec.ts";

// Fake credentials, joined at run time (the repo's gitleaks hook).
const GOOD = ["key", "good", "1"].join("-");
const REVOKE_ME = ["key", "soon", "revoked"].join("-");
const OTHER = ["key", "other", "project"].join("-");

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** The routes the door calls, as small as the tests need. */
function fakeRoutes() {
  const seen: Seen[] = [];
  const revoked = new Set<string>();
  const streams = new Map<string, http.ServerResponse>();
  let streamOpens = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const auth = req.headers.authorization ?? "";
      const token = auth.replace(/^Bearer /, "");
      const json = (status: number, b: unknown, h: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...h });
        res.end(JSON.stringify(b));
      };
      if (revoked.has(token) || ![GOOD, REVOKE_ME, OTHER].includes(token)) return json(401, { type: "error", error: { type: "authentication_error", message: "no" } });
      if (token === OTHER) return json(403, { type: "error", error: { type: "permission_error", message: "not yours" } });
      const u = req.url ?? "";
      if (u === "/v1/workspaces/ws1/socket") return json(426, { type: "error", error: { type: "invalid_request_error", message: "upgrade" } });
      if (u === "/v1/workspaces/nope/socket") return json(404, { type: "error", error: { type: "not_found_error", message: "workspace not found" } });
      if (u === "/v1/workspaces/ws1/flows/hello/run" && req.method === "POST") return json(201, { runId: "run-1", status: "queued" }, { "idempotent-replayed": "false" });
      if (u === "/v1/workspaces/ws1/flows/busy/run") return json(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "7" });
      if (u === "/v1/workspaces/ws1/runs/run-1/approve") return json(200, { ok: true, echoed: JSON.parse(body || "{}") });
      if (u === "/v1/workspaces/ws1/runs/run-1/answer") return json(404, { type: "error", error: { type: "not_found_error", message: "no such question on this run" } });
      if (u === "/v1/workspaces/ws1/runs/run-1") return json(200, { id: "run-1", status: "running" });
      if (u.startsWith("/v1/workspaces/ws1/runs/") && u.includes("/stream")) {
        const run = u.split("/")[5];
        // "drip": events written a character at a time, CRLF delimiters and multi-byte text split across chunks.
        if (run === "drip") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          const text = 'event: run\r\nid: d1\r\ndata: {"id":"drip","note":"Café ☕ ok"}\r\n\r\n: keepalive\n\nevent: done\nid: d2\ndata: {"status":"completed"}\n\n';
          let i = 0;
          const t = setInterval(() => {
            if (i >= text.length) return clearInterval(t);
            res.write(text[i++]);
          }, 1);
          return;
        }
        if (run === "gone") return json(404, { type: "error", error: { type: "not_found_error", message: "run not found" } });
        streamOpens++;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": keepalive\n\n");
        res.write(`event: run\nid: c${streamOpens}\ndata: {"id":"${run}",\ndata: "status":"running"}\n\n`);
        streams.set(run, res);
        return;
      }
      json(404, { type: "error", error: { type: "not_found_error", message: `no route ${u}` } });
    });
  });
  return {
    server,
    seen,
    revoked,
    streams,
    opens: () => streamOpens,
  };
}

const routes = fakeRoutes();
await new Promise<void>((r) => routes.server.listen(0, "127.0.0.1", r));
const upPort = (routes.server.address() as AddressInfo).port;
const fronts: http.Server[] = [];

async function front(limits: DoorOptions["limits"] = {}) {
  const door = createRunSocketDoor({ upstream: { host: "127.0.0.1", port: upPort }, limits });
  const s = http.createServer((_req, res) => res.end("plain"));
  s.on("upgrade", (req, socket, head) => {
    if (!door.handleUpgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  fronts.push(s);
  return { door, url: `ws://127.0.0.1:${(s.address() as AddressInfo).port}` };
}

after(() => {
  for (const s of fronts) s.closeAllConnections?.(), s.close();
  for (const r of routes.streams.values()) r.destroy();
  routes.server.closeAllConnections?.();
  routes.server.close();
});

/** A client that keeps every frame and its close. */
function open(url: string, opts: { protocols?: string[]; headers?: Record<string, string>; autoPong?: boolean } = {}) {
  const ws = new WebSocket(url, opts.protocols ?? [SOCKET_PROTOCOL], { headers: opts.headers, autoPong: opts.autoPong ?? true });
  const frames: Record<string, unknown>[] = [];
  const waiters: { pred: (f: Record<string, unknown>) => boolean; resolve: (f: Record<string, unknown>) => void }[] = [];
  ws.on("message", (d) => {
    const f = JSON.parse(String(d));
    frames.push(f);
    for (const w of [...waiters]) if (w.pred(f)) waiters.splice(waiters.indexOf(w), 1), w.resolve(f);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: String(reason) })));
  const refused = new Promise<{ status: number; body: string }>((resolve) =>
    ws.on("unexpected-response", (_req, res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b }));
    }),
  );
  ws.on("error", () => {});
  const opened = new Promise<void>((resolve) => ws.on("open", () => resolve()));
  const next = (pred: (f: Record<string, unknown>) => boolean, ms = 5000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const hit = frames.find(pred);
      if (hit) return resolve(hit);
      const t = setTimeout(() => reject(new Error(`no such frame; had ${JSON.stringify(frames)}`)), ms);
      waiters.push({ pred, resolve: (f) => (clearTimeout(t), resolve(f)) });
    });
  const send = (f: unknown) => ws.send(JSON.stringify(f));
  return { ws, frames, closed, refused, opened, next, send };
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

test("credentialOf: header, x-api-key and the subprotocol are one credential; two different are refused", () => {
  const sub = `${BEARER_PROTOCOL_PREFIX}${Buffer.from(GOOD).toString("base64url")}`;
  assert.deepEqual(credentialOf({ authorization: `Bearer ${GOOD}` }), { token: GOOD });
  assert.deepEqual(credentialOf({ "x-api-key": GOOD }), { token: GOOD });
  assert.deepEqual(credentialOf({ "sec-websocket-protocol": `${SOCKET_PROTOCOL}, ${sub}` }), { token: GOOD });
  assert.deepEqual(credentialOf({ authorization: `Bearer ${GOOD}`, "sec-websocket-protocol": sub }), { token: GOOD });
  assert.equal((credentialOf({ authorization: `Bearer ${GOOD}`, "x-api-key": OTHER }) as { refused: number }).refused, 400);
  assert.equal((credentialOf({}) as { refused: number }).refused, 401);
  assert.equal((credentialOf({ authorization: "Basic abc" }) as { refused: number }).refused, 401);
  assert.equal((credentialOf({ "sec-websocket-protocol": `${BEARER_PROTOCOL_PREFIX}a=b` }) as { refused: number }).refused, 401);
});

test("sseFrameFields reads multi-line data and ids, and passes over comments", () => {
  assert.deepEqual(sseFrameFields("event: run\nid: 3\ndata: {\ndata: }"), { event: "run", data: "{\n}", id: "3" });
  assert.deepEqual(sseFrameFields(": keepalive"), { event: "message", data: "", id: null });
});

test("the handshake: no credential is 401, no subprotocol 400, a refused credential as the route said, a bad path 400 — no socket opens", async () => {
  const { url } = await front();
  const none = open(`${url}/v1/workspaces/ws1/socket`);
  assert.equal((await none.refused).status, 401);
  const noProto = open(`${url}/v1/workspaces/ws1/socket`, { protocols: [], headers: bearer(GOOD) });
  assert.equal((await noProto.refused).status, 400);
  const other = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(OTHER) });
  const r = await other.refused;
  assert.equal(r.status, 403);
  assert.match(r.body, /not yours/);
  const missing = open(`${url}/v1/workspaces/nope/socket`, { headers: bearer(GOOD) });
  assert.equal((await missing.refused).status, 404);
  const dots = open(`${url}/v1/workspaces/a%2Fb/socket`, { headers: bearer(GOOD) });
  assert.equal((await dots.refused).status, 400);
});

test("the subprotocol carries the key; only foldrun.runs.v1 is echoed; hello states the limits", async () => {
  const { url } = await front();
  const sub = `${BEARER_PROTOCOL_PREFIX}${Buffer.from(GOOD).toString("base64url")}`;
  const c = open(`${url}/v1/workspaces/ws1/socket`, { protocols: [SOCKET_PROTOCOL, sub] });
  await c.opened;
  assert.equal(c.ws.protocol, SOCKET_PROTOCOL);
  const hello = await c.next((f) => f.type === "hello");
  assert.equal(hello.protocol, SOCKET_PROTOCOL);
  assert.equal(hello.workspace, "ws1");
  assert.equal((hello.limits as { maxFollows: number }).maxFollows, 16);
  c.ws.close();
  await c.closed;
});

test("start is the flow's run route (body, Idempotency-Key, forwarding headers, never the cookie), then followed until done", async () => {
  const { url, door } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, {
    headers: { ...bearer(GOOD), cookie: "foldrun_session=stolen", "x-forwarded-for": "203.0.113.9", "foldrun-version": "2026-12-01" },
  });
  await c.opened;
  const before = routes.seen.length;
  c.send({ type: "start", id: "s1", flow: "hello", body: { task: "hi" }, idempotencyKey: "once-1" });
  const reply = await c.next((f) => f.type === "reply" && f.id === "s1");
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.body, { runId: "run-1", status: "queued" });
  assert.deepEqual(reply.headers, { "idempotent-replayed": "false" });
  const call = routes.seen.slice(before).find((s) => s.url === "/v1/workspaces/ws1/flows/hello/run")!;
  assert.equal(call.method, "POST");
  assert.deepEqual(JSON.parse(call.body), { task: "hi" });
  assert.equal(call.headers["idempotency-key"], "once-1");
  assert.equal(call.headers.authorization, `Bearer ${GOOD}`);
  assert.equal(call.headers["x-forwarded-for"], "203.0.113.9");
  assert.equal(call.headers["foldrun-version"], "2026-12-01");
  assert.equal(call.headers.cookie, undefined, "a cookie never reaches a route through the socket");
  for (const s of routes.seen) assert.equal(s.headers.cookie, undefined);

  const ev = await c.next((f) => f.type === "event" && f.run === "run-1");
  assert.equal(ev.event, "run");
  assert.deepEqual(ev.data, { id: "run-1", status: "running" });
  assert.match(String(ev.cursor), /^c\d+$/);
  routes.streams.get("run-1")!.end('event: done\ndata: {"status":"completed"}\n\n');
  const done = await c.next((f) => f.type === "event" && f.event === "done");
  assert.deepEqual(done.data, { status: "completed" });
  const end = await c.next((f) => f.type === "end" && f.run === "run-1");
  assert.equal(end.reason, "done");
  assert.equal(door.stats().sockets, 1);
  c.ws.close();
  await c.closed;
});

test("approve, answer and get pass the route's status and body through unchanged; a refusal keeps its Retry-After", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "approve", id: "a", run: "run-1", body: { decision: "approve", step: 1 } });
  const a = await c.next((f) => f.id === "a");
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { ok: true, echoed: { decision: "approve", step: 1 } });
  c.send({ type: "answer", id: "q", run: "run-1", body: { question: "q1", answer: "yes" } });
  const q = await c.next((f) => f.id === "q");
  assert.equal(q.status, 404);
  assert.match(JSON.stringify(q.body), /no such question/);
  c.send({ type: "get", id: "g", run: "run-1" });
  assert.deepEqual((await c.next((f) => f.id === "g")).body, { id: "run-1", status: "running" });
  c.send({ type: "start", id: "b", flow: "busy" });
  const b = await c.next((f) => f.id === "b");
  assert.equal(b.status, 429);
  assert.deepEqual(b.headers, { "retry-after": "7" });
  c.ws.close();
  await c.closed;
});

test("frames the protocol refuses are error frames, not calls; a binary frame closes 1003", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  const before = routes.seen.length;
  c.ws.send("not json");
  await c.next((f) => f.type === "error" && /JSON object/.test(String((f.error as { message: string }).message)));
  c.send({ type: "delete", id: "x" });
  await c.next((f) => f.type === "error" && f.id === "x");
  c.send({ type: "approve", id: "y", run: "../etc" });
  await c.next((f) => f.type === "error" && f.id === "y");
  c.send({ type: "start", id: "z", flow: "a", agent: "b" });
  await c.next((f) => f.type === "error" && f.id === "z");
  c.send({ type: "get", id: "k", run: "run-1", idempotencyKey: "x" });
  await c.next((f) => f.type === "error" && f.id === "k");
  c.send({ type: "ping", id: "p" });
  await c.next((f) => f.type === "pong" && f.id === "p");
  assert.equal(routes.seen.length, before, "nothing refused reached a route");
  c.ws.send(Buffer.from([1, 2, 3]), { binary: true });
  assert.equal((await c.closed).code, SOCKET_CLOSE.unsupportedData);
});

test("a follow that is refused answers as the stream route did; one that ends without done is reopened from its cursor", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "follow", id: "f0", run: "gone" });
  assert.equal((await c.next((f) => f.id === "f0")).status, 404);
  c.send({ type: "follow", id: "f1", run: "run-2", after: "c0" });
  assert.equal((await c.next((f) => f.id === "f1")).status, 200);
  await c.next((f) => f.type === "event" && f.run === "run-2");
  const opensBefore = routes.opens();
  const first = routes.seen.filter((s) => s.url.includes("/runs/run-2/stream")).at(-1)!;
  assert.equal(first.headers["last-event-id"], "c0");
  const cursor = (c.frames.filter((f) => f.type === "event" && f.run === "run-2").at(-1) as { cursor: string }).cursor;
  routes.streams.get("run-2")!.end(); // its 30-minute cap, say
  await c.next((f) => f.type === "event" && f.run === "run-2" && f.cursor !== cursor, 5000);
  assert.equal(routes.opens(), opensBefore + 1);
  const again = routes.seen.filter((s) => s.url.includes("/runs/run-2/stream")).at(-1)!;
  assert.equal(again.headers["last-event-id"], cursor, "reopened from the last cursor");
  c.send({ type: "unfollow", id: "u", run: "run-2" });
  assert.equal((await c.next((f) => f.id === "u")).status, 200);
  await c.next((f) => f.type === "end" && f.reason === "unfollowed");
  c.ws.close();
  await c.closed;
});

test("one credential holds at most perCredential sockets; a closed one frees its place", async () => {
  const { url } = await front({ perCredential: 2 });
  const a = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  const b = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await Promise.all([a.opened, b.opened]);
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  assert.equal((await c.refused).status, 429);
  a.ws.close();
  await a.closed;
  await new Promise((r) => setTimeout(r, 50));
  const d = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await d.opened;
  b.ws.close();
  d.ws.close();
  await Promise.all([b.closed, d.closed]);
});

test("too many frames: the extras are dropped with an error, and a flood closes 1008", async () => {
  const { url } = await front({ framesPerSecond: 1, burst: 3 });
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  for (let i = 0; i < 10; i++) c.send({ type: "ping", id: `p${i}` });
  await c.next((f) => f.type === "error" && (f.error as { type: string }).type === "rate_limit_error");
  assert.equal((await c.closed).code, SOCKET_CLOSE.policyViolation);
});

test("a key revoked while the socket is open closes it 4001 at the next check", async () => {
  const { url } = await front({ recheckSeconds: 0.2 });
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(REVOKE_ME) });
  await c.opened;
  routes.revoked.add(REVOKE_ME);
  assert.equal((await c.closed).code, SOCKET_CLOSE.unauthorized);
  routes.revoked.delete(REVOKE_ME);
});

test("nothing sent and nothing followed: closed 4008; a client that stops answering pings is cut", async () => {
  const { url } = await front({ pingSeconds: 0.1, idleSeconds: 0.3 });
  const idle = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await idle.opened;
  assert.equal((await idle.closed).code, SOCKET_CLOSE.idle);
  const { url: url2 } = await front({ pingSeconds: 0.1, idleSeconds: 60 });
  const deaf = open(`${url2}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD), autoPong: false });
  await deaf.opened;
  assert.equal((await deaf.closed).code, 1006, "terminated, no close frame");
});

test("a client that does not read what it follows is closed 4009", async () => {
  const { url } = await front({ highWaterBytes: 64 * 1024, slowConsumerSeconds: 0.5 });
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "follow", id: "f", run: "run-big" });
  await c.next((f) => f.id === "f");
  // The client stops reading its socket; the run keeps writing.
  (c.ws as unknown as { _socket: { pause(): void } })._socket.pause();
  const big = "x".repeat(256 * 1024);
  const stream = routes.streams.get("run-big")!;
  for (let i = 0; i < 64 && !stream.destroyed; i++) {
    stream.write(`event: run\nid: b${i}\ndata: "${big}"\n\n`);
    await new Promise((r) => setTimeout(r, 5));
  }
  // Past slowConsumerSeconds, then read again: the close frame waits behind what was queued.
  await new Promise((r) => setTimeout(r, 1500));
  (c.ws as unknown as { _socket: { resume(): void } })._socket.resume();
  assert.equal((await c.closed).code, SOCKET_CLOSE.slowConsumer);
});

test("a restart closes every socket 1001 and refuses new handshakes with 503", async () => {
  const { url, door } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  door.closeAll();
  assert.equal((await c.closed).code, SOCKET_CLOSE.goingAway);
  const late = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  assert.equal((await late.refused).status, 503);
  assert.equal(door.stats().sockets, 0);
});

test("requests waiting at once are bounded per socket", async () => {
  // A route that never answers: the stream path is held open, so a get on a
  // run the fake streams for stays in flight… use the slow approve instead.
  const slow = http.createServer((req, res) => {
    if (req.url?.endsWith("/socket")) {
      res.writeHead(426);
      return res.end("{}");
    }
    setTimeout(() => res.end("{}"), 500);
  });
  await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
  const door = createRunSocketDoor({ upstream: { host: "127.0.0.1", port: (slow.address() as AddressInfo).port }, limits: { maxInFlight: 2 } });
  const s = http.createServer();
  s.on("upgrade", (req, socket, head) => void door.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const c = open(`ws://127.0.0.1:${(s.address() as AddressInfo).port}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  for (const id of ["1", "2", "3"]) c.send({ type: "stop", id, run: "run-1" });
  const third = await c.next((f) => f.id === "3");
  assert.equal(third.type, "error");
  assert.equal((third.error as { type: string }).type, "rate_limit_error");
  await c.next((f) => f.id === "1" && f.type === "reply");
  c.ws.close();
  await c.closed;
  s.close();
  slow.closeAllConnections();
  slow.close();
});

test("what waits for the client has a hard ceiling: a frame that would pass it is not sent, and the socket closes 4009", async () => {
  const { url } = await front({ maxBufferedBytes: 64 });
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  // Even the hello is over 64 bytes: it is not sent, and the socket closes.
  const { code } = await c.closed;
  assert.equal(c.frames.length, 0);
  assert.equal(code, SOCKET_CLOSE.slowConsumer);
});

test("a follow given up and asked for again leaves exactly one stream, and an `after` that cannot be a header is refused", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "follow", id: "bad", run: "run-1", after: "cé1" });
  const bad = await c.next((f) => f.id === "bad");
  assert.equal(bad.type, "error");
  c.send({ type: "follow", id: "f1", run: "run-1" });
  c.send({ type: "unfollow", id: "u1", run: "run-1" });
  c.send({ type: "follow", id: "f2", run: "run-1" });
  await c.next((f) => f.id === "f2" && f.type === "reply");
  c.send({ type: "follow", id: "f3", run: "run-1" });
  const third = await c.next((f) => f.id === "f3" && f.type === "reply");
  assert.equal((third.body as { already?: boolean }).already, true, "the second follow is the one held");
  c.ws.close();
  await c.closed;
});

test("a follow asked again while the first is opening is answered with it: both refused as the route said, or both cancelled by unfollow", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "follow", id: "g1", run: "gone" });
  c.send({ type: "follow", id: "g2", run: "gone" });
  assert.equal((await c.next((f) => f.id === "g1" && f.type === "reply")).status, 404);
  assert.equal((await c.next((f) => f.id === "g2" && f.type === "reply")).status, 404, "the second is not told 200 already");
  c.send({ type: "follow", id: "h1", run: "run-1" });
  c.send({ type: "unfollow", id: "h2", run: "run-1" });
  const first = await c.next((f) => f.id === "h1" && f.type === "reply");
  assert.ok(first.status === 409 || first.status === 200, JSON.stringify(first));
  assert.equal((await c.next((f) => f.id === "h2" && f.type === "reply")).status, 200);
  c.send({ type: "start", id: "bad", flow: "daily", follow: "yes" });
  const bad = await c.next((f) => f.id === "bad");
  assert.equal(bad.type, "error", "a bad option is refused before the run is started");
  c.ws.close();
  await c.closed;
});

test("events split across chunks (CRLF, multi-byte, a character at a time) arrive whole and in order", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "follow", id: "d", run: "drip" });
  const end = await c.next((f) => f.type === "end" && f.run === "drip");
  assert.equal(end.reason, "done");
  const events = c.frames.filter((f) => f.type === "event" && f.run === "drip");
  assert.deepEqual(events.map((f) => [f.event, f.cursor, f.data]), [
    ["run", "d1", { id: "drip", note: "Café ☕ ok" }],
    ["done", "d2", { status: "completed" }],
  ]);
  c.ws.close();
  await c.closed;
});

test("a start whose own follow is over the limit: the run's start is answered, and the refused follow says op follow, its run and the start's id", async () => {
  const { url } = await front({ maxFollows: 0 });
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "start", id: "s9", flow: "hello" });
  const started = await c.next((f) => f.id === "s9" && f.type === "reply");
  assert.equal(started.op, "start");
  const refused = await c.next((f) => f.id === "s9" && f.type === "error");
  assert.equal(refused.op, "follow");
  assert.equal(refused.run, "run-1");
  c.ws.close();
  await c.closed;
});

test("start takes a flow or agent name as the REST route does (spaces, any script), and never a path", async () => {
  const { url } = await front();
  const c = open(`${url}/v1/workspaces/ws1/socket`, { headers: bearer(GOOD) });
  await c.opened;
  c.send({ type: "start", id: "sp", agent: "code reviewer ✓", follow: false });
  const r = await c.next((f) => f.id === "sp");
  assert.equal(r.type, "reply", "passed to the route, not refused by the door");
  assert.ok(routes.seen.some((s) => s.url === `/v1/workspaces/ws1/agents/${encodeURIComponent("code reviewer ✓")}/run`));
  for (const bad of ["..", "a/b", "a\\b", "a\u0000b"]) {
    c.send({ type: "start", id: `x${bad.length}${bad.charCodeAt(1)}`, agent: bad });
    assert.equal((await c.next((f) => f.id === `x${bad.length}${bad.charCodeAt(1)}`)).type, "error", bad);
  }
  c.ws.close();
  await c.closed;
});
