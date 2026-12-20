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
  assert.deepEqual(await missing.json(), { error: "run not found" });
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
