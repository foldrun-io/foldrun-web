// In a real browser: after Sign out, Back never shows the signed-in page
// again (25 Dec 2026). The router's cache and the browser's own back/forward
// cache both used to draw it, organization name and projects included, while
// every API call answered 401.
//
// Opt-in, outside `npm test` (the name has e2e in it):
//
//   FOLDRUN_SESSION_E2E=1 node --import ./tests/register.mjs --test tests/session-guard.e2e.ts
//
// Starts `next dev` on a free port against a temporary FOLDRUN_DATA. With
// SESSION_E2E_START=1 it starts the built server (`next build` first): only
// there does Chromium keep a page in its back/forward cache.
// PLAYWRIGHT_CORE and CHROME_PATH as in canvas-fit.e2e.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";

const ON = process.env.FOLDRUN_SESSION_E2E === "1";
const BUILT = process.env.SESSION_E2E_START === "1";
const WEB = path.join(import.meta.dirname, "..");
const skip = !ON && "set FOLDRUN_SESSION_E2E=1";

// Typed by hand: playwright-core is not a dependency of this repo.
type Loc = { first(): Loc; click(): Promise<void>; waitFor(o?: { state?: string; timeout?: number }): Promise<void>; count(): Promise<number> };
type Page = {
  goto(u: string, o?: { waitUntil?: string }): Promise<{ ok(): boolean } | null>;
  goBack(o?: object): Promise<unknown>;
  url(): string;
  locator(sel: string): Loc;
  getByRole(role: string, o: { name: string | RegExp; exact?: boolean }): Loc;
  waitForURL(u: RegExp, o?: object): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  waitForLoadState(s: string): Promise<void>;
  evaluate<T, A>(fn: (a: A) => T, a?: A): Promise<T>;
};
type Context = {
  newPage(): Promise<Page>;
  clearCookies(): Promise<void>;
  addInitScript(fn: () => void): Promise<void>;
  request: { post(u: string, o: object): Promise<{ status(): number; text(): Promise<string> }> };
  close(): Promise<void>;
};
type Browser = { newContext(o?: object): Promise<Context>; close(): Promise<void> };

let base = "";
let data = "";
let server: ChildProcess;
let browser: Browser;

before(async () => {
  if (!ON) return;
  data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-session-e2e-"));
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  base = `http://localhost:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, FOLDRUN_DATA: data, FOLDRUN_OPEN_SIGNUP: "1", FOLDRUN_RUN_ISOLATION: "container", FOLDRUN_SESSION_SECRET: "session-guard-e2e-secret-0123456789abcdef", FOLDRUN_DISABLE_SCHEDULER: "1", FOLDRUN_DISABLE_WORKER: "1" };
  delete env.FOLDRUN_DEV_NO_AUTH;
  delete env.FOLDRUN_DATABASE_URL;
  server = spawn("npx", ["next", BUILT ? "start" : "dev", "-p", String(port)], { cwd: WEB, env, stdio: process.env.SESSION_E2E_LOG ? ["ignore", fs.openSync(process.env.SESSION_E2E_LOG, "w"), fs.openSync(process.env.SESSION_E2E_LOG, "a")] : "ignore", detached: true });
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${base}/login`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const req = createRequire(process.env.PLAYWRIGHT_CORE ? path.join(process.env.PLAYWRIGHT_CORE, "..", "x") : import.meta.filename);
  const { chromium } = req(process.env.PLAYWRIGHT_CORE ?? "playwright-core") as { chromium: { launch(o: object): Promise<Browser> } };
  // Playwright turns the back/forward cache off; people have it on.
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--disable-back-forward-cache"], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
});
after(async () => {
  await browser?.close();
  if (server?.pid && server.exitCode === null) process.kill(-server.pid);
  if (data) fs.rmSync(data, { recursive: true, force: true });
});

let n = 0;
async function signedIn() {
  const organization = `quiet-otter-${++n}`;
  const context = await browser.newContext();
  await context.addInitScript(() => addEventListener("pageshow", (e) => { if (e.persisted) sessionStorage.setItem("thawed", "1"); }));
  const res = await context.request.post(`${base}/v1/auth/signup`, { headers: { origin: base }, data: { email: `p${n}@example.com`, password: "correct horse battery 9", organization } });
  assert.equal(res.status(), 200, await res.text());
  const page = await context.newPage();
  await page.goto(`${base}/dashboard`);
  await page.waitForLoadState("networkidle");
  return { context, page, organization };
}
/** What a person can read on the page now. */
const seen = (page: Page) => page.evaluate(() => (document.documentElement.style.visibility === "hidden" ? "" : document.body.innerText));

async function settled(page: Page, organization: string) {
  // Watched as it goes, not only where it ends: a flash is a showing.
  for (let i = 0; i < 25; i++) {
    const text = await seen(page).catch(() => "");
    assert.ok(!text.includes(organization), `the signed-out browser shows ${organization} at ${page.url()}`);
    await page.waitForTimeout(100);
  }
}

test("Sign out, then Back: the sign-in page, never the organization's", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  await page.locator('a[href^="/dashboard/settings"]').first().click();
  await page.waitForURL(/\/dashboard\/settings/);
  await page.waitForLoadState("networkidle");
  assert.ok((await seen(page)).includes(organization), "the page names the organization while signed in");
  // From the person's menu: the button on Profile refreshed the router too,
  // so it never showed the fault.
  await page.getByRole("button", { name: /organization menu/i }).first().click();
  await page.getByRole("menuitem", { name: "Sign out" }).first().click();
  await page.waitForURL(/\/login/);
  for (let i = 0; i < 3; i++) {
    await page.goBack().catch(() => null);
    await settled(page, organization);
    if (/\/dashboard/.test(page.url())) assert.fail(`still on ${page.url()}`);
  }
  await context.close();
});

test("a page thawed after the session ended elsewhere is blank, then the sign-in page", { skip, timeout: 180_000 }, async (t) => {
  const { context, page, organization } = await signedIn();
  await page.goto(`${base}/v1/healthz`);
  await context.clearCookies();
  await page.goBack().catch(() => null);
  await settled(page, organization);
  await page.waitForURL(/\/login/);
  const thawed = await page.evaluate(() => sessionStorage.getItem("thawed"));
  t.diagnostic(thawed ? "the page came from the back/forward cache" : "the page was asked for anew");
  if (BUILT) assert.ok(thawed, "the built server's page is kept by the back/forward cache, or this test proves nothing");
  await context.close();
});

test("a thawed page of the same person is shown again", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  await page.goto(`${base}/v1/healthz`);
  await page.goBack().catch(() => null);
  await page.waitForTimeout(1500);
  assert.match(page.url(), /\/dashboard/);
  assert.ok((await seen(page)).includes(organization));
  await context.close();
});

test("the session ends while the page is open: the next refused call goes to sign-in", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  await context.clearCookies();
  await page.evaluate(() => void fetch("/v1/projects"));
  await page.waitForURL(/\/login\?next=/);
  await settled(page, organization);
  await context.close();
});

test("Sign out in one tab signs the other tab's page out", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  const other = await context.newPage();
  await other.goto(`${base}/dashboard/profile`);
  await other.waitForLoadState("networkidle");
  await other.getByRole("button", { name: "Sign out" }).first().click();
  await page.waitForURL(/\/login/);
  await settled(page, organization);
  await context.close();
});
