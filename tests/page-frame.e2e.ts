// In a real browser with scrollbars that take room, as on Windows: the frame
// around every page (25 Dec 2026). Opt-in; the server and the switches are
// e2e-dashboard.ts's:
//
//   FOLDRUN_E2E=1 node --import ./tests/register.mjs --test tests/page-frame.e2e.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { API, base, closeDashboard, openDashboard, signedIn, writeProject, type Context, type Page } from "./e2e-dashboard.ts";

const ON = process.env.FOLDRUN_E2E === "1";
const skip = !ON && "set FOLDRUN_E2E=1";
before(() => (ON ? openDashboard() : undefined));
after(() => (ON ? closeDashboard() : undefined));

const FILES = {
  "AGENTS.md": "---\nname: desk\n---\n\nA desk.\n",
  "agents/writer/agent.md": "---\nname: writer\ndescription: writes\n---\n\nWrite.\n",
  "agents/editor/agent.md": "---\nname: editor\ndescription: edits\n---\n\nEdit.\n",
  "agents/checker/agent.md": "---\nname: checker\ndescription: checks\n---\n\nCheck.\n",
  "flows/daily.md": "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write\n2. [[editor]] — edit\n3. [[checker]] — check\n",
};
/** Classic scrollbars, 15px, whatever this computer draws. */
const classic = (c: Context) =>
  c.addInitScript(() => {
    localStorage.setItem("foldrun.flow.mode", "visual");
    const put = () => document.documentElement.append(Object.assign(document.createElement("style"), { textContent: "* { scrollbar-width: auto !important; scrollbar-color: auto !important } ::-webkit-scrollbar { width: 15px; height: 15px }" }));
    if (document.documentElement) put();
    else document.addEventListener("DOMContentLoaded", put);
  });
const frame = (page: Page) => page.evaluate(() => ({ main: document.querySelector("#main")!.getBoundingClientRect().width, pinned: document.querySelector("[data-pinned-end], .fixed.end-5")!.getBoundingClientRect().right, bar: innerWidth - document.documentElement.clientWidth }));

test("a tab bar has no scrollbar of its own when its tabs fit", { skip, timeout: 180_000 }, async () => {
  const { context, page } = await signedIn(classic);
  await page.goto(`${base}/dashboard/settings`);
  await page.waitForLoadState("networkidle");
  const bars = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("nav.overflow-x-auto, [role=tablist], [role=group].overflow-x-auto")].map((e) => ({ label: e.getAttribute("aria-label"), beside: e.offsetWidth - e.clientWidth - 2 * e.clientLeft, over: e.scrollHeight - e.clientHeight })));
  assert.ok(bars.length > 0, "no tab bar on the page");
  assert.deepEqual(bars.filter((b) => b.beside > 0), []);
  await context.close();
});

test("opening a dialog or a menu does not move the page", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn(classic);
  writeProject(organization, "desk", FILES);
  await page.setViewportSize({ width: 1200, height: 420 });
  await page.goto(`${base}/dashboard/settings`);
  await page.waitForLoadState("networkidle");
  const was = await frame(page);
  assert.ok(was.bar >= 15, `the page has a classic scrollbar (${was.bar}px)`);
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("[role=dialog]").first().waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual({ ...(await frame(page)), bar: 0 }, { ...was, bar: 0 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  assert.deepEqual({ ...(await frame(page)), bar: 0 }, { ...was, bar: 0 });
  await context.close();
});

test("a page that is not there says so, with a way back", { skip, timeout: 180_000 }, async () => {
  const { context, page } = await signedIn(classic);
  for (const [at, name] of [["/dashboard/no-such-project", /Back to your projects/], ["/no/such/page", /Go to the dashboard/]] as const) {
    await page.goto(base + at);
    await page.getByRole("link", { name }).first().click();
    await page.waitForURL(/\/dashboard$/);
  }
  await context.close();
});

/** By hand: once a drag begins the places to drop open up, and the cards move. */
async function drop(page: Page, from: number, to: number) {
  const at = (sel: string) => page.evaluate((q) => { const r = document.querySelector(q)!.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] as const; }, sel);
  await page.mouse.move(...(await at(`[data-card="${from}"] button[draggable=true]`)));
  await page.mouse.down();
  const [x, y] = await at(`[data-card="${from}"] button[draggable=true]`);
  await page.mouse.move(x + 6, y + 6, { steps: 3 });
  await page.waitForTimeout(200);
  await page.mouse.move(...(await at(`[data-card="${to}"] h3`)), { steps: 5 });
  await page.mouse.up();
}

test("a step dropped on another step runs beside it", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn(classic);
  const file = path.join(writeProject(organization, "desk", FILES), "flows/daily.md");
  await page.setViewportSize({ width: 1400, height: 1400 });
  await page.goto(`${base}/dashboard/desk/flows?flow=daily`);
  await page.locator('[data-card="2"]').first().waitFor();
  await page.waitForLoadState("networkidle");
  await drop(page, 2, 1);
  const steps = () => fs.readFileSync(file, "utf8").split("\n").filter((l) => /^\d/.test(l)).map((l) => l.replace(/ —.*/, ""));
  for (let i = 0; i < 50 && !steps().includes("2. [[checker]]"); i++) await page.waitForTimeout(100);
  assert.deepEqual(steps(), ["1. [[writer]]", "2. [[editor]]", "2. [[checker]]"]);
  // On one it runs beside already: said, and nothing changes.
  await page.locator('[data-card="2"]').first().waitFor();
  await page.waitForTimeout(500);
  await drop(page, 2, 1);
  await page.waitForTimeout(300);
  assert.match(await page.evaluate(() => document.body.innerText), /It is already there/);
  assert.equal(steps().length, 3);
  await context.close();
});

test("the keys page's examples call the API's address, not the dashboard's", { skip, timeout: 180_000 }, async () => {
  const { context, page } = await signedIn();
  await page.goto(`${base}/dashboard/settings?tab=api`);
  await page.waitForLoadState("networkidle");
  const said = () => page.evaluate(() => document.querySelector("#main")!.textContent ?? "");
  assert.ok((await said()).includes(`_URL=${API}`), await said());
  assert.ok(!(await said()).includes(base));
  // MCP is the one connected on the dashboard's own address: its sign-in names it.
  await page.goto(`${base}/dashboard/settings?tab=apps`);
  await page.waitForLoadState("networkidle");
  assert.ok(!(await said()).includes(API), await said());
  await context.close();
});
