// The run page's browser: which archived files play inline, how stale a live
// frame is, and the byte ranges a video element needs to seek.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Control } from "../components/live-control-client.ts";
import { controlState, framePoint, releaseKeys, browseStatus, frameAge, liveFrameOf, mediaFiles, mediaKind, recordingLabel } from "../components/run-browser-model.ts";
import { byteRange } from "../server/byte-range.ts";

test("a recording plays, a picture shows, anything else stays a link", () => {
  assert.equal(mediaKind("video/page.webm"), "video");
  assert.equal(mediaKind("clip.MP4"), "video");
  assert.equal(mediaKind("page.png"), "image");
  assert.equal(mediaKind("shots/a.jpeg"), "image");
  assert.equal(mediaKind("network.har"), null);
  assert.equal(mediaKind("page.md"), null);
});

test("recordings come before pictures, and nothing else is shown", () => {
  const files = [{ path: "page.png" }, { path: "results.json" }, { path: "video/page.webm" }, { path: "diff.png" }];
  assert.deepEqual(mediaFiles(files).map((f) => f.path), ["video/page.webm", "page.png", "diff.png"]);
});

test("a frame's age reads in seconds, then minutes", () => {
  const now = Date.parse("2026-09-29T10:00:00Z");
  assert.equal(frameAge("2026-09-29T09:59:57Z", now), "3s ago");
  assert.equal(frameAge("2026-09-29T09:57:00Z", now), "3 min ago");
  assert.equal(frameAge("2026-09-29T10:00:05Z", now), "0s ago", "a clock a little ahead is not negative");
});

test("byte ranges: the forms a video element sends, and the ones to refuse", () => {
  assert.equal(byteRange(null, 100), null);
  assert.deepEqual(byteRange("bytes=0-", 100), { start: 0, end: 99 });
  assert.deepEqual(byteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(byteRange("bytes=90-500", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.equal(byteRange("bytes=100-", 100), "bad");
  assert.equal(byteRange("bytes=20-10", 100), "bad");
  assert.equal(byteRange("bytes=0-1,5-6", 100), "bad");
  assert.equal(byteRange("items=0-1", 100), "bad");
});

test("a recording is labelled by the site and moment in its name; other names keep theirs", () => {
  const l = recordingLabel("video/20260929-015517814-en.wikipedia.org.webm");
  assert.equal(l.site, "en.wikipedia.org");
  assert.equal(l.at!.toISOString(), "2026-09-29T01:55:17.814Z");
  assert.deepEqual(recordingLabel("video/page.webm"), { site: "page", at: null });
  assert.deepEqual(recordingLabel("outputs/demo.mp4"), { site: "demo", at: null });
});

test("a frame event of the live stream becomes the picture's bytes; anything else is dropped (FOL-659)", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
  const f = liveFrameOf(JSON.stringify({ agent: "scout", at: "2026-12-04T00:00:00Z", url: "https://example.com/", engine: "chromium", ended: false, digest: "0123456789abcdef", size: 6, jpeg: jpeg.toString("base64") }));
  assert.ok(f);
  assert.deepEqual(Buffer.from(f.bytes), jpeg);
  assert.equal(f.url, "https://example.com/");
  assert.equal(f.digest, "0123456789abcdef");
  assert.equal(f.ended, false);
  assert.equal(liveFrameOf("not json"), null);
  assert.equal(liveFrameOf(JSON.stringify({ at: "x", digest: "y", jpeg: null })), null, "too large to ride inline");
  assert.equal(liveFrameOf(JSON.stringify({ at: "x", digest: "y", jpeg: "%%%" })), null);
});

test("browser phase advances even without frames, stale after 20s, OOM ends the call", () => {
  const t = "2026-12-20T00:00:00Z";
  const now = Date.parse(t);
  const start = { t, browser: { kind: "browse.phase", phase: "navigate", callId: "a", edge: "start", ms: 0 } } as const;
  assert.equal(browseStatus({ events: [] }, true, now).live, true, "old records");
  assert.equal(browseStatus({ events: [start] }, true, now + 20_000, t).stale, false);
  assert.deepEqual(browseStatus({ events: [start] }, true, now + 21_000, t), { text: "Loading the page · 21s", stale: true, live: false });
  const end = { t, browser: { ...start.browser, edge: "end" } } as const;
  assert.equal(browseStatus({ events: [start, end] }, true, now).live, false);
  const oom = { t, browser: { kind: "browser.oom", limitBytes: 2 ** 30 } } as const;
  assert.equal(browseStatus({ events: [start, oom] }, false, now).text, "The step ran out of memory while browsing (1 GiB)");
  assert.equal(browseStatus({ events: [start, end, oom] }, false, now).text, undefined);
  assert.equal(browseStatus({ events: [start, oom, start] }, true, now).live, true);
});

test("object-contain excludes both kinds of letterbox and JPEG margins, independent of zoom", () => {
  const page = { sessionId: "s", generation: 1, frameId: "f", pageEpoch: 3, viewport: { width: 800, height: 600 }, contentRect: { x: 10, y: 20, width: 80, height: 60 } };
  for (const [width, height] of [[400, 200], [200, 400], [75, 75]]) {
    const box = { width, height, left: 9, top: 5 };
    const point = (x: number, y: number) => framePoint(page, { width: 100, height: 100 }, box, 9 + x, 5 + y);
    const p = point(width / 2, height / 2)!, { contentRect: r, viewport: v } = page;
    assert.deepEqual([(p.x - r.x) * v.width / r.width, (p.y - r.y) * v.height / r.height], [400, 300]);
    assert.equal(point(width / 2, 1), null);
    assert.equal(point(width - 1, height / 2), null);
  }
});

test("only the holder on the current live page can drive, blur releases each key once", () => {
  const held = { state: "held", mine: true, controlId: "c" } as Control;
  assert.equal(controlState(held, true, 10), "driving");
  assert.equal(controlState(held, false, 10), "paused");
  assert.equal(controlState(held, true, 0), "off");
  assert.equal(controlState({ ...held, mine: false }, true, 10), "other");
  assert.equal(controlState({ ...held, state: "claiming" }, true, 10), "busy");
  const keys = new Map([["ShiftLeft", "Shift"]]);
  assert.deepEqual(releaseKeys(keys), [{ type: "key", action: "up", key: "Shift", code: "ShiftLeft" }]);
  assert.deepEqual(releaseKeys(keys), []);
});

test("a retry inherits neither an unfinished browser call nor a previous OOM", () => {
  const t = "2026-12-20T00:00:00Z";
  const now = Date.parse(t);
  const start = { t, browser: { kind: "browse.phase", phase: "actions", callId: "a", edge: "start", ms: 0 } } as const;
  const oom = { t, browser: { kind: "browser.oom" } } as const;
  for (const events of [[start], [start, oom]]) {
    const step = { events, tryEventsFrom: events.length };
    assert.deepEqual(browseStatus(step, true, now + 30_000, t), { text: undefined, live: false, stale: false });
    assert.equal(browseStatus({ ...step, events: [...events, oom] }, false, now).text, undefined);
    assert.ok(browseStatus({ ...step, events: [...events, start] }, true, now).text);
  }
});

test("a live controller needs both a recent capture and heartbeat between calls", () => {
  const fresh = new Date().toISOString(), now = Date.parse(fresh), old = new Date(now - 21_000).toISOString();
  assert.equal(browseStatus({ events: [] }, true, now, fresh, fresh).live, true);
  for (const [at, beat] of [[fresh, old], [old, fresh]]) assert.equal(browseStatus({ events: [] }, true, now, at, beat).stale, true);
});
