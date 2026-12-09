// ?wait is held at most WAIT_MAX_S from when the request arrived (9 Dec 2026):
// cloudhost asked `?wait=true&timeout=900` and the edge in front of the
// platform cut the silent request at ~120 s with its own plain-text 524 while
// the run went on — the caller never got the verdict. Now the answer comes
// in time: the 202 with the run's id and a Location to ask again.
//
//   node --import ./tests/register.mjs --test tests/wait-cap.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-wait-cap-"));
delete process.env.FOLDRUN_REDIS_URL;
// The file stores only: never keys or runs in a database the shell points at.
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DATABASE_DIRECT_URL;

const { WAIT_MAX_S, markArrival, waitBudgetMs, waitAndRespond } = await import("../server/wait.ts");
const { createFlowRun } = await import("@/lib/runner");

const at = (q: string) => new NextRequest(`http://localhost:3900/v1/workspaces/desk/runs/run-x${q}`);

test("the wait is at most WAIT_MAX_S, under what the edge allows; a shorter timeout is honoured", () => {
  assert.ok(WAIT_MAX_S <= 100, "below the edge's ~120 s cut, with room for the start");
  const long = at("?wait=true&timeout=900");
  const short = at("?wait=true&timeout=20");
  const none = at("?wait=true");
  for (const r of [long, short, none]) markArrival(r);
  const t0 = Date.now();
  assert.ok(waitBudgetMs(long, t0) <= WAIT_MAX_S * 1000, "900 s asked, the cap given");
  assert.ok(waitBudgetMs(short, t0) <= 20_000 && waitBudgetMs(short, t0) > 19_000);
  assert.ok(waitBudgetMs(none, t0) > (WAIT_MAX_S - 1) * 1000, "no timeout: the longest");
});

test("the budget counts from arrival: what the start took comes out of the wait", () => {
  const req = at("?wait=true&timeout=900");
  markArrival(req);
  const t0 = Date.now();
  assert.ok(waitBudgetMs(req, t0 + 30_000) <= (WAIT_MAX_S - 29) * 1000, "30 s spent before the wait");
  assert.equal(waitBudgetMs(req, t0 + (WAIT_MAX_S + 5) * 1000), 0, "never below zero");
  markArrival(req);
  assert.ok(waitBudgetMs(req, t0 + 30_000) <= (WAIT_MAX_S - 29) * 1000, "the first arrival counts");
});

test("a run still going past the budget is answered 202 with its id and a Location in its workspace", async () => {
  const run = createFlowRun("acme", "desk", [{ agent: "coder", instruction: "x", group: 1, optional: false }], "adhoc:coder", "running");
  const req = at("?wait=true&timeout=900");
  markArrival(req);
  // As if the start had taken the whole budget.
  const was = Date.now;
  Date.now = () => was() + (WAIT_MAX_S + 1) * 1000;
  let res: Response;
  try {
    res = await waitAndRespond(req, "acme", "desk", run, { role: "admin" });
  } finally {
    Date.now = was;
  }
  assert.equal(res.status, 202);
  const body = (await res.json()) as { timedOut?: boolean; runId?: string };
  assert.equal(body.timedOut, true);
  assert.equal(body.runId, run.id);
  assert.equal(res.headers.get("location"), `/v1/workspaces/desk/runs/${run.id}`);
});

test("with no time left the answer is the record in hand — no further read", async () => {
  // A record that is not on disk: a read would find nothing and answer "run vanished".
  const ghost = { id: "run-ghost", status: "running", steps: [], flow: "adhoc:coder", startedAt: new Date().toISOString() } as never;
  const req = at("?wait=true&timeout=5");
  markArrival(req);
  const was = Date.now;
  Date.now = () => was() + 10_000;
  let res: Response;
  try {
    res = await waitAndRespond(req, "acme", "desk", ghost, { role: "admin" });
  } finally {
    Date.now = was;
  }
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("location"), "/v1/workspaces/desk/runs/run-ghost");
});
