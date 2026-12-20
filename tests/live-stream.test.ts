// GET …/runs/<id>/live/stream (FOL-659): each new frame of a step's browser
// as a server-sent event, inline, so an integrator shows it live without
// polling GET …/live?agent=. Two frames stream in order, an end follows the
// browser closing, a reconnect with Last-Event-ID does not get what it has,
// a finished run ends the stream with `done`, nothing held on a finished run
// is 204 as on the JPEG route, and a revoked key's open stream ends.
//
//   node --import ./tests/register.mjs --test tests/live-stream.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-live-stream-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const TENANT = "acme";
const WS = "desk";
const ws = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(ws, "runs"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.mkdirSync(path.join(DATA, TENANT, "workspaces", "other"), { recursive: true });
fs.writeFileSync(path.join(DATA, TENANT, "workspaces", "other", "AGENTS.md"), "---\nname: other\n---\n");
const writeRun = (id: string, status: string) =>
  fs.writeFileSync(path.join(ws, "runs", `${id}.json`), JSON.stringify({ id, flow: "f", status, startedAt: "2026-12-04T00:00:00Z", steps: [] }));

const { NextRequest } = await import("next/server");
const { createApiKey, revokeApiKey, listApiKeys } = await import("../server/auth.ts");
const { putLiveFrame, endLiveFrame } = await import("@/platform/live-view");
const { setLiveAccessMsForTests, parseLiveEventId } = await import("../server/live-stream.ts");
const route = await import("../app/v1/projects/[workspace]/runs/[runId]/live/stream/route.ts");
const jpegRoute = await import("../app/v1/projects/[workspace]/runs/[runId]/live/route.ts");

const { key } = await createApiKey(TENANT, "integrator", "admin@acme.test", undefined, "viewer");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, n + 1, 0xff, 0xd9]);
let clock = Date.parse("2026-12-04T00:00:00Z");
const frame = (runId: string, agent: string, n: number) =>
  putLiveFrame(TENANT, runId, { agent, url: `https://example.com/p${n}`, engine: "chromium", at: new Date((clock += 1000)).toISOString(), ended: false }, jpeg(n));

type Ev = { event: string; id?: string; data: Record<string, unknown> };
function open(runId: string, opts: { query?: string; lastEventId?: string; bearer?: string } = {}) {
  const abort = new AbortController();
  const got = { events: [] as Ev[], closed: false, status: 0 };
  const ready = (async () => {
    const res = await route.GET(
      new NextRequest(`http://x/v1/projects/${WS}/runs/${runId}/live/stream${opts.query ?? ""}`, {
        headers: { authorization: `Bearer ${opts.bearer ?? key}`, ...(opts.lastEventId ? { "last-event-id": opts.lastEventId } : {}) },
        signal: abort.signal,
      }),
      { params: Promise.resolve({ workspace: WS, runId }) },
    );
    got.status = res.status;
    if (res.status !== 200) {
      got.closed = true;
      return res;
    }
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
        if (done) {
          got.closed = true;
          return;
        }
        buf += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf("\n\n")) !== -1) {
          const raw = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const e: Ev = { event: "", data: {} };
          for (const line of raw.split("\n")) {
            if (line.startsWith("event: ")) e.event = line.slice(7);
            else if (line.startsWith("id: ")) e.id = line.slice(4);
            else if (line.startsWith("data: ")) e.data = JSON.parse(line.slice(6));
          }
          if (e.event) got.events.push(e);
        }
      }
    })();
    return res;
  })();
  return { got, ready, close: () => abort.abort() };
}
async function until(cond: () => boolean, ms = 4_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(25);
  }
}

