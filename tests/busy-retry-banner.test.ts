// The dashboard's "busy, trying again" banner (FOL-477 review): shown while
// at least one request is waiting out the door, and only then. One request
// that is turned away twice still counts as one; a request that never waited
// never takes the banner down from under one that is waiting.
//
// The component is called as a function with React's two hooks stood in for,
// so its fetch wrapper is the one the page installs.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/busy-retry-banner.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";

let shown: number | null = null;
mock.module("react", {
  namedExports: {
    useState: (initial: unknown) => [initial, (v: number | null) => void (shown = v)],
    useEffect: (fn: () => unknown) => void fn(),
  },
});
mock.module("@/i18n", { namedExports: { $t: (k: string) => k } });

// Each send is answered when the test says so.
const pending: { url: string; answer: (r: Response) => void }[] = [];
const sendReal = (input: RequestInfo | URL) =>
  new Promise<Response>((answer) => pending.push({ url: String(input), answer }));
(globalThis as unknown as { window: unknown }).window = { fetch: sendReal, location: { origin: "https://dash.example" } };

const busy = () => new Response(JSON.stringify({ error: "busy", code: "busy_account", retry_after: 1 }), { status: 429, headers: { "retry-after": "1" } });
const ok = () => new Response("{}", { status: 200 });
const tick = () => new Promise((r) => setTimeout(r, 5));
const next = async (url: string) => {
  for (let i = 0; i < 600 && !pending.some((p) => p.url.endsWith(url)); i++) await tick();
  const at = pending.findIndex((p) => p.url.endsWith(url));
  assert.ok(at >= 0, `no send to ${url}`);
  return pending.splice(at, 1)[0];
};

const { BusyRetry } = await import("../components/busy-retry.tsx");
/** A fresh page: the banner's own count starts at nothing. */
function page(): typeof fetch {
  const w = (globalThis as unknown as { window: { fetch: typeof fetch } }).window;
  w.fetch = sendReal as typeof fetch;
  shown = null;
  BusyRetry();
  return w.fetch;
}

test("one request turned away twice, then let in: the banner goes", async () => {
  const patient = page();
  const done = patient("/v1/a", { method: "POST", body: "{}" });
  (await next("/v1/a")).answer(busy());
  (await next("/v1/a")).answer(busy());
  assert.notEqual(shown, null, "shown while it waits");
  (await next("/v1/a")).answer(ok());
  assert.equal((await done).status, 200);
  assert.equal(shown, null, "nothing is waiting any more");
});

test("a request that never waited does not hide the banner of one that is waiting", async () => {
  const patient = page();
  const waiting = patient("/v1/slow", { method: "POST", body: "{}" });
  (await next("/v1/slow")).answer(busy());
  await tick();
  // The retry of /v1/slow is not answered yet; meanwhile another call goes through first time.
  const other = patient("/v1/other");
  (await next("/v1/other")).answer(ok());
  await other;
  assert.notEqual(shown, null, "the first request is still waiting");
  (await next("/v1/slow")).answer(ok());
  await waiting;
  assert.equal(shown, null);
});
