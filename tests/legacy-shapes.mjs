// The old routes cloudhost and cloudagent called in production (6-19 Dec
// 2026, A-route-callers.md: 54 operations), as one fixed sequence, so the
// same calls can be made against production's code (v2026.12.15.3, before
// the rename) and against this build's R1 aliases, and the answers compared.
//
// Recorded once against production's code into
// tests/fixtures/legacy-prod-shapes.json (`node tests/legacy-shapes.mjs
// record <web dir of v2026.12.15.3> <out.json>`). tests/legacy-shapes-e2e.test.ts
// replays it against this build two ways: the old paths against that
// recording (nothing a caller reads may go missing: `structural`), and the
// old paths against this build's own new paths (byte for byte: the alias
// adds nothing). No model is called: the agent steps run a command, and the
// model address is a closed local port.
//
// Plain JavaScript on purpose: the recording runs from this file against an
// older checkout that has none of this repository's TypeScript.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { legacyTarget } from "../server/legacy-paths.ts";

/** Who calls with what (prod, 20 Dec 2026, read-only): cloudhost's API keys
 *  are pinned to 2026-11-22, cloudagent's to 2026-11-30; a signed-in browser
 *  or an unpinned key sends nothing; CLIs up to 64 send 2026-10-01, 65 and
 *  later 2026-12-14. */
export const CASES = [
  { name: "pin-2026-11-22", slug: "p1122", pin: "2026-11-22" },
  { name: "pin-2026-11-30", slug: "p1130", pin: "2026-11-30" },
  { name: "unpinned", slug: "none", pin: null },
  { name: "header-2026-10-01", slug: "h1001", pin: null, header: "2026-10-01" },
  { name: "header-2026-12-14", slug: "h1214", pin: null, header: "2026-12-14" },
];

const files = (p) => [
  { path: "AGENTS.md", content: `---\nname: ${p}\n---\n\nA desk for the old routes. No model.\n` },
  { path: "agents/shell/agent.md", content: "---\nname: shell\ntools: [code]\n---\n\nRuns a command.\n" },
  { path: "flows/go.md", content: "---\nname: go\ntrigger: manual\n---\n\n1. [[shell]] — say hello\n   run: echo legacy-ok\n" },
  { path: "flows/hooked.md", content: "---\nname: hooked\ntrigger: webhook\n---\n\n1. [[shell]] — echo the delivery\n   run: echo hook-ok\n" },
];