test("frames stream as they come, an end follows the browser closing, a reconnect resumes, the run's end is `done`", async () => {
  const RUN = "run-live-1";
  writeRun(RUN, "running");
  await frame(RUN, "scout", 1);
  const s = open(RUN, { query: "?agent=scout" });
  await s.ready;
  assert.equal(s.got.status, 200);
  await until(() => s.got.events.length >= 1);
  await frame(RUN, "scout", 2);
  await until(() => s.got.events.length >= 2);
  const [a, b] = s.got.events;
  assert.equal(a!.event, "frame");
  assert.equal(b!.event, "frame");
  assert.deepEqual(Buffer.from(a!.data.jpeg as string, "base64"), jpeg(1));
  assert.deepEqual(Buffer.from(b!.data.jpeg as string, "base64"), jpeg(2));
  assert.equal(b!.data.url, "https://example.com/p2");
  assert.equal(b!.data.agent, "scout");
  assert.notEqual(a!.id, b!.id);
  assert.equal(parseLiveEventId(b!.id)?.digest, b!.data.digest);
  // The same frame is not sent twice; another agent's frames are not this stream's.
  await frame(RUN, "reader", 9);
  await sleep(1_300);
  assert.equal(s.got.events.length, 2);
  await endLiveFrame(TENANT, RUN, "scout");
  await until(() => s.got.events.length >= 3);
  assert.equal(s.got.events[2]!.event, "end", "the browser closed, with no new picture: an end, not a frame");
  s.close();

  // A reconnect with the last frame's id gets no frame it has, only the end it missed.
  const r = open(RUN, { query: "?agent=scout", lastEventId: b!.id });
  await r.ready;
  await until(() => r.got.events.length >= 1);
  await sleep(600);
  assert.deepEqual(r.got.events.map((e) => e.event), ["end"]);
  // From the end's id: nothing at all until something new comes.
  const lastId = r.got.events[0]!.id!;
  r.close();
  const q = open(RUN, { query: "?agent=scout", lastEventId: lastId });
  await q.ready;
  await sleep(800);
  assert.equal(q.got.events.length, 0);
  await frame(RUN, "scout", 3);
  await until(() => q.got.events.length >= 1);
  assert.equal(q.got.events[0]!.event, "frame");
  assert.deepEqual(Buffer.from(q.got.events[0]!.data.jpeg as string, "base64"), jpeg(3));
  assert.equal(q.got.events[0]!.data.ended, false);

  // The run ends: `done` with its status, and the stream closes.
  writeRun(RUN, "completed");
  await until(() => q.got.closed, 6_000);
  assert.deepEqual(q.got.events.at(-1), { event: "done", data: { status: "completed" } });
});

test("with no agent, every agent's frames come on one stream; a finished run sends what it holds, then done", async () => {
  const RUN = "run-live-2";
  writeRun(RUN, "completed");
  await frame(RUN, "a", 1);
  await frame(RUN, "b", 2);
  const s = open(RUN);
  await s.ready;
  await until(() => s.got.closed);
  assert.deepEqual(s.got.events.map((e) => `${e.event}:${e.data.agent ?? e.data.status}`), ["frame:a", "frame:b", "done:completed"]);
});

test("a finished run with nothing held is 204, as GET …/live?agent= answers; refusals are JSON", async () => {
  const RUN = "run-live-3";
  writeRun(RUN, "failed");
  const s = open(RUN, { query: "?agent=nobody" });
  const res = await s.ready;
  assert.equal(res.status, 204);
  const j = await jpegRoute.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${RUN}/live?agent=nobody`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: WS, runId: RUN }) });
  assert.equal(j.status, 204);
  const missing = await open("no-such-run").ready;
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Run not found. Check the Project and runId." });
  const bad = await open(RUN, { query: "?agent=a%20b" }).ready;
  assert.equal(bad.status, 400);
  const noKey = await open(RUN, { bearer: "fr_nope" }).ready;
  assert.equal(noKey.status, 401);
  const { key: elsewhere } = await createApiKey(TENANT, "other desk", "admin@acme.test", undefined, "viewer", ["other"]);
  const scoped = await open(RUN, { bearer: elsewhere }).ready;
  assert.equal(scoped.status, 403);
});

test("a key revoked while its stream is open ends the stream with done { reason: access }", async () => {
  setLiveAccessMsForTests(200);
  try {
    const RUN = "run-live-4";
    writeRun(RUN, "running");
    const { key: k } = await createApiKey(TENANT, "short-lived", "admin@acme.test", undefined, "viewer");
    await frame(RUN, "scout", 5);
    const s = open(RUN, { bearer: k });
    await s.ready;
    await until(() => s.got.events.length >= 1);
    await sleep(500);
    assert.equal(s.got.closed, false, "a live key keeps its stream");
    const rec = (await listApiKeys(TENANT)).find((x) => x.label === "short-lived")!;
    assert.ok(await revokeApiKey(TENANT, rec.id));
    await until(() => s.got.closed);
    assert.deepEqual(s.got.events.at(-1), { event: "done", data: { reason: "access" } });
  } finally {
    setLiveAccessMsForTests(null);
  }
});

test("a key revoked while a run's own stream is open ends that stream too (FOL-237)", async () => {
  setLiveAccessMsForTests(200);
  const abort = new AbortController();
  try {
    const RUN = "run-stream-revoked";
    writeRun(RUN, "running");
    const { key: k } = await createApiKey(TENANT, "stream-key", "admin@acme.test", undefined, "viewer");
    const runStream = await import("../app/v1/projects/[workspace]/runs/[runId]/stream/route.ts");
    const res = await runStream.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${RUN}/stream`, { headers: { authorization: `Bearer ${k}` }, signal: abort.signal }), { params: Promise.resolve({ workspace: WS, runId: RUN }) });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    let closed = false;
    void (async () => {
      for (;;) {
        const { done } = await reader.read().catch(() => ({ done: true }));
        if (done) return void (closed = true);
      }
    })();
    await sleep(600);
    assert.equal(closed, false, "a live key keeps its stream");
    const rec = (await listApiKeys(TENANT)).find((x) => x.label === "stream-key")!;
    assert.ok(await revokeApiKey(TENANT, rec.id));
    await until(() => closed);
  } finally {
    abort.abort();
    setLiveAccessMsForTests(null);
  }
});

