// In a real browser: what the click through the dashboard of 25 Dec 2026
// found and only a browser shows.
//
// Opt-in, outside `npm test` (the name has e2e in it); the server and the
// switches are e2e-dashboard.ts's:
//
//   FOLDRUN_E2E=1 node --import ./tests/register.mjs --test tests/click-through.e2e.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { base, closeDashboard, openDashboard, signedIn, writeProject, type Context, type Page } from "./e2e-dashboard.ts";

const ON = process.env.FOLDRUN_E2E === "1";
const skip = !ON && "set FOLDRUN_E2E=1";
before(() => (ON ? openDashboard() : undefined));
after(() => (ON ? closeDashboard() : undefined));

const FILES = {
  "AGENTS.md": "---\nname: desk\n---\n\nA desk.\n",
  "agents/writer/agent.md": "---\nname: writer\ndescription: writes\n---\n\nWrite one.\n",
  "agents/editor/agent.md": "---\nname: editor\ndescription: edits\n---\n\nEdit one.\n",
  "flows/daily.md": "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write\n2. [[editor]] — edit\n",
};
const words = (page: Page) => page.evaluate(() => document.body.innerText);
async function until(page: Page, what: string, ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`never: ${what}\n${(await words(page)).slice(0, 3000)}`);
}
/** Every call of this method to an address holding `part` answers 500. */
const failing = (part: string, method: string) => (c: Context) =>
  c.addInitScript(([p, m]) => {
    const real = window.fetch;
    window.fetch = (u, o) => (String(u).includes(p) && (o?.method ?? "GET") === m ? Promise.resolve(new Response(JSON.stringify({ error: "the disk is full" }), { status: 500, headers: { "content-type": "application/json" } })) : real(u, o));
  }, [part, method] as const);

test("a delete that fails is said in the dialog, which stays open", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn(failing("/source", "DELETE"));
  writeProject(organization, "desk", FILES);
  await page.goto(`${base}/dashboard/desk/agents/writer`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.locator('[role="alertdialog"] button, [role="dialog"] button').first().waitFor();
  await page.evaluate(() => ([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')] as HTMLElement[]).find((b) => b.innerText === "Delete")!.click());
  await until(page, "why, in the dialog", () => page.evaluate(() => /the disk is full/.test((document.querySelector('[role="alertdialog"], [role="dialog"]') as HTMLElement | null)?.innerText ?? "")));
  await context.close();
});

test("an effort that is not one is named when the agent is saved", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  writeProject(organization, "desk", FILES);
  await page.goto(`${base}/dashboard/desk/agents/writer`);
  await page.waitForLoadState("networkidle");
  await page.locator("textarea").first().click();
  await page.evaluate(() => {
    const box = document.querySelector("textarea")!;
    const at = box.value.indexOf("description: writes") + "description: writes".length;
    box.focus();
    box.setSelectionRange(at, at);
  });
  await page.keyboard.type("\neffort: banana");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+s");
  await until(page, "the finding", async () => /config\/invalid-value/.test(await words(page)));
  await context.close();
});

test("Escape closes the assistant in an organization with no project", { skip, timeout: 180_000 }, async () => {
  const { context, page } = await signedIn();
  await page.getByRole("button", { name: "Ask AI" }).first().click();
  const panel = page.locator('[role="dialog"][aria-label="Assistant"]');
  await panel.waitFor({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await until(page, "the panel gone", async () => (await panel.count()) === 0);
  await context.close();
});

test("a sign-out the server refuses says so and stays", { skip, timeout: 180_000 }, async () => {
  const { context, page } = await signedIn(failing("/v1/auth/logout", "POST"));
  await page.goto(`${base}/dashboard/settings?tab=security`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /account menu|profile/i }).first().click();
  await page.getByRole("menuitem", { name: /sign out/i }).first().click();
  await until(page, "the notice", async () => /You are still signed in/.test(await words(page)));
  assert.doesNotMatch(page.url(), /\/login/);
  await context.close();
});

test("a phone opens the organization's map at a size to read", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  for (const p of ["one", "two", "three"]) writeProject(organization, p, FILES);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/dashboard/graph`);
  await page.locator(".react-flow__node").first().waitFor({ timeout: 30_000 });
  const zoom = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a);
  await until(page, "a readable zoom", async () => (await zoom()) >= 0.75);
  assert.ok(await page.evaluate(() => {
    const box = document.querySelector(".react-flow")!.getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")].some((n) => { const r = n.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom; });
  }), "a whole card in view");
  await context.close();
});
