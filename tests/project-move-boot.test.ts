import assert from "node:assert/strict";
import { mock, test } from "node:test";

const stub = (module: string, namedExports: Record<string, unknown>) => mock.module(import.meta.resolve(module), { namedExports });
stub("@/lib/ops-log.ts", { installOpsBoundary: () => {}, opsLog: () => {}, opsError: assert.fail, withOpsReason: (err: Error) => err });
stub("@/server/dev-auth-guard.ts", { devAuthStartupError: () => undefined });
stub("@/platform/boot.ts", { prepareWhenDatabaseAnswers: async () => {}, markBooted: () => {}, roleOf: () => "web" });
stub("@/platform/db.ts", { databaseEnabled: () => true });
stub("@/server/users.ts", { importUsersFromFile: async () => 0, resumeSignupProvisioning: async () => {} });
stub("@/platform/housekeeping", { withHousekeeping: async (_name: string, work: () => Promise<void>) => work() });
stub("@/server/restore-notices", { pendingRestoreNotices: async () => [], deliverRestoreNotice: async () => {} });
stub("@/server/cli-login", { sweepExpiredCliGrants: async () => {} });
stub("@/server/auth.ts", { importApiKeys: async () => 0 });
stub("@/server/service-accounts.ts", { importServiceAccounts: async () => 0 });
stub("@/server/hosted-services.ts", { startHostedServices: async () => {} });
stub("@/platform/tracked-customers.ts", { startCustomerBeats: () => {} });
stub("@/platform/organization-repo", { retireGitBundles: async () => {} });
stub("@/platform/organization-repo-source", { commitNextSource: async () => {} });
const jobs = mock.fn(async () => {});
stub("@/server/project-move-worker.ts", { runProjectMoveJobs: jobs });
stub("@/server/repo-push-worker.ts", { runRepoPushJobs: async () => {} });
stub("@/server/project-operations", { resumeProjectOperations: async () => {} });

test("a web process starts reserved move jobs with flow scheduling disabled", async (t) => {
  process.env.NEXT_RUNTIME = "nodejs";
  process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
  delete process.env.FOLDRUN_ROLE;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { register } = await import("../instrumentation.ts");
  await register();
  t.mock.timers.tick(5_000);
  assert.ok(jobs.mock.callCount() > 0);
});
