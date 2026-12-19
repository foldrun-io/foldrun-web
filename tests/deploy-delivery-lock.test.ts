import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("a source writer enters while the claimed after-hook is running", async t => {
  process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-hook-lock-"));
  t.after(() => fs.rmSync(process.env.FOLDRUN_DATA!, { recursive: true, force: true }));
  const { saveWorkspace } = await import("@/lib/store");
  const { saveDeployEvent } = await import("@/lib/deploy-events");
  const { withSourceLock } = await import("@/lib/source-lock");
  const hooks = await import("@/lib/platform-hooks");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  mock.module(import.meta.resolve("@/lib/platform-hooks"), { namedExports: { ...hooks, runPlatformHooks: async () => {
    entered.resolve(); await release.promise; return { results: [] };
  } } });
  const { deliverDeployEvents } = await import("../server/deploy-event-worker");
  saveWorkspace("acme", "desk", [{ path: "AGENTS.md", content: "# Desk" }], { operationId: "event" });
  saveDeployEvent("acme", "desk", { id: "event", actor: "me", detail: {}, input: {} as never, policy: [],
    completed: [], lines: [], hooks: [{ name: "slow", code: "", timeoutSec: 10 }] });
  const delivery = deliverDeployEvents("acme", "desk", "event");
  await entered.promise;
  const writing = withSourceLock("acme", "desk", async () => true);
  try { assert.equal(await Promise.race([writing, new Promise(r => setTimeout(() => r(false), 400))]), true); }
  finally { release.resolve(); await Promise.all([writing, delivery]); }
});
