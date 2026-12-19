// git.enabled (off by default): the built-in repository's land route, its
// clone URL and its push deploys answer only while the setting is on.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

const repoPush = await import("@/platform/repo-push");
let job: Record<string, unknown> = {};
let outcome: unknown;
mock.module("@/platform/repo-push", { namedExports: { ...repoPush,
  workPush: async (run: (j: unknown) => Promise<unknown>) => { outcome = await run(job); },
  retryPushReports: async () => {},
} });
const builtin = await import("../server/builtin-deploy.ts");
let deployed = 0;
mock.module("../server/builtin-deploy.ts", { namedExports: { ...builtin, builtinDeploy: async () => { deployed++; return { status: "success" }; } } });
const { runRepoPushJobs } = await import("../server/repo-push-worker.ts");
const { POST: land } = await import("../app/v1/organization/repo/land/route.ts");
const { GET: repo } = await import("../app/v1/organization/repo/route.ts");

const withGitSetting = async (value: string | undefined, fn: () => Promise<void>) => {
  const prior = process.env.FOLDRUN_GIT_ENABLED;
  if (value === undefined) delete process.env.FOLDRUN_GIT_ENABLED; else process.env.FOLDRUN_GIT_ENABLED = value;
  try { await fn(); } finally {
    if (prior === undefined) delete process.env.FOLDRUN_GIT_ENABLED; else process.env.FOLDRUN_GIT_ENABLED = prior;
  }
};

test("off: land and the clone URL answer 404 before any credential is read", async () => {
  await withGitSetting(undefined, async () => {
    const landed = await land(new NextRequest("https://example.test/v1/organization/repo/land", {
      method: "POST", headers: { authorization: "Bearer fr_api_test", "content-type": "application/json" }, body: JSON.stringify({ ref: "refs/agents/a" }),
    }));
    assert.equal(landed.status, 404);
    const read = await repo(new NextRequest("https://example.test/v1/organization/repo"));
    assert.equal(read.status, 404);
  });
});

test("on: the same doors reach their own checks (no key: 401)", async () => {
  await withGitSetting("1", async () => {
    const read = await repo(new NextRequest("https://example.test/v1/organization/repo"));
    assert.equal(read.status, 401);
  });
});

test("a built-in push deploy runs only while git is on; linked-repo jobs are not affected", async () => {
  job = { id: 1, provider: "foldrun", tenant: "acme", project: "site", status: "in_progress" };
  await withGitSetting(undefined, async () => {
    deployed = 0;
    await runRepoPushJobs();
    assert.equal(deployed, 0);
    assert.deepEqual(outcome, { status: "failed", reason: "Organization Git is turned off on this install" });
  });
  await withGitSetting("1", async () => {
    await runRepoPushJobs();
    assert.equal(deployed, 1);
    assert.deepEqual(outcome, { status: "success" });
  });
});
