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
    data: JSON.stringify({ session, at, heartbeatAt: at, digest: "abc", ...(type === "frame" && { jpeg: "/9j/2Q==" }) }),
  }));
  const frames = () => state[0] as { session: string; src: string; ended: boolean; at: string }[];
  send("frame", "a", "1");
  send("frame", "b", "2");
  send("frame", "a", "3");
  const [a, b, c] = frames();
  send("suspend", "a", "4");
  assert.deepEqual(frames(), [b]);
  assert.deepEqual(revoke.mock.calls.map(call => call.arguments[0]), [a.src, c.src]);
  send("refresh", "b", "5");
  send("end", "b", "6");
  assert.deepEqual(frames().map(f => [f.src, f.at, f.ended]), [[b.src, "5", true]]);
  URL.revokeObjectURL(b.src);
});
