// The 2026-12-13 VersionChange: hook events renamed <thing>.before/.after;
// a caller pinned earlier gets the old names back in the hooks list and the
// hook test answer (a pinned CLI dispatches on `start` and `delivery`).
//
//   node --import ./tests/register.mjs --test tests/hook-events-version.test.ts

import test from "node:test";
import assert from "node:assert/strict";
const { downgradeBody } = await import("../server/api-version.ts");

test("a pin before 2026-12-13 gets the old hook event names; today's pin the new", () => {
  const body = { hooks: [{ name: "g", on: "run.before" }, { name: "d", on: "webhook.before" }], recent: [{ event: "tool.before", text: "keep tool.before in prose" }] };
  const ctx = { method: "GET", path: "/v1/workspaces/desk/hooks", status: 200 };
  const old = downgradeBody(body, "2026-11-30", ctx) as typeof body;
  assert.deepEqual(old.hooks.map((h) => h.on), ["start", "delivery"]);
  assert.equal(old.recent[0].event, "tool.call");
  assert.equal(old.recent[0].text, "keep tool.before in prose");
  assert.deepEqual(downgradeBody(body, "2026-12-13", ctx), body);
  const t = downgradeBody({ on: "agent.after", hook: "x" }, "2026-11-30", { method: "POST", path: "/v1/workspaces/desk/hooks/x/test", status: 200 }) as { on: string };
  assert.equal(t.on, "step.end");
});
