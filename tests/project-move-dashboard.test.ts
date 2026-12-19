import assert from "node:assert/strict";
import { mock, test } from "node:test";

const syncing = Promise.withResolvers<void>();
const started = Promise.withResolvers<void>();
mock.module(import.meta.resolve("next/headers.js"), { namedExports: { cookies: async () => new Map() } });
mock.module(import.meta.resolve("@/server/users"), {
  namedExports: {
    SESSION_COOKIE: "test",
    verifySession: async () => ({ id: "receiver", tenant: "target" }),
    allowedWorkspaces: async () => ["incoming"],
  },
});
mock.module(import.meta.resolve("@/platform/project-move-fence"), {
  namedExports: { assertProjectMoveAccess: async () => "moved_target" },
});
mock.module(import.meta.resolve("@/lib/workspace-revisions"), {
  namedExports: {
    syncFromHeads: async (tenant: string, project: string) => {
      assert.deepEqual([tenant, project], ["target", "incoming"]);
      started.resolve();
      await syncing.promise;
    },
    syncTenantFromHeads: async () => assert.fail("only the named project should sync"),
  },
});

test("the incoming Settings request waits for its project mirror", async () => {
  const { freshenDashboardProject } = await import("../server/fresh.ts");
  let ready = false;
  const incoming = freshenDashboardProject("incoming").then((tenant) => {
    ready = true;
    return tenant;
  });
  await started.promise;
  assert.equal(ready, false);
  syncing.resolve();
  assert.equal(await incoming, "target");
});

test("mirror-reading child pages await freshness without depending on their layout", async () => {
  const fs = await import("node:fs/promises");
  const root = new URL("../app/dashboard/[workspace]/", import.meta.url);
  const names = await fs.readdir(root, { recursive: true });
  for (const name of names.filter((name) => name === "page.tsx" || name.endsWith("/page.tsx"))) {
    if (name === "triggers/page.tsx") continue; // Redirect only.
    const source = await fs.readFile(new URL(name, root), "utf8");
    assert.match(source, /const tenant = await freshenDashboardProject\(workspace, requestedTenant\)/, name);
    const firstRead = source.search(/fs\.existsSync\(workspaceDir|const dir = workspaceDir|if \(!listWorkspaces/);
    assert.ok(firstRead === -1 || firstRead > source.indexOf("await freshenDashboardProject("), name);
  }
});
