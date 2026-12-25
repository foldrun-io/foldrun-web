// In a real browser: what the two text editors do after a save (25 Dec 2026).
//
// Opt-in, outside `npm test` (the name has e2e in it); the server and the
// switches are e2e-dashboard.ts's:
//
//   FOLDRUN_E2E=1 node --import ./tests/register.mjs --test tests/editors.e2e.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { base, closeDashboard, openDashboard, signedIn, writeProject, type Page } from "./e2e-dashboard.ts";

const ON = process.env.FOLDRUN_E2E === "1";
const skip = !ON && "set FOLDRUN_E2E=1";
before(() => (ON ? openDashboard() : undefined));
after(() => (ON ? closeDashboard() : undefined));

const FILES = {
  "AGENTS.md": "---\nname: desk\n---\n\nA desk.\n",
  "agents/writer/agent.md": "---\nname: writer\ndescription: writes\n---\n\nWrite one.\n\nThe end.\n",
  "flows/daily.md": "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write\n",
};
const words = (page: Page) => page.evaluate(() => document.body.innerText);
async function until(page: Page, what: string, ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await page.waitForTimeout(100);
  }
  assert.fail(`never: ${what}\n${(await words(page)).slice(0, 3000)}`);
}

test("the flow's text: an extra blank line or no final newline saves, once and again", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn((c) => c.addInitScript(() => localStorage.setItem("foldrun.flow.mode", "text")));
  const file = path.join(writeProject(organization, "desk", FILES), "flows/daily.md");
  await page.goto(`${base}/dashboard/desk/flows?flow=daily`);
  await page.locator(".cm-content").first().click();
  for (const [typed, stored] of [
    [" two\n\n\n", "1. [[writer]] — write two\n"],
    ["Backspace", "1. [[writer]] — write tw\n"],
    [" three", "1. [[writer]] — write tw three\n"],
  ]) {
    if (typed === "Backspace") {
      // The final newline and one letter: text that ends in no newline.
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
    } else {
      await page.keyboard.press("ControlOrMeta+End");
      if (await page.evaluate(() => !document.querySelector(".cm-line:last-child")?.textContent)) await page.keyboard.press("ArrowLeft");
      await page.keyboard.type(typed);
    }
    assert.match(await words(page), /Unsaved changes/);
    await page.keyboard.press("ControlOrMeta+s");
    await until(page, `${JSON.stringify(typed)} is in the file`, () => fs.readFileSync(file, "utf8").endsWith(stored));
    await until(page, "the page says it is saved, and only that", async () => !/Unsaved changes/.test(await words(page)));
    assert.doesNotMatch(await words(page), /changed since/);
  }
  await context.close();
});

test("the agent's file: a save keeps the caret, says Saved, and names what the checks found", { skip, timeout: 180_000 }, async () => {
  const { context, page, organization } = await signedIn();
  const file = path.join(writeProject(organization, "desk", FILES), "agents/writer/agent.md");
  await page.goto(`${base}/dashboard/desk/agents/writer`);
  await page.locator("textarea").first().click();
  await page.waitForLoadState("networkidle");
  const caret = (after: string) =>
    page.evaluate((text) => {
      const box = document.querySelector("textarea")!;
      const at = box.value.indexOf(text) + text.length;
      box.focus();
      box.setSelectionRange(at, at);
    }, after);
  await caret("Write one");
  await page.keyboard.type(" thing");
  await page.keyboard.press("ControlOrMeta+s");
  await until(page, "Saved", async () => /\bSaved\b/.test(await words(page)));
  // The page has refreshed around the box by now.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  await page.keyboard.type(" more");
  assert.equal(await page.evaluate(() => document.querySelector("textarea")!.value.includes("Write one thing more.")), true, "typing goes on where the caret was");
  await caret("description: writes");
  await page.keyboard.type("\nfoo: 1");
  await page.keyboard.press("ControlOrMeta+s");
  await until(page, "the finding the Checks page shows", async () => /config\/unknown-field/.test(await words(page)));
  assert.match(fs.readFileSync(file, "utf8"), /foo: 1\n---\n\nWrite one thing more\./);
  await page.goto(`${base}/dashboard/desk/checks`);
  await until(page, "the same on the Checks page", async () => /config\/unknown-field/.test(await words(page)));
  await context.close();
});