/** A .tar.gz of one small file, as `foldrun snapshot push` sends. */
function snapshotArchive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-snap-"));
  fs.writeFileSync(path.join(dir, "README.md"), "snapshot\n");
  const out = spawnSync("tar", ["-czf", "-", "-C", dir, "README.md"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  fs.rmSync(dir, { recursive: true, force: true });
  return out.stdout;
}

/** The sequence for one case, in project `p`. `ctx` carries ids between calls. */
export function sequence(p) {
  const w = `/v1/workspaces/${p}`;
  const run = (ctx) => `${w}/runs/${ctx.runId ?? "none"}`;
  return [
    { op: "POST /v1/workspaces", path: "/v1/workspaces", method: "POST", body: { name: p, files: files(p).slice(0, 1) } },
    { op: "POST /v1/workspaces/{workspace}/deploy", path: `${w}/deploy`, method: "POST", body: { files: files(p) } },
    { op: "GET /v1/workspaces", path: "/v1/workspaces" },
    { op: "GET /v1/workspaces/{workspace}", path: w },
    { op: "GET /v1/workspaces/{workspace}/agents", path: `${w}/agents` },
    { op: "POST /v1/workspaces/{workspace}/agents", path: `${w}/agents`, method: "POST", body: { name: "helper", description: "Helps." } },
    { op: "GET /v1/workspaces/{workspace}/check", path: `${w}/check` },
    { op: "GET /v1/workspaces/{workspace}/vocabulary", path: `${w}/vocabulary` },
    { op: "GET /v1/workspaces/{workspace}/hooks", path: `${w}/hooks` },
    { op: "GET /v1/workspaces/{workspace}/source", path: `${w}/source` },
    { op: "GET /v1/workspaces/{workspace}/source?path", path: `${w}/source?path=AGENTS.md` },
    { op: "PUT /v1/workspaces/{workspace}/source", path: `${w}/source`, method: "PUT", body: { path: "agents/extra/agent.md", content: "---\nname: extra\n---\n\nExtra.\n" } },
    { op: "PATCH /v1/workspaces/{workspace}/source", path: `${w}/source`, method: "PATCH", body: { from: "agents/extra/agent.md", to: "agents/spare/agent.md" } },
    { op: "DELETE /v1/workspaces/{workspace}/source", path: `${w}/source`, method: "DELETE", body: { path: "agents/spare/agent.md" } },
    { op: "PATCH /v1/workspaces/{workspace}/flows/{flow}", path: `${w}/flows/go`, method: "PATCH", body: { trigger: { trigger: "schedule", schedule: "0 9 * * 1" } } },
    { op: "POST /v1/workspaces/{workspace}/flows/{flow}/run", path: `${w}/flows/go/run?wait=true&timeout=120`, method: "POST", body: {}, keep: (b, ctx) => { ctx.runId = b?.id ?? b?.runId ?? b?.run?.id; } },
    { op: "GET /v1/workspaces/{workspace}/runs", path: `${w}/runs` },
    { op: "GET /v1/workspaces/{workspace}/runs/{runId}", path: run },
    { op: "GET /v1/workspaces/{workspace}/runs/{runId}/files", path: (ctx) => `${run(ctx)}/files` },
    { op: "GET /v1/workspaces/{workspace}/runs/{runId}/archive", path: (ctx) => `${run(ctx)}/archive`, binary: true },
    { op: "GET /v1/workspaces/{workspace}/runs/{runId}/stream", path: (ctx) => `${run(ctx)}/stream`, stream: true },
    { op: "GET /v1/workspaces/{workspace}/runs/{runId}/live", path: (ctx) => `${run(ctx)}/live` },
    // The agent run would try a model it cannot reach for minutes, writing as
    // it goes: stopped at once, so what follows reads the same every time.
    { op: "POST /v1/workspaces/{workspace}/agents/{agent}/run", path: `${w}/agents/shell/run`, method: "POST", body: { task: "say hello", context: "c1" }, only: ["status"], keep: (b, ctx) => { ctx.agentRun = b?.runId ?? b?.id; } },
    { op: "POST /v1/workspaces/{workspace}/runs/{runId}/stop", path: (ctx) => `${w}/runs/${ctx.agentRun ?? "none"}/stop`, method: "POST", body: {}, settle: 3000 },
    { op: "GET /v1/workspaces/{workspace}/sessions", path: `${w}/sessions` },
    { op: "GET /v1/workspaces/{workspace}/sessions/{context}/messages", path: `${w}/sessions/c1/messages?waiting=1` },
    { op: "POST /v1/workspaces/{workspace}/sessions/{context}/owner", path: `${w}/sessions/k1/owner`, method: "POST", body: {}, person: true },
    { op: "POST /v1/workspaces/{workspace}/shared-agent/seen", path: `${w}/shared-agent/seen`, method: "POST", body: {}, person: true },
    { op: "GET /v1/workspaces/{workspace}/shared-agent/stream", path: `${w}/shared-agent/stream`, stream: true, person: true },
    { op: "POST /v1/workspaces/{workspace}/hooks/{flow}/test", path: `${w}/hooks/hooked/test`, method: "POST", body: {} },
    { op: "GET /v1/workspaces/{workspace}/observe", path: `${w}/observe` },
    { op: "GET /v1/workspaces/{workspace}/history", path: `${w}/history`, keep: (b, ctx) => { ctx.revision = b?.revisions?.at(-1)?.id; } },
    { op: "GET /v1/workspaces/{workspace}/repo", path: `${w}/repo` },
    { op: "GET /v1/workspaces/{workspace}/runtimes", path: `${w}/runtimes` },
    { op: "POST /v1/workspaces/{workspace}/snapshots", path: `${w}/snapshots`, method: "POST", raw: snapshotArchive, type: "application/gzip" },
    { op: "POST /v1/workspaces/{workspace}/restore", path: `${w}/restore`, method: "POST", body: (ctx) => ({ to: ctx.revision ?? "none", dryRun: true }) },
    { op: "PUT /v1/workspaces/{workspace}/storage", path: `${w}/storage?path=in/a.txt`, method: "PUT", raw: () => Buffer.from("hi"), type: "text/plain" },
    { op: "GET /v1/workspaces/{workspace}/storage", path: `${w}/storage` },
    { op: "POST /v1/workspaces/{workspace}/storage/upload-url", path: `${w}/storage/upload-url`, method: "POST", body: { path: "in/a.txt", sha: "0".repeat(64), size: 2 } },
    { op: "POST /v1/workspaces/{workspace}/storage", path: `${w}/storage`, method: "POST", body: { path: "in/a.txt", sha: "0".repeat(64), size: 2 } },
    { op: "GET /v1/workspaces/{workspace}/storage/download", path: `${w}/storage/download?path=in/a.txt` },
    { op: "GET /v1/workspaces/{workspace}/storage/preview", path: `${w}/storage/preview?path=in/a.txt` },
    { op: "POST /v1/workspaces/{workspace}/assistant", path: `${w}/assistant`, method: "POST", body: { messages: [{ role: "user", content: "hello" }] }, stream: true, only: ["status"] },
    { op: "GET /v1/account", path: "/v1/account" },
    { op: "GET /v1/account/agents-md", path: "/v1/account/agents-md" },
    { op: "GET /v1/account/api", path: "/v1/account/api" },
    { op: "GET /v1/account/beta", path: "/v1/account/beta" },
    { op: "PUT /v1/account/beta", path: "/v1/account/beta", method: "PUT", body: { beta: false } },
    { op: "GET /v1/account/flags", path: "/v1/account/flags" },
    { op: "GET /v1/account/model", path: "/v1/account/model" },
    { op: "GET /v1/account/usage", path: "/v1/account/usage" },
    { op: "GET /v1/account/usage/compute", path: "/v1/account/usage/compute" },
    { op: "GET /v1/account/usage/history", path: "/v1/account/usage/history" },
    { op: "GET /v1/account/usage/rates", path: "/v1/account/usage/rates" },
    ...["skills", "tools", "hooks", "knowledge", "memory", "gallery"].map((k) => ({ op: "GET /v1/library/{kind}", path: `/v1/library/${k}` })),
    { op: "DELETE /v1/workspaces/{workspace}", path: w, method: "DELETE" },
  ];
}

/** Every operation the sequence covers, as A-route-callers.md names them. */
export const OPERATIONS = [...new Set(sequence("x").map((s) => s.op.replace(/\?path$/, "")))].filter((op) => op !== "PUT /v1/workspaces/{workspace}/storage");

async function readStream(res, ms) {
  const reader = res.body.getReader();
  const chunks = [];
  const stop = setTimeout(() => reader.cancel().catch(() => {}), ms);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
  } catch { /* cancelled at the deadline */ }
  clearTimeout(stop);
  return Buffer.concat(chunks).toString("utf8");
}

