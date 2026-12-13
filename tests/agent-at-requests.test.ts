// The request half of 2026-12-14 (no "step" in the API), after Codex's
// review of 13 Dec 2026:
//   · a decision that names no agent decides one only when one is waiting;
//     several are refused unless the caller says `all: true` — a page that
//     lost its selector must never decide every gate (older pins keep theirs);
//   · `at` and the older `step` that disagree are refused, never one silently
//     winning (approve, flow PATCH, rerun);
//   · an Idempotency-Key replay is rendered for the retry's own version, and
//     the work is not done twice.
//
//   node --import ./tests/register.mjs --test tests/agent-at-requests.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-agent-at-requests-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { resetIdempotencyMemory } = await import("../server/idempotency.ts");
const { RESOLVED_VERSION_HEADER } = await import("../server/api-version.ts");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const approve = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/approve/route.ts")) as unknown as { POST: Handler };
const rerun = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/rerun/route.ts")) as unknown as { POST: Handler };
const flowRoute = (await import("../app/v1/workspaces/[workspace]/flows/[flow]/route.ts")) as unknown as { PATCH: Handler };
const { writeRun, readRun, listRuns } = await import("@/lib/store");

const TENANT = "acme";
const WS = "desk";
const dir = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
fs.mkdirSync(path.join(dir, "agents/writer"), { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(dir, "agents/writer/agent.md"), "---\nname: writer\ndescription: Writes.\n---\n\nWrite.\n");
const FLOW = "---\nname: publish\n---\n\n1. [[writer]] — one\n2. [[writer]] — two\n";
const FLOW_FILE = path.join(dir, "flows/publish.md");
fs.writeFileSync(FLOW_FILE, FLOW);
const { key: admin } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");

const OLD = "2026-12-13";
const NOW = "2026-12-14";
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const req = (method: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const gate = (agent: string, group: number) => ({ agent, instruction: "do it", group, optional: false, approve: true, status: "awaiting-approval", events: [], result: null, costUsd: 0 });
/** A run with two agents waiting on a person at once (one parallel group). */
const parkTwo = (id: string) =>
  writeRun(TENANT, WS, { id, flow: "publish", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [gate("writer", 1), gate("checker", 1)] } as never);
const decide = (id: string, body: unknown, headers: Record<string, string> = {}) =>
  approve.POST(req("POST", `/v1/workspaces/${WS}/runs/${id}/approve`, body, headers), ctx({ workspace: WS, runId: id }));
const statuses = (id: string) => readRun(TENANT, WS, id)!.steps.map((s) => s.status);

test("approve with nothing named: several waiting is a 400 listing them, deciding none", async () => {
  resetIdempotencyMemory();
  parkTwo("run-two");
  const res = await decide("run-two", { decision: "approve" }, { [RESOLVED_VERSION_HEADER]: NOW });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: { message: string; waiting?: unknown } } & { waiting?: unknown };
  assert.match(JSON.stringify(body), /name one with \{ at \}, or decide every one with \{ all: true \}/);
  assert.match(JSON.stringify(body), /"waiting":\[\{"at":0,"agent":"writer"\},\{"at":1,"agent":"checker"\}\]/);
  assert.deepEqual(statuses("run-two"), ["awaiting-approval", "awaiting-approval"], "nothing was decided");

  // A page loaded before the deploy reads `step` where the list now says `at`,
  // and sends `{ decision }` alone: refused the same way, never every gate.
  const browser = await decide("run-two", { decision: "reject" });
  assert.equal(browser.status, 400);
  assert.deepEqual(statuses("run-two"), ["awaiting-approval", "awaiting-approval"]);
});

test("approve: at decides one; all: true decides every one; all does not go with at", async () => {
  resetIdempotencyMemory();
  parkTwo("run-at");
  const one = await decide("run-at", { decision: "approve", at: 1, step: 1 });
  assert.equal(one.status, 200, await one.clone().text());
  assert.deepEqual(((await one.json()) as { at: number[] }).at, [1]);
  assert.deepEqual(statuses("run-at"), ["awaiting-approval", "pending"]);

  parkTwo("run-all");
  assert.equal((await decide("run-all", { decision: "approve", all: true, at: 0 })).status, 400);
  assert.equal((await decide("run-all", { decision: "approve", all: "yes" })).status, 400);
  const every = await decide("run-all", { decision: "approve", all: true });
  assert.equal(every.status, 200, await every.clone().text());
  assert.deepEqual(((await every.json()) as { at: number[] }).at, [0, 1]);
  assert.deepEqual(statuses("run-all"), ["pending", "pending"]);
});

test("approve with nothing named and one waiting decides it; an older pin keeps deciding every one", async () => {
  resetIdempotencyMemory();
  writeRun(TENANT, WS, { id: "run-one", flow: "publish", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [gate("writer", 1)] } as never);
  const one = await decide("run-one", { decision: "approve" });
  assert.equal(one.status, 200, await one.clone().text());
  assert.deepEqual(statuses("run-one"), ["pending"]);

  parkTwo("run-old");
  const old = await decide("run-old", { decision: "approve" }, { [RESOLVED_VERSION_HEADER]: OLD });
  assert.equal(old.status, 200, await old.clone().text());
  assert.deepEqual(await old.json(), { ok: true, decision: "approve", steps: [0, 1] }, "what 2026-12-13 promised, in its names");
  assert.deepEqual(statuses("run-old"), ["pending", "pending"]);
});

test("at and the older step that disagree are refused: approve, flow edits, rerun", async () => {
  resetIdempotencyMemory();
  parkTwo("run-clash");
  const clash = await decide("run-clash", { decision: "approve", at: 0, step: 1 });
  assert.equal(clash.status, 400);
  assert.match(await clash.text(), /at and the older step disagree/);
  assert.deepEqual(statuses("run-clash"), ["awaiting-approval", "awaiting-approval"]);

  const patch = (body: unknown) => flowRoute.PATCH(req("PATCH", `/v1/workspaces/${WS}/flows/publish`, body), ctx({ workspace: WS, flow: "publish" }));
  const bad = await patch({ edit: { op: "remove", at: 0, step: 1 } });
  assert.equal(bad.status, 400);
  assert.equal(fs.readFileSync(FLOW_FILE, "utf8"), FLOW, "nothing removed");
  const top = await patch({ at: 0, step: 1, instruction: "changed" });
  assert.equal(top.status, 400);
  assert.equal(fs.readFileSync(FLOW_FILE, "utf8"), FLOW);
  // The same number under both names is one place: the dashboard sends both while a deploy rolls.
  const both = await patch({ edit: { op: "remove", at: 0, step: 0 } });
  assert.equal(both.status, 200, await both.clone().text());
  assert.deepEqual(((await both.json()) as { flow: { agents: { instruction: string }[] } }).flow.agents.map((a) => a.instruction), ["two"]);
  fs.writeFileSync(FLOW_FILE, FLOW);

  writeRun(TENANT, WS, { id: "run-done", flow: "publish", status: "completed", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [{ ...gate("writer", 1), status: "completed" }, { ...gate("writer", 2), status: "completed" }] } as never);
  const r = await rerun.POST(req("POST", `/v1/workspaces/${WS}/runs/run-done/rerun`, { at: 1, step: 2 }), ctx({ workspace: WS, runId: "run-done" }));
  assert.equal(r.status, 400);
});

test("an Idempotency-Key replay answers in the retry's own version, and the work is done once", async () => {
  resetIdempotencyMemory();
  parkTwo("run-replay");
  const first = await decide("run-replay", { decision: "approve", at: 0 }, { "idempotency-key": "k-replay", [RESOLVED_VERSION_HEADER]: NOW });
  assert.deepEqual(await first.json(), { ok: true, decision: "approve", at: [0] });
  const again = await decide("run-replay", { decision: "approve", at: 0 }, { "idempotency-key": "k-replay", [RESOLVED_VERSION_HEADER]: OLD });
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await again.json(), { ok: true, decision: "approve", steps: [0] }, "the old pin's names on the replay");

  // A rerun: started once, its answer replayed in either version.
  writeRun(TENANT, WS, { id: "run-src", flow: "publish", status: "completed", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [{ ...gate("writer", 1), status: "completed" }, { ...gate("writer", 2), status: "completed" }] } as never);
  const before = listRuns(TENANT, WS).length;
  const send = (version: string) =>
    rerun.POST(req("POST", `/v1/workspaces/${WS}/runs/run-src/rerun`, { at: 2 }, { "idempotency-key": "k-rerun", [RESOLVED_VERSION_HEADER]: version }), ctx({ workspace: WS, runId: "run-src" }));
  const old = await send(OLD);
  assert.equal(old.status, 200, await old.clone().text());
  const o = (await old.json()) as Record<string, unknown>;
  assert.equal(typeof o.steps, "number");
  assert.equal(o.agents, undefined);
  const now = await send(NOW);
  assert.equal(now.headers.get("idempotent-replayed"), "true");
  const n = (await now.json()) as Record<string, unknown>;
  assert.equal(n.runId, o.runId, "the same run");
  assert.equal(n.agents, o.steps);
  assert.equal(n.steps, undefined);
  assert.equal(listRuns(TENANT, WS).length, before + 1, "one run started, not two");
});

