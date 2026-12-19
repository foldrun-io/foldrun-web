import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectMove, ProjectMoveResult } from "../components/project-move.tsx";
import { moveSelection } from "../components/project-move-selection.ts";

test("inbox ignores stale detail requests and decision refreshes after selection changes", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const failed = Promise.withResolvers<string>();
  const requests = [first, second, failed];
  const loaded: string[] = [];
  const shown: string[] = [];
  const selection = moveSelection((id) => {
    loaded.push(id);
    return requests.shift()!.promise;
  }, (detail) => shown.push(detail), () => assert.fail("stale failures must be ignored"));

  const openingFirst = selection.select("first");
  const openingSecond = selection.select("second");
  await selection.refresh("first");
  second.resolve("second detail");
  await openingSecond;
  first.resolve("first detail");
  await openingFirst;
  await selection.refresh("first");
  assert.deepEqual(loaded, ["first", "second"]);
  assert.deepEqual(shown, ["second detail"]);

  const refreshing = selection.refresh("second");
  assert.deepEqual(loaded, ["first", "second", "second"]);
  selection.clear();
  failed.reject(new Error("detail request failed"));
  await refreshing;
  assert.deepEqual(shown, ["second detail"]);
});

test("Project Settings describes preview availability and renders impact, blockers and capacity", () => {
  const section = renderToStaticMarkup(createElement(ProjectMove, { tenant: "source", workspace: "desk", userId: "owner", offersEnabled: false }));
  assert.match(section, /Move project/);
  assert.doesNotMatch(section, /<button[^>]*>Send/);
  const enabled = renderToStaticMarkup(createElement(ProjectMove, { tenant: "source", workspace: "desk", userId: "owner", offersEnabled: true }));
  assert.match(enabled, /Send offer/);
  const result = renderToStaticMarkup(createElement(ProjectMoveResult, { preview: {
    impact: [{ kind: "vault_secrets", disposition: "moves", count: 1, names: ["TOKEN"] },
      { kind: "repo_link", disposition: "reconnect", count: 1 }],
    blockers: [{ code: "shared_turns", count: 1 }],
    capacity: {
      projects: { used: 3, limit: 3, fits: false, nameAvailable: false },
      storage: { usedBytes: 40, incomingBytes: 60, projectedBytes: 100, includedBytes: 80, withinAllowance: false },
    },
  } }));
  assert.match(result, /Project secrets \(1\) \(TOKEN\)/);
  assert.match(result, /Repository link/);
  assert.match(result, /Shared turns in progress/);
  assert.match(result, /no free project slot/);
  assert.match(result, /100 bytes/);
  assert.match(result, /above the included allowance/);
});

test("both move catalogs expand the shared project term across capacity and impact labels", async () => {
  const { expandTerms } = await import("../i18n/index.ts");
  const catalogs = await Promise.all([
    import("../messages/en/workspace.json", { with: { type: "json" } }),
    import("../messages/fa/workspace.json", { with: { type: "json" } }),
  ]);
  for (const { default: catalog } of catalogs) {
    const expanded = expandTerms(catalog["project-move"], {
      workspace: { one: "TEST_TERM", One: "TEST_TERM" },
      account: { one: "TEST_ORGANIZATION" },
    });
    for (const key of ["projectUnlimited", "projectLimit", "projectFull", "nameTaken", "pauseState", "skills",
      "itemMemberGrants", "itemScopedInvites", "itemAvatar", "itemApiKeys", "itemApiKeyGrants", "itemMemory",
      "itemProjectHistory", "itemVaultSecrets"]) assert.match(String(expanded[key]), /TEST_TERM/, key);
  }
});

test("polling a moving receipt keeps all loaded inbox rows and the next cursor", async () => {
  const { refreshMovingReceipt } = await import("../components/project-move-inbox.tsx");
  const { moveReceipt } = await import("../server/project-move-offers.ts");
  const base = {
    id: "first", project: "desk", source: "source", target: "target", status: "requested",
    expiresAt: new Date(Date.now() + 60_000).toISOString(), revision: 0,
    sourceActor: "source-owner", sourceStay: null, sourceInstance: "head", sendFingerprint: "", decisions: {}, notices: [],
  } as const;
  const first = moveReceipt({ ...base, notices: [] }, "incoming");
  const moving = moveReceipt({ ...base, id: "second", status: "moving", notices: [] }, "incoming");
  const finished = { ...moving, status: "moved" as const };
  assert.deepEqual(refreshMovingReceipt({ moves: [first, moving], nextCursor: "second" }, finished),
    { moves: [first, finished], nextCursor: "second" });
});
