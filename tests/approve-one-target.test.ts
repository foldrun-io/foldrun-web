// Approve with nothing named decides the one agent it saw waiting — by its
// index — even when another gate parks between the route's look and the
// decision's own read of the run (Codex r2, 13 Dec 2026). The decision is
// wrapped so a second gate parks exactly in that gap.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/approve-one-target.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-approve-one-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const approvalsUrl = new URL("../../foldrun-core/src/approvals.ts", import.meta.url).href;
const real = (await import(approvalsUrl)) as typeof import("../../foldrun-core/src/approvals.ts");
const seen: { step?: number }[] = [];
let between: (() => void) | null = null;
mock.module(approvalsUrl, {
  namedExports: {
    ...real,
    decideApproval: async (...args: Parameters<typeof real.decideApproval>) => {
      seen.push({ step: args[3].step });
      between?.();
      return real.decideApproval(...args);
    },
  },
});

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { RESOLVED_VERSION_HEADER } = await import("../server/api-version.ts");
const approve = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/approve/route.ts")) as unknown as {
  POST: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
};
const { writeRun, readRun } = await import("@/lib/store");

const TENANT = "acme";
const WS = "desk";
const dir = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
const { key } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");

const gate = (agent: string, status = "awaiting-approval") => ({ agent, instruction: "do it", group: 1, optional: false, approve: true, status, events: [], result: null, costUsd: 0 });
const decide = (id: string, body: unknown, version = "2026-12-16") =>
  approve.POST(
    new NextRequest(`http://localhost/v1/workspaces/${WS}/runs/${id}/approve`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", [RESOLVED_VERSION_HEADER]: version },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspace: WS, runId: id }) },
  );
/** Park the second agent too, after the route looked and before the decision reads. */
const parkSecondIn = (id: string) => {
  between = () => {
    const run = readRun(TENANT, WS, id)!;
    run.steps[1] = { ...run.steps[1], status: "awaiting-approval" } as never;
    writeRun(TENANT, WS, run);
    between = null;
  };
};

test("nothing named, one waiting: that one is decided by its index; a gate parked in between is not", async () => {
  seen.length = 0;
  writeRun(TENANT, WS, { id: "run-race", flow: "f", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [gate("writer"), gate("checker", "running")] } as never);
  parkSecondIn("run-race");
  const res = await decide("run-race", { decision: "approve" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(seen, [{ step: 0 }], "the decision was given the index it was to decide");
  assert.deepEqual(((await res.json()) as { at: number[] }).at, [0]);
  assert.deepEqual(readRun(TENANT, WS, "run-race")!.steps.map((s) => s.status), ["pending", "awaiting-approval"], "the one that parked later still waits");
});

test("nothing named, none waiting: nothing is decided, even one that parks in between", async () => {
  seen.length = 0;
  writeRun(TENANT, WS, { id: "run-none", flow: "f", status: "running", startedAt: new Date().toISOString(), finishedAt: null, steps: [gate("writer", "completed"), gate("checker", "running")] } as never);
  parkSecondIn("run-none");
  const res = await decide("run-none", { decision: "approve" });
  assert.equal(res.status, 409, await res.clone().text());
  assert.equal(readRun(TENANT, WS, "run-none")!.steps[1].status, "awaiting-approval");
});

test("an older pin still decides every one waiting, and all: true does", async () => {
  seen.length = 0;
  writeRun(TENANT, WS, { id: "run-old", flow: "f", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [gate("writer"), gate("checker")] } as never);
  const res = await decide("run-old", { decision: "approve" }, "2026-12-13");
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(seen, [{ step: undefined }]);
  assert.deepEqual(((await res.json()) as { steps: number[] }).steps, [0, 1]);
});

// FOL-793: a `!` gate's opening named by its id decides that opening only;
// a second answer to it, or its id once the agent has parked again, is a 409.
test("a gate named by its id decides that opening; a second answer, or the id after a new opening, is refused", async () => {
  seen.length = 0;
  const g = (agent: string, id: string) => ({ ...gate(agent), gate: { id, kind: "step", openedAt: new Date().toISOString() } });
  writeRun(TENANT, WS, { id: "run-gate", flow: "f", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [g("writer", "sg-0000000000000001"), g("checker", "sg-0000000000000002")] } as never);
  const res = await decide("run-gate", { decision: "approve", gate: "sg-0000000000000002", at: 1 });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(((await res.json()) as { at: number[] }).at, [1]);
  assert.deepEqual(readRun(TENANT, WS, "run-gate")!.steps.map((s) => s.status), ["awaiting-approval", "pending"], "only the named opening was decided");
  const again = await decide("run-gate", { decision: "reject", gate: "sg-0000000000000002" });
  assert.equal(again.status, 409, await again.clone().text());
  assert.match(await again.text(), /already answered/);
  // A wrong at for the named gate decides nothing.
  const wrongAt = await decide("run-gate", { decision: "approve", gate: "sg-0000000000000001", at: 1 });
  assert.equal(wrongAt.status, 409, await wrongAt.clone().text());
  // The first agent parks again under a new id: the old one reaches nothing.
  const run = readRun(TENANT, WS, "run-gate")!;
  run.steps[0] = g("writer", "sg-0000000000000003") as never;
  writeRun(TENANT, WS, run);
  const stale = await decide("run-gate", { decision: "approve", gate: "sg-0000000000000001" });
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.equal(readRun(TENANT, WS, "run-gate")!.steps[0].status, "awaiting-approval");
  // The several-waiting refusal names each gate's id.
  writeRun(TENANT, WS, { id: "run-two", flow: "f", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [g("writer", "sg-0000000000000004"), g("checker", "sg-0000000000000005")] } as never);
  const two = await decide("run-two", { decision: "approve" });
  assert.equal(two.status, 400);
  const body = (await two.json()) as { waiting: { at: number; gate?: string }[] };
  assert.deepEqual(body.waiting.map((w) => w.gate), ["sg-0000000000000004", "sg-0000000000000005"]);
});