test("a kept answer from the release before (old names, unmarked) replays in the retry's version, and nothing runs again", async () => {
  resetIdempotencyMemory();
  const { idempotent } = await import("../server/idempotency.ts");
  const { NextResponse } = await import("next/server");
  const url = `/v1/workspaces/${WS}/runs/run-legacy/approve`;
  // What the release before 2026-12-14 kept: its own body, plain, in the old names.
  const first = await idempotent(req("POST", url, { decision: "approve", step: 0 }, { "idempotency-key": "k-legacy" }), async () => NextResponse.json({ ok: true, decision: "approve", steps: [0] }));
  assert.equal(first.status, 200);
  let ran = 0;
  const again = (version: string) =>
    idempotent(req("POST", url, { decision: "approve", step: 0 }, { "idempotency-key": "k-legacy", [RESOLVED_VERSION_HEADER]: version }), async () => {
      ran++;
      return NextResponse.json({ ran: true });
    });
  const now = await again(NOW);
  assert.equal(now.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await now.json(), { ok: true, decision: "approve", at: [0] }, "today's names for today's pin");
  const old = await again(OLD);
  assert.deepEqual(await old.json(), { ok: true, decision: "approve", steps: [0] }, "the old names for the old pin");
  assert.equal(ran, 0, "nothing ran again");

  // A route whose names did not change replays byte for byte.
  const other = `/v1/workspaces/${WS}/runs/run-legacy/stop`;
  await idempotent(req("POST", other, {}, { "idempotency-key": "k-other" }), async () => NextResponse.json({ ok: true, steps: 3 }));
  const replay = await idempotent(req("POST", other, {}, { "idempotency-key": "k-other" }), async () => NextResponse.json({ ran: true }));
  assert.deepEqual(await replay.json(), { ok: true, steps: 3 });
});