/** The person and the key a case calls with: the first sign-up on the
 *  install (its setup token), and an admin API key that person makes, as
 *  cloudhost's four are. Both speak 2026-12-14 here, what production
 *  answered, so neither server reads a newer request field. */
export async function signIn(base) {
  const v = { "content-type": "application/json", "foldrun-version": "2026-12-14", origin: base };
  const signup = await fetch(`${base}/v1/auth/signup`, { method: "POST", headers: v, body: JSON.stringify({ email: "legacy@example.test", password: "correct horse battery staple", account: "legacy", setup: SETUP }) });
  if (signup.status !== 200) throw new Error(`sign-up: ${signup.status} ${await signup.text()}`);
  const cookie = signup.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const minted = await fetch(`${base}/v1/keys`, { method: "POST", headers: { ...v, cookie }, body: JSON.stringify({ label: "legacy-shapes", role: "admin" }) });
  const body = await minted.json();
  if (minted.status !== 200 || !body.key) throw new Error(`key: ${minted.status} ${JSON.stringify(body)}`);
  return { cookie, key: body.key };
}

/** One case: pin (through the old path), then the sequence. Raw answers. */
/** The new path for one in the sequence, its query kept. */
const newPath = (p) => {
  const [pathname, query] = p.split("?");
  return (legacyTarget(pathname) ?? pathname) + (query ? `?${query}` : "");
};