test("a browser that opens again on the same picture is sent again as open (Codex r1)", async () => {
  const RUN = "run-live-5";
  writeRun(RUN, "running");
  await frame(RUN, "scout", 7);
  const s = open(RUN, { query: "?agent=scout" });
  await s.ready;
  await until(() => s.got.events.length >= 1);
  await endLiveFrame(TENANT, RUN, "scout");
  await until(() => s.got.events.length >= 2);
  // The next call opens on the same page: the same bytes, open again.
  await frame(RUN, "scout", 7);
  await until(() => s.got.events.length >= 3);
  assert.deepEqual(s.got.events.map((e) => `${e.event}:${e.data.ended ?? ""}`), ["frame:false", "end:", "frame:false"]);
  s.close();
});

test("a repeated capture refreshes its timestamp without resending the JPEG or masking a stall", async () => {
  const { LiveFollower } = await import("../server/live-stream.ts");
  const run = "run-static";
  const follower = new LiveFollower(TENANT, run, "scout", null);
  await frame(run, "scout", 7);
  const [first] = await follower.look();
  await frame(run, "scout", 7);
  const [refresh] = await follower.look();
  assert.equal(refresh!.event, "refresh");
  assert.deepEqual(refresh!.data, { agent: "scout", at: new Date(clock).toISOString(), digest: first!.data.digest });
  assert.notEqual(refresh!.data.at, first!.data.at);
  assert.deepEqual(await follower.look(), []);
  const resumed = new LiveFollower(TENANT, run, "scout", parseLiveEventId(refresh!.id));
  assert.deepEqual(await resumed.look(), []);
  const reconnect = new LiveFollower(TENANT, run, "scout", parseLiveEventId(refresh!.id));
  const url = "https://example.com/elsewhere";
  await putLiveFrame(TENANT, run, { agent: "scout", url, engine: "chromium", at: new Date(clock += 1000).toISOString(), ended: false }, jpeg(7));
  const [next] = await reconnect.look();
  assert.equal(next!.event, "frame");
  assert.equal(next!.data.url, url);
  assert.deepEqual(await reconnect.look(), []);
});

test("a launch change reaches the listing, JPEG and stream even with identical pixels", async () => {
  const { LiveFollower } = await import("../server/live-stream.ts");
  const run = "run-launch";
  const browser = { kind: "browser.launch", requestedEngine: "chrome", engine: "chromium", version: "153.0", fallbackReason: "missing" } as const;
  fs.writeFileSync(path.join(ws, "runs", run + ".json"), JSON.stringify({ id: run, flow: "f", status: "running",
    steps: [{ agent: "scout", events: [{ type: "browser", browser }] }] }));
  const follower = new LiveFollower(TENANT, run, "scout", null);
  await frame(run, "scout", 7);
  await follower.look();
  await putLiveFrame(TENANT, run, { agent: "scout", url: "https://example.com/p7", engine: browser.engine, browser,
    at: new Date(clock += 1000).toISOString(), ended: false }, jpeg(7));
  const [next] = await follower.look();
  assert.deepEqual(next!.data.browser, browser);
  const get = (query: string) => jpegRoute.GET(new NextRequest("http://x/live" + query, {
    headers: { authorization: "Bearer " + key },
  }), { params: Promise.resolve({ workspace: WS, runId: run }) });
  assert.deepEqual((await (await get("")).json()).browsers.scout, browser);
  const response = await get("?agent=scout");
  assert.equal(response.headers.get("x-live-engine"), "chromium");
  assert.equal(response.headers.get("x-live-version"), "153.0");
  assert.equal(response.headers.get("x-live-fallback-reason"), "missing");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg(7));
});

