// The run socket (FOL-687) against the real server: the built dashboard
// started the way the image starts it (serve.mts), a real WebSocket, the real
// routes behind it. No model call.
//
//   start a run over the socket, follow it to its end   (a flow that fails at once)
//   follow a parked run, approve its gate, answer, stop  (the gate and the end)
//   a plain GET is 426; a cookie or no key cannot open it; an unknown project is 404
//
// Needs `npx next build` first; opt-in like the other e2e files:
//
//   FOLDRUN_API_E2E=1 node --import ./tests/register.mjs --test tests/run-socket-e2e.test.ts

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { WebSocket } from "ws";

const ROOT = path.join(import.meta.dirname, "..");
const enabled = process.env.FOLDRUN_API_E2E === "1";
const opts = { skip: enabled ? false : "set FOLDRUN_API_E2E=1 to run (starts a server)" };

let server: ChildProcess | null = null;
let port = 0;
let base = "";
let token = "";
let data = "";
let log = "";
let coldStart = 0;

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

/** A key, stored the way the server stores them (as api-e2e.test.ts writes one). */
function writeKey(dir: string): string {
  const key = `mda_${crypto.randomBytes(24).toString("hex")}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "keys.json"),
    JSON.stringify([{ id: crypto.randomBytes(6).toString("hex"), hash: crypto.createHash("sha256").update(key).digest("hex"), prefix: key.slice(0, 12), label: "socket-e2e", tenant: "default", createdAt: new Date().toISOString(), revokedAt: null }]),
    { mode: 0o600 },
  );
  return key;
}

const api = (p: string, init: RequestInit = {}) =>
  fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers } });

type Frame = Record<string, any>;

/** A socket and the frames it has had, with a wait for the next that matches. */
async function open(ws = "desk", headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
  const sock = new WebSocket(`ws://127.0.0.1:${port}/v1/workspaces/${ws}/socket`, ["foldrun.runs.v1"], { headers });
  const frames: Frame[] = [];
  const waiters: { match: (f: Frame) => boolean; resolve: (f: Frame) => void }[] = [];
  sock.on("message", (m) => {
    const f = JSON.parse(String(m));
    frames.push(f);
    for (const w of [...waiters]) if (w.match(f)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(f); }
  });
  await new Promise<void>((resolve, reject) => { sock.once("open", () => resolve()); sock.once("error", reject); sock.once("unexpected-response", (_q, res) => reject(new Error(`HTTP ${res.statusCode}`))); });
  const next = (match: (f: Frame) => boolean, ms = 30_000) =>
    new Promise<Frame>((resolve, reject) => {
      const had = frames.find(match);
      if (had) return resolve(had);
      const t = setTimeout(() => reject(new Error(`no such frame in ${ms} ms; had ${JSON.stringify(frames).slice(-2000)}`)), ms);
      waiters.push({ match, resolve: (f) => { clearTimeout(t); resolve(f); } });
    });
  const send = (f: Frame) => sock.send(JSON.stringify(f));
  return { sock, frames, next, send, reply: (id: string) => next((f) => f.type === "reply" && f.id === id) };
}

/** The handshake's HTTP refusal, when it is one. */
function refused(headers: Record<string, string>, ws = "desk"): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(`ws://127.0.0.1:${port}/v1/workspaces/${ws}/socket`, ["foldrun.runs.v1"], { headers });
    sock.once("unexpected-response", (_q, res) => { resolve(res.statusCode ?? 0); res.resume(); });
    sock.once("open", () => { sock.close(); reject(new Error("it opened")); });
    sock.once("error", () => {});
  });
}

