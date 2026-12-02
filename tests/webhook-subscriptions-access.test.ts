// FOL-683: who may see the account's webhook subscriptions beyond the role
// and scope the authz matrix checks — a read-only view (support looking at
// the account) reads as an owner, and still sees none of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { refuseReadOnlyView } from "../server/webhook-subscriptions.ts";
import { ApiError } from "../server/api.ts";

test("a read-only view is refused; an ordinary caller is not", () => {
  assert.throws(() => refuseReadOnlyView({ readOnly: true }), (e: unknown) => e instanceof ApiError && e.status === 403);
  assert.doesNotThrow(() => refuseReadOnlyView({ readOnly: false }));
  assert.doesNotThrow(() => refuseReadOnlyView({}));
});

test("a project filter names projects that exist: a name kept for a later project is refused", async () => {
  const { refuseUnknownWorkspaces } = await import("../server/webhook-subscriptions.ts");
  const fs = await import("node:fs");
  const { workspaceDir } = await import("@/lib/store");
  const tenant = "subs-scope";
  fs.mkdirSync(workspaceDir(tenant, "desk"), { recursive: true });
  assert.doesNotThrow(() => refuseUnknownWorkspaces(tenant, { workspaces: ["desk"] }));
  assert.doesNotThrow(() => refuseUnknownWorkspaces(tenant, { workspaces: null }));
  assert.throws(() => refuseUnknownWorkspaces(tenant, { workspaces: ["desk", "later"] }), (e: unknown) => e instanceof ApiError && e.status === 400 && /later/.test(e.message));
});