test("a frame too large to inline identifies its JPEG separately from its launch", async () => {
  const { createHash } = await import("node:crypto");
  const { LIVE_MAX_FRAME } = await import("@/platform/live-view");
  const { LiveFollower } = await import("../server/live-stream.ts");
  const bytes = Buffer.alloc(LIVE_MAX_FRAME + 1);
  const run = "large-frame";
  await putLiveFrame(TENANT, run, { agent: "scout", url: "", engine: "chrome", at: new Date().toISOString(), ended: false }, bytes);
  const [event] = await new LiveFollower(TENANT, run, "scout", null).look();
  assert.equal(event!.data.jpeg, null);
  assert.equal(event!.data.jpegDigest, createHash("sha256").update(bytes).digest("hex").slice(0, 16));
  assert.notEqual(event!.data.digest, event!.data.jpegDigest);
});

test("a reconnect sees a different launch that captured the same pixels and closed", async () => {
  const { LiveFollower } = await import("../server/live-stream.ts");
  const run = "run-launch-resume";
  const browser = { kind: "browser.launch", requestedEngine: "chrome", engine: "chromium", version: "153", fallbackReason: "missing" } as const;
  const meta = { agent: "scout", url: "https://example.com/", engine: browser.engine, ended: false };
  await putLiveFrame(TENANT, run, { ...meta, browser, at: new Date(clock += 1000).toISOString() }, jpeg(7));
  const [first] = await new LiveFollower(TENANT, run, "scout", null).look();
  const changed = { ...browser, version: "154", fallbackReason: "webmcp" } as const;
  await putLiveFrame(TENANT, run, { ...meta, browser: changed, at: new Date(clock += 1000).toISOString() }, jpeg(7));
  await endLiveFrame(TENANT, run, "scout");
  const resumed = new LiveFollower(TENANT, run, "scout", parseLiveEventId(first!.id));
  const events = await resumed.look();
  assert.deepEqual(events.map(e => e.event), ["frame", "end"]);
  assert.deepEqual(events[0]!.data.browser, changed);
  assert.deepEqual(await resumed.look(), []);
});

test("one look sends at most one frame, and a busy agent does not starve another (Codex r2)", async () => {
  const { LiveFollower } = await import("../server/live-stream.ts");
  const RUN = "run-live-6";
  await frame(RUN, "a", 1);
  await frame(RUN, "b", 2);
  await frame(RUN, "c", 3);
  const f = new LiveFollower(TENANT, RUN, null, null);
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    const events = await f.look();
    assert.ok(events.filter((e) => e.event === "frame").length <= 1);
    for (const e of events) seen.push(String(e.data.agent));
    // a and b keep changing between looks
    await frame(RUN, i % 2 ? "a" : "b", 10 + i);
  }
  assert.ok(seen.includes("c"), `c was never sent: ${seen.join(",")}`);
});

