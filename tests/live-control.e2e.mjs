// PLAYWRIGHT_CORE=/path/to/playwright-core node --test tests/live-control.e2e.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

test("two live viewers, one driver, handback and discard", { skip: !process.env.PLAYWRIGHT_CORE, timeout: 90000 }, async t => {
  const data = mkdtempSync(tmpdir() + "/live-e2e-"), root = data + "/default/projects/demo";
  mkdirSync(root + "/runs/run-test/outputs/scout", { recursive: true });
  writeFileSync(root + "/runs/run-test/outputs/scout/demo.webm", "fixture");
  writeFileSync(root + "/AGENTS.md", "---\nname: demo\n---\n");
  const startedAt = new Date().toISOString(), status = "running";
  writeFileSync(root + "/runs/run-test.json", JSON.stringify({ id: "run-test", flow: "adhoc:scout", status, startedAt, finishedAt: null,
    steps: [{ agent: "scout", group: 1, instruction: "browse", status, startedAt, events: [] }] }));
  const server = spawn("node_modules/.bin/next", ["dev", "-H", "127.0.0.1", "-p", "48223"], { stdio: "inherit",
    env: { ...process.env, FOLDRUN_DATA: data, FOLDRUN_DEV_NO_AUTH: "1", FOLDRUN_DISABLE_SCHEDULER: "1", FOLDRUN_DISABLE_WORKER: "1", FOLDRUN_CLOUDAGENT_HOSTS: "localhost" } });
  t.after(() => { server.kill(); rmSync(data, { recursive: true, force: true }); });
  const browser = await createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE).chromium.launch();
  t.after(() => browser.close());
  const a = await browser.newPage(), b = await browser.newPage(), events = [];
  const modes = [], down = Promise.withResolvers(), ack = Promise.withResolvers(), up = Promise.withResolvers();
  let holder, epoch = 0, failStatus = true;
  for (const page of [a, b]) {
    await page.addInitScript(() => {
      const jpeg = document.createElement("canvas").toDataURL("image/jpeg").split(",")[1];
      window.EventSource = class extends EventTarget {
        constructor(url) {
          super();
          if (!url.includes("/live/stream")) return;
          window.signal = (type, extra) => this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify({ jpeg, url: "https://example.org/path", digest: "d", at: new Date(), sessionId: "s", generation: 1, pageEpoch: 1, frameId: "f", viewport: { width: 300, height: 150 }, contentRect: { x: 0, y: 0, width: 300, height: 150 }, ...extra }) }));
          this.timer = setInterval(() => window.signal("frame"), 500);
          window.pauseFrames = () => clearInterval(this.timer);
        }
        close() { clearInterval(this.timer); }
      };
    });
    await page.route(/\/live\/(control|input)\b/, async route => {
      const request = route.request(), body = request.postDataJSON(), client = body?.clientId ?? new URL(request.url()).searchParams.get("clientId");
      assert.ok(client);
      if (!body && page === a && failStatus) {
        failStatus = false;
        return route.fulfill({ status: 503, json: { type: "error", error: { type: "overloaded_error", message: "Try again." } } });
      }
      if (body?.action === "take") { assert.ok(body.acknowledged && !holder); holder = client; epoch++; }
      if (body?.action === "release") { modes.push(body.mode); holder = undefined; epoch++; }
      if (body?.events) {
        assert.equal(client, holder);
        assert.equal(body.firstSeq, events.length + 1);
        events.push(...body.events);
        if (body.events.some(e => e.key === "Shift" && e.action === "down")) { down.resolve(body); await ack.promise; }
        if (body.events.some(e => e.key === "Shift" && e.action === "up")) up.resolve(body);
        return route.fulfill({ json: { input: { batchId: "batch", accepted: body.events.length, status: "queued" } } });
      }
      return route.fulfill({ json: { control: { sessionId: "s", generation: 1, epoch, state: holder ? "held" : "idle", mine: holder === client,
        controlId: holder === client ? "c" : undefined, warning: "shared", remainingSec: 300, renewMs: 5000, creditsPerSec: 0.01,
        maxAdditionalCredits: 3, outcome: "applied", lastAck: events.length, expiresAt: new Date(Date.now() + 15000).toISOString() } } });
    });
    const url = `http://${page === a ? "127.0.0.1" : "localhost"}:48223/dashboard/demo/runs/run-test`;
    for (let i = 0; i < 30; i++) { if (await page.goto(url).catch(() => null)) break; await page.waitForTimeout(500); }
  }
  const take = a.getByRole("button", { name: "Take control" });
  await a.getByText(/36 credits\/hour/).waitFor();
  assert.ok(await take.isDisabled());
  await a.getByRole("checkbox", { name: /visibility/ }).press("Space"); await take.press("Enter");
  await a.getByText("You have control").waitFor(); await b.waitForFunction(() => !!window.signal);
  await b.evaluate(() => window.signal("control")); await b.getByText("کنترل در دست بینندهٔ دیگری است").waitFor();
  assert.equal(await b.locator("html").getAttribute("dir"), "rtl");
  const field = a.getByRole("textbox", { name: /Focus the live page/ });
  await a.bringToFront(); await a.setViewportSize({ width: 1150, height: 900 }); await a.evaluate(() => document.body.style.zoom = "90%");
  await field.hover(); await a.mouse.down(); await field.hover({ position: { x: 120, y: 80 } }); await a.mouse.up(); await a.mouse.wheel(0, 30);
  const ime = await a.context().newCDPSession(a);
  await ime.send("Input.imeSetComposition", { text: "س", selectionStart: 1, selectionEnd: 1 });
  await ime.send("Input.insertText", { text: "سلام" }); await field.press("ArrowDown");
  await a.waitForTimeout(350);
  assert.deepEqual(events.filter(e => e.type === "text").map(e => e.text), ["سلام"]);
  assert.deepEqual(new Set(events.map(e => e.type)), new Set(["pointer", "wheel", "text", "key"]));
  // A replacement JPEG can be loading when the operator releases a key or pointer.
  await a.mouse.down();
  await a.keyboard.down("Control");
  await a.evaluate(() => { for (const img of document.images) Object.defineProperty(img, "complete", { configurable: true, value: false }); });
  await a.mouse.up();
  await a.keyboard.up("Control");
  await a.evaluate(() => { for (const img of document.images) delete img.complete; });
  await a.waitForTimeout(350);
  assert.deepEqual(events.slice(-2).map(e => [e.type, e.action]), [["pointer", "up"], ["key", "up"]]);
  // Teardown must queue ups even while the previous POST is waiting for its ack.
  await a.evaluate(() => window.pauseFrames());
  await field.hover(); await a.mouse.down(); await a.keyboard.down("Shift");
  await a.evaluate(() => window.signal("frame", { frameId: "new" }));
  assert.equal((await down.promise).frameId, "f");
  await a.evaluate(() => window.signal("error")); await field.waitFor({ state: "detached" });
  ack.resolve();
  const released = await up.promise;
  assert.equal(released.frameId, "new");
  assert.deepEqual(released.events.map(e => [e.type, e.action]), [["key", "up"], ["pointer", "up"]]);
  await a.keyboard.up("Shift"); await a.mouse.up();
  await a.evaluate(() => window.signal("frame")); await field.waitFor();
  await field.focus();
  await a.keyboard.insertText("last");
  await a.getByRole("button", { name: "Hand back" }).click();
  await a.getByRole("checkbox", { name: /visibility/ }).click(); await take.click();
  assert.equal(events.at(-1).text, "last");
  await a.getByRole("button", { name: "Discard", exact: true }).click(); await take.waitFor();
  assert.deepEqual(modes, ["handback", "discard"]);

  await a.evaluate(() => {
    window.signal("frame", { digest: "two", frameId: "two", at: new Date(Date.now() - 20) });
    window.signal("frame", { digest: "three", frameId: "three" });
  });
  await a.getByRole("slider", { name: "Rewind the live view" }).press("ArrowLeft");
  await a.getByText(/s behind/).first().waitFor();
  await a.evaluate(() => { window.signal("suspend"); window.signal("frame"); });
  await a.getByAltText("What scout's browser shows").waitFor();
  await take.waitFor();
  await a.getByText("▶ demo").click();
  const video = await a.locator("video[controls]").elementHandle();
  for (const type of ["control", "error", "frame"]) {
    await a.evaluate(type => window.signal(type), type);
    await a.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.ok(await video.evaluate(v => v.isConnected), type);
  }
});