/** `newPaths`: the same calls on the new routes. A caller with no header and
 *  no pin gets the alias's 2026-12-14 on an old path; on a new one the same
 *  version is asked for by header. */
export async function capture(base, who, c, previousPin = undefined, { newPaths = false } = {}) {
  const auth = { authorization: `Bearer ${who.key}` };
  const pin = await fetch(`${base}/v1/account/api`, { method: "PATCH", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ version: c.pin }) });
  if (pin.status !== 200) throw new Error(`pin ${c.pin}: ${pin.status} ${await pin.text()}`);
  // The gate's profile cache (30 s) must see a new pin.
  if (c.pin !== previousPin) await new Promise((r) => setTimeout(r, 31_000));
  const ctx = {};
  const out = [];
  for (const s of sequence(`legacy-${c.slug}`)) {
    const asked = typeof s.path === "function" ? s.path(ctx) : s.path;
    const p = newPaths ? newPath(asked) : asked;
    // A person's session has no pin: through an alias it gets 2026-12-14 too.
    const header = c.header ?? (newPaths && (!c.pin || s.person) ? "2026-12-14" : undefined);
    const headers = { ...(s.person ? { cookie: who.cookie, origin: base } : auth), ...(header ? { "foldrun-version": header } : {}) };
    let body;
    if (s.raw) { body = s.raw(); headers["content-type"] = s.type; }
    else if (s.body !== undefined) { body = JSON.stringify(typeof s.body === "function" ? s.body(ctx) : s.body); headers["content-type"] = "application/json"; }
    const res = await fetch(`${base}${p}`, { method: s.method ?? "GET", headers, body });
    const type = res.headers.get("content-type") ?? "";
    let text;
    if (s.stream) text = await readStream(res, 3000);
    else if (s.binary && res.status === 200) text = `<${type.split(";")[0]} ${(await res.arrayBuffer()).byteLength > 0 ? "bytes" : "empty"}>`;
    else text = await res.text();
    if (s.keep) { try { s.keep(JSON.parse(text), ctx); } catch { /* not JSON */ } }
    // A call that starts model work (an agent run, the assistant) is
    // compared on its status and type alone: what follows depends on a
    // model this test never reaches.
    if (s.only) text = "<not compared>";
    if (s.settle) await new Promise((r) => setTimeout(r, s.settle));
    out.push({ op: s.op, method: s.method ?? "GET", status: res.status, version: res.headers.get("foldrun-version"), type: type.split(";")[0], body: text });
  }
  return out;
}

/** What may differ between two servers answering the same calls: ids,
 *  times, durations, the address and the data folder. Everything else is
 *  compared byte for byte. Tokens are numbered in order of appearance, so
 *  "the run id this call returned" still has to be the one the next call
 *  names. */