test("same-name steps have independent cursors, a sign-in clears only its session and fences late frames", async () => {
  const { updateLiveSession, liveSources } = await import("@/platform/live-view");
  const { LiveFollower } = await import("../server/live-stream.ts");
  const run = "run-gap", session = crypto.randomUUID();
  const input = { project: WS, agent: "scout", step: 0, attempt: "first", session, generation: 1, url: "https://example.com", engine: "chromium" };
  const other = { ...input, step: 1, attempt: "second", session: crypto.randomUUID() };
  for (const s of [input, other]) for (const kind of ["start", "frame"]) assert.ok(await updateLiveSession(TENANT, run, s, kind, jpeg(s.step)));
  assert.equal(Object.keys(await liveSources(TENANT, run, { project: "other" })).length, 0);
  const all = new LiveFollower(TENANT, run, "scout", null, { project: WS });
  assert.deepEqual(new Set([(await all.look())[0]?.data.sessionId, (await all.look())[0]?.data.sessionId]), new Set([session, other.session]));
  const one = new LiveFollower(TENANT, run, "scout", null, { project: WS, attempt: "first" });
  assert.equal((await one.look())[0]?.data.sessionId, session);
  assert.ok(await updateLiveSession(TENANT, run, input, "heartbeat", jpeg(0)));
  assert.deepEqual(await one.look(), [], "a heartbeat cannot freshen a cached JPEG");
  const hidden = { ...input, generation: 2 };
  assert.ok(await updateLiveSession(TENANT, run, hidden, "suspend", jpeg(0)));
  assert.equal((await one.look())[0]?.event, "suspend");
  for (const late of [input, hidden]) assert.equal(await updateLiveSession(TENANT, run, late, "frame", jpeg(9)), false);
  const resumed = { ...input, generation: 3 };
  assert.ok(await updateLiveSession(TENANT, run, resumed, "resume", jpeg(0)));
  assert.deepEqual(await one.look(), []);
  assert.ok(await updateLiveSession(TENANT, run, resumed, "frame", jpeg(0)));
  assert.equal((await one.look())[0]?.event, "frame");
  assert.ok(await updateLiveSession(TENANT, run, resumed, "end", jpeg(0)));
  assert.equal((await one.look())[0]?.event, "end");
  assert.equal(await updateLiveSession(TENANT, run, resumed, "frame", jpeg(9)), false);
});

test("a missed sign-in clears history before identical resumed pixels, even with no frame at resume", async () => {
  const { updateLiveSession } = await import("@/platform/live-view");
  const { LiveFollower } = await import("../server/live-stream.ts");
  const run = "run-missed", session = crypto.randomUUID();
  const input = { project: WS, agent: "scout", step: 0, attempt: "first", session, url: "https://example.com", engine: "chromium" };
  const send = async (kind: string, generation: number) => assert.ok(await updateLiveSession(TENANT, run, { ...input, generation }, kind, jpeg(1)));
  const one = new LiveFollower(TENANT, run, "scout", null, { project: WS });
  await send("start", 1);
  await send("frame", 1);
  const [first] = await one.look();
  assert.equal(first?.event, "frame");
  const otherCursor = new LiveFollower(TENANT, run, "scout", parseLiveEventId(first!.id.replace(session, crypto.randomUUID())), { project: WS });
  const reconnect = new LiveFollower(TENANT, run, "scout", parseLiveEventId(first!.id), { project: WS });
  await send("suspend", 2);
  await send("resume", 3);
  await send("frame", 3);
  const events = await one.look();
  assert.deepEqual((await reconnect.look()).map(e => e.event), ["suspend", "frame"]);
  assert.deepEqual((await otherCursor.look()).map(e => e.event), ["suspend", "frame"]);
  assert.deepEqual(events.map(e => [e.event, e.data.sessionId]), [["suspend", session], ["frame", session]]);
  await send("suspend", 4);
  await send("resume", 5);
  assert.deepEqual((await one.look()).map(e => e.event), ["suspend"]);
  await send("frame", 5);
  assert.deepEqual((await one.look()).map(e => e.event), ["frame"]);
});

