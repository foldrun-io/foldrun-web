import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectMove, ProjectMoveResult } from "../components/project-move.tsx";

test("Project Settings describes preview availability and renders impact, blockers and capacity", () => {
  const section = renderToStaticMarkup(createElement(ProjectMove, { tenant: "source", workspace: "desk", userId: "owner" }));
  assert.match(section, /Move project/);
  assert.match(section, /Sending the offer comes later/);
  assert.doesNotMatch(section, /<button[^>]*>Send/);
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
    const expanded = expandTerms(catalog["project-move"], { workspace: { one: "TEST_TERM", One: "TEST_TERM" } });
    for (const key of ["projectUnlimited", "projectLimit", "projectFull", "nameTaken", "pauseState", "skills",
      "itemMemberGrants", "itemScopedInvites", "itemAvatar", "itemApiKeys", "itemApiKeyGrants", "itemMemory",
      "itemProjectHistory", "itemVaultSecrets"]) assert.match(String(expanded[key]), /TEST_TERM/, key);
  }
});
