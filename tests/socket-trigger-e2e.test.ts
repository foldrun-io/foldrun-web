// trigger: websocket (FOL-686) against the real server: the built dashboard
// started the way the image starts it (serve.mts), its scheduler on, a local
// WebSocket server and a local event stream as the far ends. No model call:
// the agent the flows name is taken away, so each run fails at once — what is
// proved is that the platform holds the connections and starts the runs.
//
//   a WebSocket flow: send: subscribes on open, filter: keeps two of three
//   messages, each a run with the message as its body, tagged websocket
//   an SSE flow: each event a run; the stream ends, the platform reconnects
//   with Last-Event-ID and the next event is a run too
//   GET …/triggers shows both connections; undeploying a flow closes its own
//
// Needs `npx next build` first; opt-in like the other e2e files:
//
//   FOLDRUN_API_E2E=1 node --import ./tests/register.mjs --test tests/socket-trigger-e2e.test.ts

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";

const ROOT = path.join(import.meta.dirname, "..");
const enabled = process.env.FOLDRUN_API_E2E === "1";
const opts = { skip: enabled ? false : "set FOLDRUN_API_E2E=1 to run (starts a server)" };

let server: ChildProcess | null = null;
let base = "";
let token = "";
let data = "";
let log = "";

// The far ends.
let wss: WebSocketServer | null = null;
let wsPort = 0;
const wsSeen: { protocol: string; subscribed: string[] }[] = [];
const wsSockets = new Set<WebSocket>();
let sse: http.Server | null = null;
let ssePort = 0;
const sseSeen: (string | undefined)[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

function writeKey(dir: string): string {
  const key = `mda_${crypto.randomBytes(24).toString("hex")}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "keys.json"),
    JSON.stringify([{ id: crypto.randomBytes(6).toString("hex"), hash: crypto.createHash("sha256").update(key).digest("hex"), prefix: key.slice(0, 12), label: "socket-trigger-e2e", tenant: "default", createdAt: new Date().toISOString(), revokedAt: null }]),
    { mode: 0o600 },
  );
  return key;
}

const api = (p: string, init: RequestInit = {}) =>
  fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers } });

async function until<T>(what: string, get: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const v = await get();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    if (Date.now() > deadline) throw new Error(`${what}: not in ${ms} ms${last ? ` (${last})` : ""}\n${log.slice(-3000)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

type Run = { id: string; flow: string; tags?: string[]; status?: string; input?: unknown; task?: string };
async function runsOf(flow: string): Promise<Run[]> {
  const body = await (await api("/v1/workspaces/desk/runs?limit=100")).json();
  const list: Run[] = Array.isArray(body) ? body : (body.runs ?? body.data ?? []);
  return list.filter((r) => r.flow === flow);
}
async function tagsOf(id: string): Promise<string[]> {
  const run = await (await api(`/v1/workspaces/desk/runs/${id}`)).json();
  return run.tags ?? run.run?.tags ?? [];
}
async function socketsNow(): Promise<any[]> {
  const body = await (await api("/v1/workspaces/desk/triggers?days=1")).json();
  return body.sockets ?? [];
}

const FILES = (wsUrl: string, sseUrl: string) => [
  { path: "AGENTS.md", content: "---\nname: desk\n---\n\nA desk.\n" },
  { path: "agents/watcher/agent.md", content: "---\nname: watcher\n---\n\nRead the message.\n" },
  {
    path: "flows/feed.md",
    content: `---\nname: feed\ntrigger: websocket\nurl: ${wsUrl}\nquery: {channel: trades}\nprotocols: [v1.feed]\nsend:\n  - {op: subscribe, args: [trades]}\nfilter: {type: [trade]}\noverlap: queue\n---\n\n1. [[watcher]] — Read the message.\n`,
  },
  {
    path: "flows/events.md",
    content: `---\nname: events\ntrigger: websocket\nprotocol: sse\nurl: ${sseUrl}\noverlap: queue\n---\n\n1. [[watcher]] — Read the event.\n`,
  },
];

before(async () => {
  if (!enabled) return;
  if (!fs.existsSync(path.join(ROOT, ".next"))) throw new Error("the dashboard is not built — run `npx next build` first");

  // A WebSocket far end: answers the subprotocol, waits for the subscribe,
  // then sends a trade, a quote (filtered out) and another trade.
  wsPort = await freePort();
  wss = new WebSocketServer({ host: "127.0.0.1", port: wsPort, handleProtocols: (ps) => (ps.has("v1.feed") ? "v1.feed" : false) });
  wss.on("connection", (sock, req) => {
    wsSockets.add(sock);
    sock.on("close", () => wsSockets.delete(sock));
    const seen = { protocol: sock.protocol, subscribed: [] as string[], url: req.url };
    wsSeen.push(seen);
    sock.on("message", (m) => {
      seen.subscribed.push(String(m));
      if (wsSeen.length > 1) return; // only the first connection sends the feed
      sock.send(JSON.stringify({ type: "trade", n: 1 }));
      sock.send(JSON.stringify({ type: "quote", n: 2 }));
      sock.send(JSON.stringify({ type: "trade", n: 3 }));
    });
  });

  // An event stream: the first connection sends event 1 and ends; the next
  // must say Last-Event-ID: 1, and gets event 2 and is held open.
  ssePort = await freePort();
  sse = http.createServer((req, res) => {
    const last = req.headers["last-event-id"] as string | undefined;
    sseSeen.push(last);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if (!last) {
      res.write(`retry: 500\nid: 1\nevent: tick\ndata: {"n":1}\n\n`);
      setTimeout(() => res.end(), 200);
    } else if (last === "1") {
      res.write(`id: 2\nevent: tick\ndata: {"n":2}\n\n`);
    }
  });
  await new Promise<void>((r) => sse!.listen(ssePort, "127.0.0.1", r));

  data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-socket-trigger-"));
  const store = path.join(data, "store");
  token = writeKey(store);
  const port = await freePort();
  server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "serve.mts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      FOLDRUN_DATA: store,
      FOLDRUN_DISABLE_SCHEDULER: "",
      FOLDRUN_SCHEDULER_TICK_MS: "1000",
      // Priced, so it is for sale (the hosted build refuses it unpriced:
      // state refused, reason not-priced, nothing opened). The env name is
      // the console setting pricing.trigger_socket_hour's.
      FOLDRUN_TRIGGER_SOCKET_USD_PER_HOUR: "0.001",
      // The far ends are on this machine: let the egress check reach loopback.
      FOLDRUN_EGRESS_ALLOW_PRIVATE: "1",
      FOLDRUN_IN_PROCESS_ACK: "1",
      FOLDRUN_DEV_NO_AUTH: "",
      FOLDRUN_SKIP_BREACH_CHECK: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (d) => (log += d));
  server.stderr?.on("data", (d) => (log += d));
  base = `http://127.0.0.1:${port}`;
  await until("the server comes up", async () => {
    if (server!.exitCode !== null) throw new Error(`the server exited: ${log.slice(-2000)}`);
    return await new Promise<boolean>((resolve) => {
      const c = net.connect(port, "127.0.0.1", () => { c.destroy(); resolve(true); });
      c.once("error", () => resolve(false));
    });
  });
  const deployed = await api("/v1/workspaces/desk/deploy", { method: "POST", body: JSON.stringify({ files: FILES(`ws://127.0.0.1:${wsPort}/feed`, `http://127.0.0.1:${ssePort}/events`) }) });
  assert.equal(deployed.status, 200, await deployed.text());
  // No model call: the agent the flows name is taken away, so each run fails at once.
  fs.rmSync(path.join(store, "default/workspaces/desk/agents/watcher"), { recursive: true, force: true });
});

after(async () => {
  if (process.env.E2E_LOG) fs.writeFileSync(process.env.E2E_LOG, log);
  for (const s of wsSockets) s.terminate();
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()));
  sse?.closeAllConnections();
  await new Promise<void>((r) => (sse ? sse.close(() => r()) : r()));
  if (server && server.exitCode === null) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { server?.kill("SIGKILL"); resolve(); }, 12_000);
      server!.once("exit", () => { clearTimeout(t); resolve(); });
      server!.kill("SIGTERM");
    });
  }
  if (data && !process.env.E2E_KEEP) fs.rmSync(data, { recursive: true, force: true });
  if (process.env.E2E_KEEP) console.log("kept", data);
});

