// The waited answer says why a step has not started (9 Dec 2026, the burst
// test): a 202 carried each step's status alone, so a caller polling with
// ?wait=true saw "running" for minutes while its sandbox waited for a
// machine. Each step now carries `roomWait` (waiting for room in the
// account's limits) and `placementWait` (its sandbox waiting for a machine:
// placement, machine or capacity, and since when), null otherwise.
//
//   node --import ./tests/register.mjs --test tests/wait-placement.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-wait-placement-"));
delete process.env.FOLDRUN_DATABASE_URL;

const { NextRequest } = await import("next/server");
const { waitAndRespond } = await import("../server/wait.ts");
const { createFlowRun } = await import("../../foldrun-core/src/runner.ts");
const { writeRun, runFilePath } = await import("../../foldrun-core/src/store.ts");

test("an ended run's answer shows no step waiting, whatever its stopped steps still say (Codex r5)", async () => {
  fs.mkdirSync(path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/desk/runs"), { recursive: true });
  const run = createFlowRun("acme", "desk", [{ agent: "a", instruction: "work", group: 1, optional: false }], "f", "running");
  const since = "2026-12-09T02:09:01.000Z";
  run.status = "failed";
  run.steps[0].status = "running";
  run.steps[0].roomWait = { since, why: "full", cpus: 1, memGiB: 1 };
  run.steps[0].placementWait = { since, kind: "capacity" };
  const raw = JSON.stringify(run, null, 2);
  writeRun("acme", "desk", run);
  fs.writeFileSync(runFilePath("acme", "desk", run.id), raw);
  const res = await waitAndRespond(new NextRequest("http://x/v1/x?wait=true&timeout=0.01"), "acme", "desk", run, { role: "admin" });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { steps: { placementWait: unknown; roomWait: unknown }[] };
  assert.equal(body.steps[0].roomWait, null);
  assert.equal(body.steps[0].placementWait, null);
});

test("a waited 202 says, per step, that it waits for room or for a machine, and since when", async () => {
  fs.mkdirSync(path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/desk/runs"), { recursive: true });
  const step = (agent: string) => ({ agent, instruction: "work", group: 1, optional: false });
  const run = createFlowRun("acme", "desk", [step("a"), step("b"), step("c")], "f", "running");
  const since = "2026-12-09T02:09:01.000Z";
  run.steps[0].status = "running";
  run.steps[0].placementWait = { since, kind: "capacity" };
  run.steps[1].roomWait = { since, why: "8 of this account's 8 vCPU is held", cpus: 2, memGiB: 4 };
  run.steps[1].status = "running";
  run.steps[1].placementWait = { since, kind: "machine" }; // both said: room comes first, as the run page reads it (Codex r7)
  // A step a lost worker's recovery ended, with what it said before: no wait any more.
  run.steps[2].status = "failed";
  run.steps[2].placementWait = { since, kind: "placement" };
  run.steps[2].roomWait = { since, why: "full", cpus: 1, memGiB: 1 };
  // A restarted worker's step, pending with its sandbox kept to re-attach: still waiting (Codex r2).
  run.steps.push({ ...run.steps[0], agent: "d", status: "pending", sandbox: { kind: "k8s", ref: "p", consumed: 0, since }, placementWait: { since, kind: "machine" } });
  // Stored as an older writer left it, past the write-time clean-up (Codex r4, r5): serialized before writeRun tidies the object.
  const raw = JSON.stringify(run, null, 2);
  writeRun("acme", "desk", run);
  fs.writeFileSync(runFilePath("acme", "desk", run.id), raw);
  const res = await waitAndRespond(new NextRequest("http://x/v1/x?wait=true&timeout=0.01"), "acme", "desk", run, { role: "admin" });
  assert.equal(res.status, 202);
  const body = (await res.json()) as { timedOut: boolean; steps: { placementWait: unknown; roomWait: unknown }[] };
  assert.equal(body.timedOut, true);
  assert.deepEqual(body.steps[0].placementWait, { since, kind: "capacity" });
  assert.equal(body.steps[0].roomWait, null);
  assert.deepEqual(body.steps[1].roomWait, { since, why: "8 of this account's 8 vCPU is held", cpus: 2, memGiB: 4 });
  assert.equal(body.steps[1].placementWait, null);
  assert.equal(body.steps[2].roomWait, null, "an ended step waits for nothing");
  assert.equal(body.steps[2].placementWait, null, "an ended step waits for nothing");
  assert.deepEqual(body.steps[3].placementWait, { since, kind: "machine" }, "re-attaching: still waiting");
});
