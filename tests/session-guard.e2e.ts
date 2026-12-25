// In a real browser: after Sign out, Back never shows the signed-in page
// again (25 Dec 2026). The router's cache and the browser's own back/forward
// cache both used to draw it, organization name and projects included, while
// every API call answered 401.
//
// Opt-in, outside `npm test` (the name has e2e in it):
//
//   FOLDRUN_E2E=1 node --import ./tests/register.mjs --test tests/session-guard.e2e.ts
//
// The server and the switches: e2e-dashboard.ts. Run it with E2E_START=1 too:
// only from the built server does Chromium keep a page in its back/forward
// cache.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { base, BUILT, closeDashboard, openDashboard, signedIn, type Context, type Page } from "./e2e-dashboard.ts";

const ON = process.env.FOLDRUN_E2E === "1";
const skip = !ON && "set FOLDRUN_E2E=1";
before(() => (ON ? openDashboard() : undefined));
after(() => (ON ? closeDashboard() : undefined));

const noteThaws = (context: Context) =>
  context.addInitScript(() => addEventListener("pageshow", (e) => { if (e.persisted) sessionStorage.setItem("thawed", "1"); }));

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
  const { context, page, organization } = await signedIn(noteThaws);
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
  const { context, page, organization } = await signedIn(noteThaws);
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
  const { context, page, organization } = await signedIn(noteThaws);
  await page.goto(`${base}/v1/healthz`);
  await page.goBack().catch(() => null);
  await page.waitForTimeout(1500);
  assert.match(page.url(), /\/dashboard/);
  assert.ok((await seen(page)).includes(organization));
  await context.close();
});

test("the session ends while the page is open: the next refused call goes to sign-in", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn(noteThaws);
  await context.clearCookies();
  await page.evaluate(() => void fetch("/v1/projects"));
  await page.waitForURL(/\/login\?next=/);
  await settled(page, organization);
  await context.close();
});

test("Sign out in one tab signs the other tab's page out", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn(noteThaws);
  const other = await context.newPage();
  await other.goto(`${base}/dashboard/profile`);
  await other.waitForLoadState("networkidle");
  await other.getByRole("button", { name: "Sign out" }).first().click();
  await page.waitForURL(/\/login/);
  await settled(page, organization);
  await context.close();
});