test("JPEG lookup skips a newer ended session and never substitutes an unscoped legacy frame", async () => {
  const { updateLiveSession } = await import("@/platform/live-view");
  const runId = "run-held";
  writeRun(runId, "running");
  const browser = { kind: "browser.launch", requestedEngine: "chrome", engine: "chromium", version: "153", fallbackReason: "missing" } as const;
  const s = { project: WS, agent: "scout", step: 0, attempt: "first", session: crypto.randomUUID(), generation: 1, url: "", engine: browser.engine, browser };
  const other = { ...s, attempt: "second", session: crypto.randomUUID() };
  const get = (filter = "") => jpegRoute.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${runId}/live?agent=scout${filter}`, {
    headers: { authorization: `Bearer ${key}` },
  }), { params: Promise.resolve({ workspace: WS, runId }) });
  for (const input of [s, other]) for (const kind of ["start", "frame"]) assert.ok(await updateLiveSession(TENANT, runId, input, kind, jpeg(1)));
  assert.ok(await updateLiveSession(TENANT, runId, other, "end", jpeg(1)));
  const headers = (await get()).headers;
  assert.equal(headers.get("x-live-version"), browser.version);
  assert.equal(headers.get("x-live-fallback-reason"), browser.fallbackReason);
  assert.equal(headers.get("X-Foldrun-Live-Session"), s.session);
  assert.equal(headers.get("X-Foldrun-Live-Generation"), "1");
  assert.equal(headers.get("X-Foldrun-Live-Attempt"), "first");
  assert.equal(headers.get("X-Foldrun-Live-Step"), "0");
  assert.ok(headers.get("X-Foldrun-Live-Heartbeat-At"));
  const discovery = await jpegRoute.GET(new NextRequest(`http://x/v1/projects/${WS}/runs/${runId}/live`, {
    headers: { authorization: `Bearer ${key}` },
  }), { params: Promise.resolve({ workspace: WS, runId }) });
  const { agents, sessions, browsers } = await discovery.json();
  assert.deepEqual(browsers.scout, browser);
  assert.deepEqual(agents, { scout: headers.get("x-live-at") });
  assert.equal(sessions.length, 2);
  await frame(runId, "scout", 2);
  assert.equal((await get("&sessionId=" + other.session)).status, 204);
  assert.equal((await get("&attempt=retry")).status, 204);
  const legacy = await get("&attempt=retry&legacy=1");
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get("X-Foldrun-Live-Session"), null);
  assert.equal((await get("&attempt=retry&legacy=1&sessionId=" + other.session)).status, 204);
  const { LiveFollower } = await import("../server/live-stream.ts");
  const view = new LiveFollower(TENANT, runId, "scout", null, { project: WS, attempt: "retry", legacy: true });
  const [event] = await view.look();
  assert.equal(event.data.jpeg, jpeg(2).toString("base64"));
  assert.equal(event.data.sessionId, undefined);
  assert.equal(event.data.frameId, undefined);
});

test("watching never grants control, and a cookie write checks origin before reading input", async () => {
  const input = await import("../app/v1/projects/[workspace]/runs/[runId]/live/input/route.ts");
  const control = await import("../app/v1/projects/[workspace]/runs/[runId]/live/control/route.ts");
  const ctx = { params: Promise.resolve({ workspace: WS, runId: "run-auth" }) };
  const post = (path: string, headers: Record<string, string>) => new NextRequest(`http://x/v1/projects/${WS}/runs/run-auth/live/${path}`,
    { method: "POST", headers, body: "PRIVATE_INPUT" });
  assert.equal((await input.POST(post("input", { authorization: "Bearer " + key }), ctx)).status, 403);
  const admin = await createApiKey(TENANT, "manual", undefined, undefined, "admin");
  assert.equal((await control.POST(post("control", { authorization: "Bearer " + admin.key }), ctx)).status, 401);
  const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  process.env.FOLDRUN_RUN_ISOLATION = "container";
  const { value } = await mintSession(await createUser("person@live.test", "a long and unusual passphrase 42!", "live-owner", { request: "free" }));
  const req = post("input", { cookie: SESSION_COOKIE + "=" + value, origin: "https://elsewhere.test" });
  const res = await input.POST(req, ctx);
  assert.equal(res.status, 403);
  assert.equal(req.bodyUsed, false);
  assert.doesNotMatch(await res.text(), /PRIVATE_INPUT/);
});

