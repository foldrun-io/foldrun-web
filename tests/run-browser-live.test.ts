import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as react from "react";

// Keep state across renders while feeding the theater real EventSource messages.
const state: unknown[] = [];
const refs: { current: unknown }[] = [];
let index = 0;
let refIndex = 0;
const effects: (() => void | (() => void))[] = [];
mock.module("react", {
  namedExports: {
    ...react,
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useRef: (current: unknown) => refs[refIndex++] ??= { current },
    useState: (initial: unknown) => {
      const slot = index++;
      if (!(slot in state)) state[slot] = typeof initial === "function" ? initial() : initial;
      return [state[slot], (value: unknown) => { state[slot] = value; }];
    },
    useEffect: (fn: () => void | (() => void)) => effects.push(fn),
  },
});

test("identical captures refresh one rewind slot and the final picture keeps aging", async t => {
  const { BrowserTheater } = await import("../components/run-browser.tsx");
  const start = Date.parse("2026-12-20T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: start });
  const source = new EventTarget();
  Object.assign(globalThis, { EventSource: class { constructor() { return source; } } });
  t.after(() => Reflect.deleteProperty(globalThis, "EventSource"));
  t.mock.method(globalThis, "fetch", async () => new Response("jpeg", {
    headers: { "x-live-at": new Date(start).toISOString() },
  }));
  const render = (active: boolean, now: number) => {
    index = refIndex = effects.length = 0;
    const events = [{ t: new Date(start).toISOString(), browser: { kind: "browse.phase", phase: "actions", edge: "start", callId: "a", ms: 0 } }] as const;
    return JSON.stringify(BrowserTheater({ workspace: "desk", runId: "run", agent: "scout", files: [], hrefOf: () => "", step: { events }, active, now }));
  };
  // The one-off fetch can arrive before the step becomes active.
  render(false, start);
  effects.forEach(fn => fn());
  await new Promise(resolve => setImmediate(resolve));
  const [fetched] = state[0] as { src: string; digest: string }[];
  assert.match(fetched.digest, /^at:/);
  render(true, start);
  effects.forEach(fn => fn());
  const send = (type: string, at: number) => source.dispatchEvent(new MessageEvent(type, {
    data: JSON.stringify({ at: new Date(at).toISOString(), digest: "abc", ...(type === "frame" && { jpeg: "/9j/2Q==" }) }),
  }));
  send("frame", start);
  const [streamed] = state[0] as { src: string; digest: string }[];
  assert.equal(streamed.src, fetched.src);
  assert.equal(streamed.digest, "abc");
  t.mock.timers.tick(21_000);
  assert.match(render(true, Date.now()), /Stale/);
  send("refresh", Date.now());
  assert.match(render(true, Date.now()), /0s ago/);
  assert.doesNotMatch(render(true, Date.now()), /Stale/);
  assert.equal((state[0] as unknown[]).length, 1);
  const finished = Date.now();
  render(false, finished);
  const stop = effects.map(fn => fn());
  t.mock.timers.tick(3000);
  assert.match(render(false, finished), /3s ago/);
  stop.forEach(fn => fn?.());
});

test("suspension drops only its own rewind slots and a hosted end preserves capture time", async t => {
  const { BrowserTheater } = await import("../components/run-browser.tsx");
  index = refIndex = effects.length = state.length = refs.length = 0;
  const source = new EventTarget();
  Object.assign(globalThis, { EventSource: class { constructor() { return source; } } });
  t.after(() => Reflect.deleteProperty(globalThis, "EventSource"));
  const revoke = t.mock.method(URL, "revokeObjectURL");
  BrowserTheater({ workspace: "desk", runId: "run", agent: "scout", files: [], hrefOf: () => "", step: { events: [] }, active: true, now: Date.now() });
  effects.forEach(fn => fn());
  const send = (type: string, session: string, at: string) => source.dispatchEvent(new MessageEvent(type, {
    data: JSON.stringify({ sessionId: session, at, heartbeatAt: at, digest: session === "a" ? at : "abc", ...(type === "frame" && { jpeg: "/9j/2Q==" }) }),
  }));
  const frames = () => state[0] as { session: string; src: string; ended: boolean; at: string }[];
  send("frame", "a", "1");
  send("frame", "b", "2");
  send("frame", "a", "3");
  const [a, c, b] = frames();
  assert.deepEqual(frames().map(f => f.session), ["a", "a", "b"]);
  send("frame", "b", "4");
  assert.deepEqual(frames().map(f => f.session), ["a", "a", "b"], "other captures keep the selected browser and its rewind history");
  send("suspend", "a", "4");
  assert.deepEqual(frames().map(f => f.src), [b.src]);
  assert.deepEqual(revoke.mock.calls.map(call => call.arguments[0]), [a.src, c.src]);
  send("refresh", "b", "5");
  send("end", "b", "6");
  assert.deepEqual(frames(), []);
  URL.revokeObjectURL(b.src);
});

test("archived media does not inherit the live frame or latest launch label", async () => {
  const { BrowserTheater } = await import("../components/run-browser.tsx");
  const at = new Date().toISOString();
  const events = [{ t: at, browser: { kind: "browser.launch", requestedEngine: "chrome", engine: "chrome", version: "154" } }] as const;
  const agent = "scout";
  const render = (path?: string) => {
    index = refIndex = effects.length = state.length = refs.length = 0;
    state[0] = [{ src: "blob:frame", url: "", at, ended: true, engine: "chromium", version: "153" }];
    const file = { agent, path: path ?? "" };
    if (path) state[5] = { kind: "file", file };
    return JSON.stringify(BrowserTheater({ workspace: "desk", runId: "run", agent, files: path ? [file] : [],
      hrefOf: f => f.path, step: { events }, active: false, now: Date.now() }));
  };
  assert.match(render(), /Chromium 153/);
  for (const path of ["earlier.webm", "earlier.png"]) {
    const shown = render(path);
    assert.ok(shown.includes(path));
    assert.doesNotMatch(shown, /Chromium 153|Google Chrome 154/);
  }
});
