// What the opt-in browser tests share (session-guard.e2e.ts, editors.e2e.ts):
// a dashboard on a free port over a temporary FOLDRUN_DATA, Chromium beside
// it, and a person signed up in it.
//
// `next dev` serves it, or the built server with E2E_START=1 (`next build`
// first). PLAYWRIGHT_CORE points at a playwright-core module and CHROME_PATH
// at a Chromium binary when they are not where Node and Playwright would find
// them; E2E_LOG names a file for the server's log.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";

export const BUILT = process.env.E2E_START === "1";
const WEB = path.join(import.meta.dirname, "..");

// Typed by hand: playwright-core is not a dependency of this repo.
export type Loc = { first(): Loc; click(): Promise<void>; waitFor(o?: { state?: string; timeout?: number }): Promise<void>; count(): Promise<number>; press(k: string): Promise<void> };
export type Page = {
  goto(u: string, o?: { waitUntil?: string }): Promise<{ ok(): boolean } | null>;
  mouse: { move(x: number, y: number, o?: object): Promise<void>; down(): Promise<void>; up(): Promise<void> };
  setViewportSize(s: { width: number; height: number }): Promise<void>;
  keyboard: { type(t: string): Promise<void>; press(k: string): Promise<void> };
  goBack(o?: object): Promise<unknown>;
  url(): string;
  locator(sel: string): Loc;
  getByRole(role: string, o: { name: string | RegExp; exact?: boolean }): Loc;
  waitForURL(u: RegExp, o?: object): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  waitForLoadState(s: string): Promise<void>;
  evaluate<T, A>(fn: (a: A) => T, a?: A): Promise<T>;
};
export type Context = {
  newPage(): Promise<Page>;
  clearCookies(): Promise<void>;
  addInitScript<A>(fn: (a: A) => void, a?: A): Promise<void>;
  request: { post(u: string, o: object): Promise<{ status(): number; text(): Promise<string> }> };
  close(): Promise<void>;
};
type Browser = { newContext(o?: object): Promise<Context>; close(): Promise<void> };

/** The install's API address, apart from the dashboard's; nothing answers there. */
export const API = "http://api.localhost:9";
export let base = "";
export let data = "";
let server: ChildProcess;
let browser: Browser;

export async function openDashboard() {
  data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-e2e-"));
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  base = `http://localhost:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, FOLDRUN_DATA: data, FOLDRUN_OPEN_SIGNUP: "1", FOLDRUN_RUN_ISOLATION: "container", FOLDRUN_SESSION_SECRET: "browser-test-secret-0123456789abcdef", FOLDRUN_DISABLE_SCHEDULER: "1", FOLDRUN_DISABLE_WORKER: "1", FOLDRUN_PUBLIC_API_URL: API };
  delete env.FOLDRUN_DEV_NO_AUTH;
  delete env.FOLDRUN_DATABASE_URL;
  server = spawn("npx", ["next", BUILT ? "start" : "dev", "-p", String(port)], { cwd: WEB, env, stdio: process.env.E2E_LOG ? ["ignore", fs.openSync(process.env.E2E_LOG, "w"), fs.openSync(process.env.E2E_LOG, "a")] : "ignore", detached: true });
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${base}/login`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const req = createRequire(process.env.PLAYWRIGHT_CORE ? path.join(process.env.PLAYWRIGHT_CORE, "..", "x") : import.meta.filename);
  const { chromium } = req(process.env.PLAYWRIGHT_CORE ?? "playwright-core") as { chromium: { launch(o: object): Promise<Browser> } };
  // Playwright turns the back/forward cache off and hides scrollbars; people have both.
  browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--disable-back-forward-cache", "--hide-scrollbars"], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
}
export async function closeDashboard() {
  await browser?.close();
  if (server?.pid && server.exitCode === null) process.kill(-server.pid);
  if (data) fs.rmSync(data, { recursive: true, force: true });
}

let n = 0;
/** A new person, the owner of a new organization, on its dashboard. */
export async function signedIn(prepare?: (context: Context) => Promise<void>) {
  const organization = `quiet-otter-${++n}`;
  const context = await browser.newContext();
  await prepare?.(context);
  const res = await context.request.post(`${base}/v1/auth/signup`, { headers: { origin: base }, data: { email: `p${n}@example.com`, password: "correct horse battery 9", organization } });
  assert.equal(res.status(), 200, await res.text());
  const page = await context.newPage();
  await page.goto(`${base}/dashboard`);
  await page.waitForLoadState("networkidle");
  return { context, page, organization };
}

/** A project of theirs, its files written straight into the data directory. */
export function writeProject(organization: string, project: string, files: Record<string, string>): string {
  const dir = path.join(data, organization, "workspaces", project);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