test("a Project editor takes control, binds input to a scoped SSE frame and observes its acknowledgement", async t => {
  const { createAccountOwner, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
  const { liveControls: controls, digest } = await import("@/platform/live-control");
  const { generateKeyPairSync, createHash } = await import("node:crypto");
  const { withErrorShape } = await import("../server/error-shape.ts");
  const control = await import("../app/v1/projects/[workspace]/runs/[runId]/live/control/route.ts");
  const input = await import("../app/v1/projects/[workspace]/runs/[runId]/live/input/route.ts");
  const tenant = "live-driver", runId = "run-drive", sessionId = "tab-01", clientId = "random-client-0001";
  const person = await createAccountOwner("driver@live.test", "an unusually long passphrase 723", tenant, () => {});
  const cookie = SESSION_COOKIE + "=" + (await mintSession(person)).value;
  const project = path.join(DATA, tenant, "workspaces", WS);
  fs.mkdirSync(path.join(project, "runs"), { recursive: true });
  fs.writeFileSync(path.join(project, "AGENTS.md"), "---\nname: desk\n---\n");
  const ctx = { params: Promise.resolve({ workspace: WS, runId }) };
  const root = `http://x/v1/projects/${WS}/runs/${runId}/live/`;
  const post = (kind: "input" | "control", payload: unknown, id = "") => {
    const req = new NextRequest(root + kind, { method: "POST", headers: { cookie, origin: "http://x", "idempotency-key": id },
      body: typeof payload === "string" ? payload : JSON.stringify(payload) });
    return withErrorShape("anthropic", () => (kind === "input" ? input : control).POST(req, ctx));
  };
  const binding = { sessionId, generation: 1, epoch: 0, clientId };
  const take = { ...binding, action: "take", acknowledged: true };
  // No run exists yet. Refuse malformed or oversized requests before looking for it.
  for (const body of [{ ...take, mode: "discard" }, { ...take, action: "steal" }, { ...take, clientId: "one\0two" }, { ...take, discard: false }])
    assert.equal((await post("control", body)).status, 400);
  assert.equal((await post("control", " ".repeat(16385))).status, 413);
  assert.equal((await post("input", { events: Array(33).fill({}) })).status, 413);
  fs.writeFileSync(path.join(project, "runs", runId + ".json"), JSON.stringify({ id: runId, status: "running", steps: [
    { agent: "scout", status: "running", attemptId: "go", sandbox: { ref: "pod", kind: "k8s" }, holding: { cpus: 1, memGiB: 1 } },
  ] }));
  const old = { store: controls.store, audit: controls.audit, enabled: process.env.FOLDRUN_RUNNER_BROWSER_TAKEOVER };
  const abort = new AbortController();
  t.after(() => {
    abort.abort();
    controls.store = old.store;
    controls.audit = old.audit;
    if (old.enabled === undefined) delete process.env.FOLDRUN_RUNNER_BROWSER_TAKEOVER;
    else process.env.FOLDRUN_RUNNER_BROWSER_TAKEOVER = old.enabled;
  });
  process.env.FOLDRUN_RUNNER_BROWSER_TAKEOVER = "1";
  let stored: string | null = null, ciphertext = "";
  controls.audit = async () => {};
  controls.store = {
    async get() { return stored; },
    async cas(_k, prior, next, q) {
      if (stored !== prior) return false;
      stored = next;
      if (typeof q === "object") ciphertext = q.ciphertext;
      return q === "consume" ? ciphertext : null;
    },
  };
  const scope = { tenant, project: WS, runId, sessionId };
  const bytes = jpeg(8), hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const frame = { sessionId, generation: 1, frameId: hash + ".2", pageEpoch: 4, viewport: { width: 800, height: 600 },
    contentRect: { x: 0, y: 0, width: 400, height: 300 } };
  const now = Date.now();
  await controls.open(scope, { ...frame, frameId: hash + ".1", agent: "scout", publicKey: generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString(),
    at: now, validUntil: now + 15000, hardEnd: now + 60000, busy: false, waitSec: 30, pod: "pod", attempt: "go", step: 0, lease: "lease", credential: digest("controller") });
  const poll = (extra = {}) => controls.controller(scope, "controller", "lease", { epoch: 1, generation: 1, busy: false, ...extra }, frame);
  const taking = post("control", take, "take-once");
  await until(() => stored?.includes('"claiming"') === true);
  await poll({ action: "idle" });
  const result = await taking;
  assert.equal(result.status, 200);
  const { control: status } = await result.json();
  assert.equal(status.mine, true);
  assert.equal(status.sessionId, sessionId);
  assert.ok(Date.parse(status.expiresAt) <= Date.parse(status.deadlineAt));
  const replay = await post("control", take, "take-once");
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await replay.json(), { control: status });
  const meta = { sessionId, generation: 1, url: "https://example.com", engine: "chrome", agent: "scout", at: new Date(now).toISOString(), ended: false };
  await putLiveFrame(tenant, runId, { ...meta, sessionId: "other", agent: "a" }, jpeg(3));
  const { updateLiveSession } = await import("@/platform/live-view");
  const browser = { kind: "browser.launch", requestedEngine: "chrome", engine: "chromium", version: "153", fallbackReason: "webmcp" } as const;
  const source = { ...meta, browser, engine: browser.engine, project: WS, session: sessionId, step: 0, attempt: "go" };
  for (const kind of ["start", "frame"]) assert.ok(await updateLiveSession(tenant, runId, source, kind, bytes));
  const stream = await route.GET(new NextRequest(root + "stream?sessionId=" + sessionId + "&clientId=" + clientId, { headers: { cookie }, signal: abort.signal }), ctx);
  const reader = stream.body!.getReader();
  const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).match(/^data: (.+)$/m)![1]!);
  assert.equal((await read()).state, "held");
  const event = await read();
  assert.deepEqual(event.browser, browser);
  assert.notEqual(event.digest, hash, "the cursor includes the launch but the controller binds to the JPEG");
  for (const [k, v] of Object.entries(frame)) assert.deepEqual(event[k], v);
  // A later controller capture of the same JPEG needs no second upload.
  frame.frameId = hash + ".3";
  await poll();
  const refresh = await read();
  assert.equal(refresh.frameId, frame.frameId);
  assert.equal(refresh.jpeg, undefined);
  const { LiveFollower } = await import("../server/live-stream.ts");
  const record = await controls.read(scope);
  assert.equal(new LiveFollower(tenant, runId, "other", null).bindControl([], record, person.id, clientId), null);
  assert.equal(new LiveFollower(tenant, runId, null, null, { project: WS, session: "other" }).bindControl([], record, person.id, clientId), null);
  assert.equal(new LiveFollower(tenant, runId, null, null).bindControl([], record, "other", clientId)?.lastAck, undefined);
  const bound = { ...binding, epoch: status.epoch, controlId: status.controlId };
  const batch = { ...bound, frameId: refresh.frameId, pageEpoch: refresh.pageEpoch, firstSeq: 1, events: [{ type: "text", text: "test" }] };
  const gap = await post("input", { ...batch, firstSeq: 2 });
  assert.equal(gap.status, 409);
  assert.equal((await gap.json()).error.reason, "gap");
  const queued = await post("input", batch);
  const receipt = await queued.json();
  assert.deepEqual(receipt, { input: { accepted: 1, batchId: (await controls.read(scope)).batch!.batchId, status: "queued" } });
  assert.equal((await read()).outcome, "pending");
  const delivery = await poll();
  assert.equal(delivery.batch?.batchId, receipt.input.batchId);
  await poll({ action: "input", firstSeq: 1, lastAck: 1 });
  const ack = await read();
  assert.equal(ack.lastAck, 1);
  assert.equal(ack.outcome, "applied");
  assert.equal(ack.controlId, undefined);
  const get = () => control.GET(new NextRequest(root + "control?sessionId=" + sessionId + "&clientId=" + clientId, { headers: { cookie } }), ctx);
  assert.equal((await (await get()).json()).control.lastAck, 1);
  const nowMs = Date.now();
  stored = JSON.stringify({ ...await controls.read(scope), times: Array(20).fill(nowMs) });
  const limited = await post("input", { ...batch, firstSeq: 2 });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "1");
  assert.equal((await limited.json()).error.retry_after, 1);
  const renew = await post("control", { ...bound, action: "renew" }, "take-once");
  assert.equal(renew.status, 200, "a heartbeat ignores the take replay key");
  assert.equal(renew.headers.get("idempotent-replayed"), null);
  const { ProjectMoving } = await import("@/platform/project-move-fence");
  const readStore = controls.store.get;
  controls.store.get = async () => { throw new ProjectMoving(); };
  const moving = await get();
  assert.equal(moving.status, 409);
  assert.equal(moving.headers.get("retry-after"), "5");
  controls.store.get = readStore;
  const { billing } = await import("@/platform/billing");
  const { platform } = await import("@/lib/platform");
  const bill = billing(), original = { price: bill.price, accountCredits: bill.accountCredits, rate: platform.creditsPerUsd };
  t.after(() => {
    bill.price = original.price;
    bill.accountCredits = original.accountCredits;
    platform.creditsPerUsd = original.rate;
  });
  bill.price = (...args) => ({ ...original.price(...args), computeUsd: 3600 });
  bill.accountCredits = async () => null;
  platform.creditsPerUsd = () => 5;
  const release = { ...bound, action: "release", mode: "discard" };
  const released = await post("control", release, "release-once");
  const final = (await released.json()).control;
  assert.equal(final.state, "closed");
  assert.equal(final.creditsPerSec, 5);
  assert.equal(final.remainingSec, 0);
  assert.deepEqual((await (await get()).json()).control, final);
  assert.equal((await post("control", release, "release-once")).headers.get("idempotent-replayed"), "true");
});