export function normalize(records, { base = "", data = "" } = {}) {
  let ids;
  const token = (t, kind) => {
    if (!ids.has(t)) ids.set(t, `<${kind}${ids.size + 1}>`);
    return ids.get(t);
  };
  const scrub = (s) => {
    if (base) s = s.split(base).join("<base>");
    if (data) s = s.split(data).join("<data>");
    return s
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/today is \d{4}-\d{2}-\d{2}/g, "today is <day>")
      .replace(/\br-[a-z0-9]{6,}-[a-z0-9]{4,}\b/g, (t) => token(t, "rev"))
      .replace(/\b(req_fr_)[A-Za-z0-9_-]{8,}/g, (t) => token(t, "req"))
      .replace(/\b[0-9a-f]{12,}\b/g, (t) => token(t, "id"))
      .replace(/\b(run|ctx|snap|job|evt|ses|msg|conv|key|tok)[_-][A-Za-z0-9_-]{6,}/g, (t) => token(t, "id"))
      .replace(/\b[A-Za-z0-9_-]{22,}\b/g, (t) => (/[0-9]/.test(t) && /[A-Za-z]/.test(t) ? token(t, "id") : t));
  };
  const timeKeys = /^(ms|durationMs|elapsedMs|took|tookMs|seconds|startedAtMs|endedAtMs|at|ts|time|lastSeen|bytes|compressedBytes|size|storageBytes|runsBytes|sourceBytes|filesBytes)$/;
  const numbers = (v) => {
    if (Array.isArray(v)) return v.map(numbers);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "number" && (timeKeys.test(k) || /(At|Ms|Sec|Seconds)$/.test(k)) ? "<n>" : k === "seconds" && x && typeof x === "object" ? "<seconds>" : numbers(x)]));
    return v;
  };
  return records.map((r) => {
    ids = new Map(); // numbered per answer: one id more in an earlier answer shifts nothing here
    let body = r.body;
    try { body = JSON.stringify(numbers(JSON.parse(body))); } catch { /* not JSON: as text */ }
    return { ...r, body: scrub(body) };
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const SETUP = "legacy-shapes-setup-token-0123456789";

/** A built web checkout on a fresh store, as api-e2e boots it; with `db`, on
 *  that (empty) Postgres database too, which the session-message routes need. */
export async function boot(webDir, { db = "" } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-legacy-"));
  const store = path.join(data, "store");
  fs.mkdirSync(store, { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const closed = await freePort();
  const server = spawn("npx", ["next", "start", "-p", String(port)], {
    cwd: webDir,
    env: {
      ...process.env,
      FOLDRUN_DATA: store,
      FOLDRUN_DATABASE_URL: db,
      FOLDRUN_DATABASE_PASSWORD: db ? decodeURIComponent(new URL(db).password) : "",
      FOLDRUN_REDIS_URL: "",
      FOLDRUN_DISABLE_SCHEDULER: "1",
      FOLDRUN_IN_PROCESS_ACK: "1",
      FOLDRUN_DEV_NO_AUTH: "",
      FOLDRUN_SKIP_BREACH_CHECK: "1",
      FOLDRUN_SETUP_TOKEN: SETUP,
      FOLDRUN_SECRET_KEY: "legacy-shapes-install-key",
      FOLDRUN_API_LEGACY_SUNSET: "2099-01-01",
      // Nothing may reach a model or this machine's own login.
      ANTHROPIC_API_KEY: "sk-ant-legacy-shapes-not-a-key",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${closed}`,
      CLAUDE_CODE_OAUTH_TOKEN: "",
    },
    // LEGACY_SHAPES_LOG=<file>: the server's output, to see why a call failed.
    stdio: process.env.LEGACY_SHAPES_LOG ? ["ignore", fs.openSync(`${process.env.LEGACY_SHAPES_LOG}.${port}`, "w"), fs.openSync(`${process.env.LEGACY_SHAPES_LOG}.${port}`, "a")] : "ignore",
  });
  const deadline = Date.now() + 120_000;
  for (;;) {
    try { await fetch(`${base}/v1/version`); break; } catch {
      if (Date.now() > deadline || server.exitCode !== null) { server.kill("SIGKILL"); throw new Error(`${webDir}: the server never came up`); }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const stop = async () => {
    if (server.exitCode === null) await new Promise((resolve) => { const t = setTimeout(() => { server.kill("SIGKILL"); resolve(); }, 10_000); server.once("exit", () => { clearTimeout(t); resolve(); }); server.kill("SIGTERM"); });
    fs.rmSync(data, { recursive: true, force: true });
  };
  return { base, data, stop };
}

/** Every case against one built checkout, normalized. */
export async function captureAll(webDir, opts = {}) {
  const s = await boot(webDir, opts);
  try {
    const who = await signIn(s.base);
    const out = {};
    let pin;
    for (const c of CASES) { out[c.name] = normalize(await capture(s.base, who, c, pin, opts), s); pin = c.pin; }
    return out;
  } finally {
    await s.stop();
  }
}

/** Where two recordings differ, one line per answer. */
export function differences(expected, actual) {
  const out = [];
  for (const c of CASES) {
    const a = expected[c.name] ?? [], b = actual[c.name] ?? [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i], y = b[i];
      if (!x || !y || x.op !== y.op) { out.push(`${c.name} #${i}: ${x?.op} / ${y?.op}`); continue; }
      for (const f of ["status", "version", "type", "body"]) if (x[f] !== y[f]) out.push(`${c.name} ${x.op} ${f}: ${String(x[f]).slice(0, 4000)}\n  now: ${String(y[f]).slice(0, 4000)}`);
    }
  }
  return out;
}

/** What a client could break on, between a recording and now: a status, a
 *  Foldrun-Version or a content type that changed, or a field that went
 *  missing or changed its JSON type. Added fields and changed values are
 *  not breaks (the API's additive rule); `differences` lists those. */
/** An answer's shape: its fields and their JSON types, an array as its
 *  first item. What `structural` compares; what the fixture keeps. */
export function shapeOf(text) {
  let v;
  try { v = JSON.parse(text); } catch { return "text"; }
  const of = (x) => {
    if (x === null) return "null";
    if (Array.isArray(x)) return x.length ? [of(x[0])] : [];
    if (typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, of(y)]));
    return typeof x;
  };
  return of(v);
}

export function structural(expected, actual) {
  const out = [];
  const kind = (v) => (v === "null" ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : v);
  const walk = (x, y, at, acc) => {
    if (x === "null" || y === "null") return; // a null beside a value is data, not shape
    if (kind(x) !== kind(y)) return acc.push(`${at || "."}: ${kind(x)} -> ${kind(y)}`);
    if (Array.isArray(x)) { if (x.length && y.length) walk(x[0], y[0], `${at}[0]`, acc); return; }
    if (kind(x) !== "object") return;
    for (const k of Object.keys(x)) {
      if (!Object.hasOwn(y, k)) acc.push(`${at}.${k}: missing`);
      else walk(x[k], y[k], `${at}.${k}`, acc);
    }
  };
  for (const c of CASES) {
    (expected[c.name] ?? []).forEach((x, i) => {
      const y = actual[c.name]?.[i];
      if (!y || x.op !== y.op) return out.push(`${c.name} #${i}: ${x.op} / ${y?.op}`);
      const acc = [];
      for (const f of ["status", "version", "type"]) if (x[f] !== y[f]) acc.push(`${f}: ${x[f]} -> ${y[f]}`);
      walk(x.shape ?? shapeOf(x.body), y.shape ?? shapeOf(y.body), "", acc);
      if (acc.length) out.push(`${c.name} ${x.op}: ${acc.join("; ")}`);
    });
  }
  return out;
}

const cli = process.argv[2];
if (import.meta.url === `file://${process.argv[1]}` && cli === "record") {
  const [, , , webDir, outFile, db] = process.argv;
  const cases = await captureAll(path.resolve(webDir), { db });
  fs.writeFileSync(outFile, JSON.stringify({ recordedFrom: "v2026.12.15.3 (web e1f0243, platform be7e71d, core deb6f9e)", database: Boolean(db), operations: OPERATIONS, cases }, null, 1) + "\n");
  console.log(`recorded ${Object.values(cases).flat().length} answers to ${outFile}`);
}
/** `shapes <recording> <fixture>`: a recording as the fixture keeps it, each answer's shape and no values. */
if (import.meta.url === `file://${process.argv[1]}` && cli === "shapes") {
  const [, , , recordedFile, outFile] = process.argv;
  const r = JSON.parse(fs.readFileSync(recordedFile, "utf8"));
  const cases = Object.fromEntries(Object.entries(r.cases).map(([k, v]) => [k, v.map(({ body, ...rest }) => ({ ...rest, shape: shapeOf(body) }))]));
  fs.writeFileSync(outFile, JSON.stringify({ ...r, cases }) + "\n");
}
if (import.meta.url === `file://${process.argv[1]}` && cli === "compare") {
  const [, , , recorded, webDir, db] = process.argv;
  const expected = JSON.parse(fs.readFileSync(recorded, "utf8")).cases;
  const actual = await captureAll(path.resolve(webDir), { db, newPaths: process.env.LEGACY_SHAPES_NEW === "1" });
  // LEGACY_SHAPES_SAVE=<file>: this build's answers too, to read a difference whole.
  if (process.env.LEGACY_SHAPES_SAVE) fs.writeFileSync(process.env.LEGACY_SHAPES_SAVE, JSON.stringify({ cases: actual }, null, 1));
  const diffs = differences(expected, actual);
  const breaks = structural(expected, actual);
  console.log(`structural breaks: ${breaks.length}\n${breaks.join("\n")}\n\ndifferences: ${diffs.length}`);
  process.exitCode = diffs.length ? 1 : 0;
}