before(async () => {
  if (!enabled) return;
  if (!fs.existsSync(path.join(ROOT, ".next"))) throw new Error("the dashboard is not built — run `npx next build` first");
  data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-socket-"));
  token = writeKey(path.join(data, "store"));
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "serve.mts"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), FOLDRUN_DATA: path.join(data, "store"), FOLDRUN_DISABLE_SCHEDULER: "1", FOLDRUN_IN_PROCESS_ACK: "1", FOLDRUN_DEV_NO_AUTH: "", FOLDRUN_SKIP_BREACH_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (d) => (log += d));
  server.stderr?.on("data", (d) => (log += d));
  const deadline = Date.now() + 60_000;
  for (;;) {
    // A bare TCP connect, no HTTP request: the first request this server sees is the
    // handshake below (Node passes an upgrade on only to a server with a listener then).
    try {
      await new Promise<void>((resolve, reject) => {
        const c = net.connect(port, "127.0.0.1", () => { c.destroy(); resolve(); });
        c.once("error", reject);
      });
      break;
    } catch {
      if (server.exitCode !== null) throw new Error(`the server exited: ${log.slice(-2000)}`);
      if (Date.now() > deadline) throw new Error("the server never came up");
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  // The very first request: a handshake (the project is not there yet, so the door refuses it 404).
  coldStart = await refused({ authorization: `Bearer ${token}` });
  const deployed = await api("/v1/workspaces/desk/deploy", {
    method: "POST",
    body: JSON.stringify({
      files: [
        { path: "AGENTS.md", content: "---\nname: desk\n---\n\nA desk.\n" },
        { path: "agents/writer/agent.md", content: "---\nname: writer\n---\n\nWrite.\n" },
        { path: "flows/go.md", content: "---\nname: go\ntrigger: manual\n---\n\n1. [[writer]] — go\n" },
      ],
    }),
  });
  assert.equal(deployed.status, 200, await deployed.text());
  // No model call: the agent the flow names is taken away, so its run fails at once.
  fs.rmSync(path.join(data, "store/default/workspaces/desk/agents/writer"), { recursive: true, force: true });
});

after(async () => {
  if (server && server.exitCode === null) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { server?.kill("SIGKILL"); resolve(); }, 12_000);
      server!.once("exit", () => { clearTimeout(t); resolve(); });
      server!.kill("SIGTERM");
    });
  }
  if (data) fs.rmSync(data, { recursive: true, force: true });
});

test("a handshake as the server's very first request reaches the door; a plain GET is 426; a cookie, no key, a bad key, an unknown project are refused", opts, async () => {
  assert.equal(coldStart, 404, "the first request after start, a handshake for a project not yet deployed, was the door's refusal — not a hang-up");
  const plain = await api("/v1/workspaces/desk/socket");
  assert.equal(plain.status, 426);
  // In the API's error body (inside `error` from API 2026-11-22, beside it on an older pin).
  const body = await plain.json();
  const how = typeof body.error === "object" ? body.error : body;
  assert.equal(how.protocol, "foldrun.runs.v1");
  assert.equal(how.asyncapi, "/v1/asyncapi.json");
  assert.equal(await refused({}), 401);
  assert.equal(await refused({ cookie: "foldrun_session=anything" }), 401);
  assert.equal(await refused({ authorization: "Bearer mda_not_a_key" }), 401);
  assert.equal(await refused({ authorization: `Bearer ${token}` }, "no-such-project"), 404);
  // The AsyncAPI document carries the socket's channel.
  const doc = await (await fetch(`${base}/v1/asyncapi.json`)).json();
  assert.equal(doc.channels.socket.address, "/v1/workspaces/{workspace}/socket");
});

test("start over the socket: the route's answer comes back, the run is followed to its end", opts, async () => {
  const s = await open();
  const hello = await s.next((f) => f.type === "hello");
  assert.equal(hello.protocol, "foldrun.runs.v1");
  s.send({ type: "start", id: "s1", flow: "go", body: { task: "over the socket" }, idempotencyKey: "socket-e2e-start-1" });
  const started = await s.reply("s1");
  assert.equal(started.status, 200, JSON.stringify(started));
  const runId = started.body.runId as string;
  assert.match(runId, /^run-/);
  const firstRun = await s.next((f) => f.type === "event" && f.run === runId && f.event === "run");
  assert.equal(firstRun.data.id ?? firstRun.data.runId, runId);
  const end = await s.next((f) => f.type === "end" && f.run === runId, 60_000);
  assert.equal(end.reason, "done");
  assert.ok(s.frames.some((f) => f.type === "event" && f.run === runId && f.event === "done"), "the stream's done came through");
  const got = await (await api(`/v1/workspaces/desk/runs/${runId}`)).json();
  assert.equal(got.status, "failed");

  // The same Idempotency-Key replays the first answer: no second run.
  s.send({ type: "start", id: "s2", flow: "go", body: { task: "over the socket" }, idempotencyKey: "socket-e2e-start-1", follow: false });
  const again = await s.reply("s2");
  assert.equal(again.body.runId, runId, JSON.stringify(again));
  s.sock.close();
});