test("a WebSocket flow: send: subscribes on open, filter: keeps the trades, each one a run tagged websocket", opts, async () => {
  const runs = await until("two runs of feed", async () => {
    const r = await runsOf("feed");
    return r.length >= 2 ? r : null;
  });
  assert.equal(wsSeen[0]!.protocol, "v1.feed", "the subprotocol was offered");
  assert.equal((wsSeen[0] as any).url, "/feed?channel=trades", "query: is on the address");
  assert.deepEqual(wsSeen[0]!.subscribed, [JSON.stringify({ op: "subscribe", args: ["trades"] })]);
  // The quote did not match filter:, so it started nothing.
  await new Promise((r) => setTimeout(r, 1500));
  const all = await runsOf("feed");
  assert.equal(all.length, 2, JSON.stringify(all));
  for (const r of runs) assert.deepEqual(await tagsOf(r.id), ["websocket"], r.id);
  const trail = await (await api(`/v1/workspaces/desk/runs/${all[0]!.id}`)).json();
  assert.match(JSON.stringify(trail), /\\?"type\\?":\s*\\?"trade\\?"/, "the message is the run's body");
  const s = (await socketsNow()).find((x) => x.flow === "feed");
  assert.equal(s?.state, "connected", JSON.stringify(s));
  assert.equal(s.protocol, "websocket");
  assert.equal(s.url, `ws://127.0.0.1:${wsPort}/feed`, "the shown address carries no query");
  assert.equal(s.messages, 3);
  assert.equal(s.started, 2);
});

test("an SSE flow: each event a run; the stream ends and comes back with Last-Event-ID", opts, async () => {
  await until("two runs of events", async () => ((await runsOf("events")).length >= 2 ? true : null));
  assert.equal(sseSeen[0], undefined);
  assert.ok(sseSeen.includes("1"), `reconnected with Last-Event-ID: 1 (${JSON.stringify(sseSeen)})`);
  const runs = await runsOf("events");
  for (const r of runs) assert.deepEqual(await tagsOf(r.id), ["websocket"], r.id);
  const s = await until("the stream shows connected again", async () => {
    const x = (await socketsNow()).find((y) => y.flow === "events");
    return x?.state === "connected" && x.lastEventId === "2" ? x : null;
  });
  assert.equal(s.protocol, "sse");
});

test("undeploying a flow closes its connection; the other is held on", opts, async () => {
  const before = wsSockets.size;
  assert.ok(before >= 1);
  const del = await api("/v1/workspaces/desk/source", { method: "DELETE", body: JSON.stringify({ path: "flows/feed.md" }) });
  assert.equal(del.status, 200, await del.text());
  await until("the WebSocket far end sees it close", async () => wsSockets.size === 0);
  await until("feed is gone from the triggers' sockets", async () => !(await socketsNow()).some((x) => x.flow === "feed"));
  const events = (await socketsNow()).find((x) => x.flow === "events");
  assert.equal(events?.state, "connected");
});
