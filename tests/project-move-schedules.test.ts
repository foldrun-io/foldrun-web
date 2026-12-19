import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { PlanLimitsAnswer } from "@/platform/plan-limits";

const policy = await import("@/platform/plan-limits");
const limits = {
  on: true, tier: "wallet", planUrl: null, forSale: [], table: {},
  overrides: { scheduled_flows: 1, a2a_publish: false, schedule_min_minutes: 60 },
} as unknown as PlanLimitsAnswer;
mock.module(import.meta.resolve("@/platform/plan-limits"), { namedExports: { ...policy, enforcedLimits: async () => limits } });

const database = await import("@/platform/db");
let heads: { workspace: string; revision_id: string }[] = [];
mock.module(import.meta.resolve("@/platform/db"), {
  namedExports: {
    ...database,
    db: () => ({ query: async (sql: string, args: string[]) => {
      assert.match(sql, /FROM workspace_heads/);
      assert.deepEqual(args, ["destination", "incoming"]);
      return { rows: heads };
    } }),
  },
});

const revisions = await import("@/lib/workspace-revisions");
const hourly = { path: "flows/hourly.md", content: '---\ntrigger: schedule\nschedule: "0 * * * *"\n---\n' };
mock.module(import.meta.resolve("@/lib/workspace-revisions"), {
  namedExports: {
    ...revisions,
    snapshotFiles: async (...args: string[]) => {
      assert.deepEqual(args, ["destination", "committed-on-another-pod", "durable-head", "flows"]);
      return [hourly];
    },
  },
});

test("move schedule validation ignores inherited publication and counts an unmirrored destination head", async () => {
  const { assertMoveScheduleLimits } = await import("../server/workspace-policy.ts");
  const published = { path: "flows/published.md", content: "---\na2a:\n  publish: true\n---\n" };
  await assertMoveScheduleLimits("destination", "incoming", [hourly, published]);

  heads = [{ workspace: "committed-on-another-pod", revision_id: "durable-head" }];
  await assert.rejects(assertMoveScheduleLimits("destination", "incoming", [hourly, published]),
    { code: "plan_limit", planLimit: { limit: "scheduled_flows", plan: "wallet", allowed: 1, current: null, upgrade: null } });
  const tooFrequent = { ...hourly, content: hourly.content.replace("0 * * * *", "*/5 * * * *") };
  await assert.rejects(assertMoveScheduleLimits("destination", "incoming", [tooFrequent, published]),
    { code: "plan_limit", planLimit: { limit: "schedule_min_minutes", plan: "wallet", allowed: 60, current: null, upgrade: null } });
});
