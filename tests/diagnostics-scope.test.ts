// GET /v1/organization/diagnostics and /calls are the whole account's model calls
// through the gateway: a member or key limited to some workspaces is refused
// (FOL-650), and the dashboard's Diagnostics page shows them nothing.
//
//   node --import ./tests/register.mjs --test tests/diagnostics-scope.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-diagnostics-scope-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
await (await import("./people-fixture.ts")).ensurePeople("acme", [{ email: "ana@acme.test" }]);
fs.mkdirSync(path.join(process.env.FOLDRUN_DATA, "acme", "workspaces", "desk"), { recursive: true });
fs.writeFileSync(path.join(process.env.FOLDRUN_DATA, "acme", "workspaces", "desk", "AGENTS.md"), "---\nname: desk\n---\n");

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const summary = await import("../app/v1/organization/diagnostics/route.ts");
const calls = await import("../app/v1/organization/diagnostics/calls/route.ts");

const viewer = (await createApiKey("acme", "view", undefined, undefined, "viewer")).key;
const scopedAdmin = (await createApiKey("acme", "scoped admin", undefined, undefined, "admin", ["desk"])).key;
const scopedViewer = (await createApiKey("acme", "scoped viewer", undefined, undefined, "viewer", ["desk"])).key;
const req = (key: string, url: string) => new NextRequest(url, { headers: { authorization: `Bearer ${key}` } });

for (const [name, route, url] of [
  ["summary", summary, "https://app.example.test/v1/organization/diagnostics?days=7"],
  ["calls", calls, "https://app.example.test/v1/organization/diagnostics/calls?days=1"],
] as const) {
  test(`FOL-650: diagnostics ${name} — refused to a key scoped to some workspaces, whatever its role; read with every workspace`, async () => {
    for (const [who, key] of [["a scoped admin", scopedAdmin], ["a scoped viewer", scopedViewer]] as const) {
      const r = await route.GET(req(key, url));
      assert.equal(r.status, 403, who);
      const body = await r.json();
      assert.deepEqual(Object.keys(body).filter((k) => k !== "error" && k !== "code" && k !== "message"), [], `${who} is told nothing but the refusal`);
    }
    assert.equal((await route.GET(req(viewer, url))).status, 200, "a viewer with every workspace reads it");
  });
}

test("the API's schema names every field a call row answers with, requestId and traceId among them (FOL-510)", async () => {
  const { gatewayCalls } = await import("../../foldrun-platform/src/schema.ts");
  const { SHAPES } = await import("../server/openapi-shapes/platform.ts");
  type Schema = { properties: Record<string, Schema>; items: Schema };
  const calls = (SHAPES["GET /v1/organization/diagnostics/calls"]!.response as unknown as Schema).properties.calls!.items.properties;
  const columns = Object.entries(gatewayCalls).filter(([, c]) => c && typeof c === "object" && "columnType" in c).map(([name]) => name);
  assert.ok(columns.includes("requestId"), "the row's columns are read");
  assert.deepEqual(columns.filter((c) => !(c in calls)), []);
});

test("FOL-650: the Diagnostics page answers a scoped member before it reads any call", () => {
  const page = fs.readFileSync(new URL("../app/dashboard/diagnostics/page.tsx", import.meta.url), "utf8");
  const gate = page.indexOf("if ((await viewerScope()) !== null) return");
  assert.ok(gate > 0, "the page turns a scoped member away");
  for (const read of ["gatewaySummary(tenant", "recentGatewayCalls(tenant", "traceView(tenant"]) {
    assert.ok(page.indexOf(read) > gate, `${read} comes after the gate`);
  }
  assert.match(page.slice(gate, gate + 300), /observe\.page\.diagnosticsNeedsEveryWorkspace/, "and says why");
});