test("a parked run: follow it, approve its gate, a wrong answer is the route's refusal, stop ends the follow", opts, async () => {
  const runsDir = path.join(data, "store/default/workspaces/desk/runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const now = new Date().toISOString();
  const step = (agent: string, ask: string) => ({
    agent, instruction: `${agent} does its thing`, group: 1, optional: false, approve: true, ask,
    status: "awaiting-approval", events: [{ t: now, type: "info", text: `waiting for an answer: ${ask}` }], result: null, costUsd: 0,
  });
  const runId = "run-socket-e2e-gate";
  fs.writeFileSync(path.join(runsDir, `${runId}.json`), JSON.stringify({ id: runId, flow: "go", status: "awaiting-approval", startedAt: now, finishedAt: null, steps: [step("writer", "Ship it?"), step("mailer", "Send it?")] }, null, 2));

  const s = await open();
  s.send({ type: "follow", id: "f1", run: runId });
  const first = await s.next((f) => f.type === "event" && f.run === runId && f.event === "run");
  assert.equal(first.data.status, "awaiting-approval");

  s.send({ type: "approve", id: "a1", run: runId, body: { decision: "approve", step: 0, note: "from the socket" } });
  const approved = await s.reply("a1");
  assert.equal(approved.status, 200, JSON.stringify(approved));
  const record = JSON.parse(fs.readFileSync(path.join(runsDir, `${runId}.json`), "utf8"));
  assert.equal(record.steps[0].status === "awaiting-approval", false, "the gate was decided on disk");
  s.send({ type: "approve", id: "a2", run: runId, body: { decision: "approve", step: 0 } });
  assert.equal((await s.reply("a2")).status, 409, "deciding it twice is the route's 409, over the socket");

  s.send({ type: "answer", id: "q1", run: runId, body: { question: "q-none", answer: "yes" } });
  const answered = await s.reply("q1");
  assert.ok(answered.status >= 400 && answered.status < 500, JSON.stringify(answered));

  s.send({ type: "get", id: "g1", run: runId });
  assert.equal((await s.reply("g1")).status, 200);

  s.send({ type: "stop", id: "x1", run: runId });
  const stopped = await s.reply("x1");
  assert.equal(stopped.status, 200, JSON.stringify(stopped));
  const end = await s.next((f) => f.type === "end" && f.run === runId, 60_000);
  assert.equal(end.reason, "done", JSON.stringify(end));
  s.sock.close();
});

test("the CLI's --ws follows a run over this socket (foldrun logs --follow --ws)", opts, async () => {
  const cli = path.join(ROOT, "../foldrun-cli/bin/foldrun.mjs");
  const started = await (await api("/v1/workspaces/desk/flows/go/run", { method: "POST", body: "{}" })).json();
  const r = spawnSync(process.execPath, [cli, "logs", started.runId, "--to", "desk", "--follow", "--ws", "--url", base, "--token", token], {
    encoding: "utf8",
    env: { ...process.env, FOLDRUN_HOME: "/nonexistent/foldrun-home", FOLDRUN_URL: "", FOLDRUN_TOKEN: "", NO_COLOR: "1" },
    timeout: 60_000,
  });
  const out = r.stdout + r.stderr;
  assert.match(out, /failed/, out);
  assert.doesNotMatch(out, /did not open a WebSocket|socket → HTTP/, out);
});

test("SIGTERM closes open sockets with 1001 (reconnect), as a rolling deploy does", opts, async () => {
  const s = await open();
  await s.next((f) => f.type === "hello");
  const closed = new Promise<number>((resolve) => s.sock.once("close", (code) => resolve(code)));
  server!.kill("SIGTERM");
  assert.equal(await closed, 1001);
  await new Promise<void>((resolve) => (server!.exitCode !== null ? resolve() : server!.once("exit", () => resolve())));
});
