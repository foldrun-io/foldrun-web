import { test } from "node:test";
import assert from "node:assert/strict";
import { isLeaving, leaveFor, menuOrganizations, onSessionMoved, openOrganization } from "../components/open-organization.ts";

// Moving the session to another organization from the menu at the top of the
// sidebar. A second copy of the module stands for another tab.
const otherTab: { onSessionMoved: typeof onSessionMoved } = await import(`../components/open-organization.ts?${"other-tab"}`);

async function inBrowser(status: number, act: (went: string[], posted: string[]) => Promise<void>) {
  const went: string[] = [];
  const posted: string[] = [];
  const page = new EventTarget();
  const was = { window: Object.getOwnPropertyDescriptor(globalThis, "window"), fetch: globalThis.fetch };
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(page, { location: { origin: "https://dash.test", assign: (to: string) => went.push(to) } }) });
  globalThis.fetch = (async (_url: string, init: RequestInit) => (posted.push(String(init.body)), new Response("{}", { status }))) as typeof fetch;
  try {
    await act(went, posted);
  } finally {
    page.dispatchEvent(new Event("pageshow"));
    globalThis.fetch = was.fetch;
    if (was.window) Object.defineProperty(globalThis, "window", was.window);
    else delete (globalThis as { window?: unknown }).window;
  }
}
/** Resolves once the other tab has heard; by then this one would have too. */
const heard = () => new Promise<void>((done) => { const stop = otherTab.onSessionMoved(() => { stop(); setTimeout(done, 20); }); });

test("a switch ends on the new organization's dashboard: this tab does not reload over it, the others do", () =>
  inBrowser(200, async (went, posted) => {
    let reloads = 0;
    const stop = onSessionMoved(() => reloads++);
    const other = heard();
    assert.equal(await openOrganization("shalahi"), true);
    await other;
    stop();
    assert.deepEqual(posted, ['{"organization":"shalahi"}']);
    assert.deepEqual(went, ["https://dash.test/dashboard"]);
    assert.equal(reloads, 0, "a reload would cancel the navigation and stay on the old page");
  }));

test("a person who stays with their unsaved text still hears the other tabs", (t) =>
  inBrowser(200, async (went) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    // `assign` only notes where it was sent: the page is still here.
    assert.equal(await openOrganization("shalahi"), true);
    assert.equal(went.length, 1);
    assert.equal(isLeaving(), true);
    t.mock.timers.tick(10_000);
    assert.equal(isLeaving(), false);
  }));

test("a refused switch says so and goes nowhere", () =>
  inBrowser(403, async (went) => {
    assert.equal(await openOrganization("shalahi"), false);
    assert.deepEqual(went, []);
  }));

test("a shared session opens its own page the same way; back from the page cache the tab listens again", () =>
  inBrowser(200, async (went) => {
    let reloads = 0;
    const stop = onSessionMoved(() => reloads++);
    let other = heard();
    leaveFor("/dashboard/app/runs");
    await other;
    assert.deepEqual([went, reloads], [["https://dash.test/dashboard/app/runs"], 0]);
    window.dispatchEvent(new Event("pageshow"));
    other = heard();
    const channel = new BroadcastChannel("foldrun-account");
    channel.postMessage("moved");
    await other;
    channel.close();
    stop();
    assert.equal(reloads, 1);
  }));

test("the menu lists every organization with the person's role, the open one first", () => {
  const all = [{ tenant: "lowercase", role: "owner" }, { tenant: "shalahi", role: "admin" }];
  assert.deepEqual(menuOrganizations("shalahi", all), [
    { tenant: "shalahi", role: "admin", current: true },
    { tenant: "lowercase", role: "owner", current: false },
  ]);
  assert.deepEqual(menuOrganizations("shalahi", []), [{ tenant: "shalahi", role: undefined, current: true }], "before the session answers");
});
