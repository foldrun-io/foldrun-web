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
const { CURRENT_API_VERSION: NOW, CREDIT_ERROR_VERSION, RESOLVED_VERSION_HEADER } = await import("../server/api-version.ts");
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

// ---- Codex r3 ---------------------------------------------------------------

test("a keyed approve refused for naming none of two is replayed as refused, even after one was decided", async () => {
  resetIdempotencyMemory();
  parkTwo("run-amb");
  const key = { "idempotency-key": "k-amb" };
  const first = await decide("run-amb", { decision: "approve" }, { ...key, [RESOLVED_VERSION_HEADER]: NOW });
  assert.equal(first.status, 400);
  // Someone else decides the first one; the transport retries the same request.
  assert.equal((await decide("run-amb", { decision: "approve", at: 0 })).status, 200);
  const retry = await decide("run-amb", { decision: "approve" }, { ...key, [RESOLVED_VERSION_HEADER]: NOW });
  assert.equal(retry.status, 400, "the refusal, not a decision");
  assert.equal(retry.headers.get("idempotent-replayed"), "true");
  assert.equal(statuses("run-amb")[1], "awaiting-approval", "the second still waits");
  // The same refusal for an older pin, its list in that pin's names.
  const old = await decide("run-amb", { decision: "approve" }, { ...key, [RESOLVED_VERSION_HEADER]: OLD });
  assert.equal(old.status, 400);
  assert.match(await old.text(), /"waiting":\[\{"step":0,"agent":"writer"\},\{"step":1,"agent":"checker"\}\]/);
});

test("all: false asks for one at any pin: an older pin naming none of two is refused, as the MCP tool promises", async () => {
  resetIdempotencyMemory();
  parkTwo("run-allfalse");
  const res = await decide("run-allfalse", { decision: "approve", all: false }, { [RESOLVED_VERSION_HEADER]: OLD });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /"waiting":\[\{"step":0/);
  assert.deepEqual(statuses("run-allfalse"), ["awaiting-approval", "awaiting-approval"]);
  const { MCP_TOOLS } = await import("../server/mcp.ts");
  const tool = MCP_TOOLS.find((t) => t.name === "decide_approval")!;
  assert.equal((tool.call({ workspace: WS, run_id: "r", decision: "approve" })!.body as { all: boolean }).all, false, "the tool always says all");
  assert.equal((tool.call({ workspace: WS, run_id: "r", decision: "approve", all: true })!.body as { all: boolean }).all, true);
  assert.match(String(tool.description), /refused with the list unless `all` is true/);
});

test("MCP message_run and decide_approval: a target given as null or empty is refused, never dropped", async () => {
  const { MCP_TOOLS, ToolInputError } = await import("../server/mcp.ts");
  const msg = MCP_TOOLS.find((t) => t.name === "message_run")!;
  const dec = MCP_TOOLS.find((t) => t.name === "decide_approval")!;
  for (const bad of [{ at: null }, { agent: "" }, { agent: "  " }, { agent: null }]) {
    assert.throws(() => msg.call({ workspace: WS, run_id: "r", text: "x", ...bad }), ToolInputError, JSON.stringify(bad));
  }
  assert.throws(() => dec.call({ workspace: WS, run_id: "r", decision: "approve", at: null }), ToolInputError);
  // FOL-793: a gate named empty or null is refused too; a real one is sent, and fingerprinted.
  for (const bad of [{ gate: "" }, { gate: "  " }, { gate: null }]) {
    assert.throws(() => dec.call({ workspace: WS, run_id: "r", decision: "approve", ...bad }), ToolInputError, JSON.stringify(bad));
  }
  const named = dec.call({ workspace: WS, run_id: "r", decision: "approve", gate: "sg-0000000000000001" })!;
  assert.equal((named.body as { gate?: string }).gate, "sg-0000000000000001");
  assert.equal((named.fingerprint as { gate?: string }).gate, "sg-0000000000000001");
  assert.deepEqual(msg.call({ workspace: WS, run_id: "r", text: "x", at: -1 })!.body, { text: "x", at: -1 }, "a value the route refuses goes to the route as sent");
  assert.deepEqual(msg.call({ workspace: WS, run_id: "r", text: "x" })!.body, { text: "x" });
});

test("rerun: a number that was sent is used or refused before the agent fallback", async () => {
  resetIdempotencyMemory();
  writeRun(TENANT, WS, { id: "run-twice", flow: "publish", status: "completed", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [{ ...gate("writer", 1), status: "completed" }, { ...gate("writer", 2), status: "completed" }] } as never);
  const send = (body: unknown) => rerun.POST(req("POST", `/v1/workspaces/${WS}/runs/run-twice/rerun`, body), ctx({ workspace: WS, runId: "run-twice" }));
  const before = listRuns(TENANT, WS).length;
  for (const body of [{ agent: "writer", at: "2" }, { agent: "writer", at: 0 }, { agent: "writer", at: null }, { agent: "writer", step: 1.5 }]) {
    const res = await send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(await res.text(), /whole number from 1/);
  }
  assert.equal(listRuns(TENANT, WS).length, before, "nothing started");
});

test("a kept answer is readable by a pod from before the 2026-12-14 rename: body in that version's names, today's beside it", async () => {
  resetIdempotencyMemory();
  const { keptAnswersForTest } = await import("../server/idempotency.ts");
  parkTwo("run-keep");
  const ok = await decide("run-keep", { decision: "approve", at: 1 }, { "idempotency-key": "k-keep", [RESOLVED_VERSION_HEADER]: NOW });
  assert.deepEqual(await ok.json(), { ok: true, decision: "approve", at: [1] });
  const [kept] = keptAnswersForTest();
  assert.deepEqual(JSON.parse(kept.body!), { ok: true, decision: "approve", steps: [1] });
  for (const pin of [OLD, CREDIT_ERROR_VERSION, NOW]) {
    const replay = await decide("run-keep", { decision: "approve", at: 1 }, { "idempotency-key": "k-keep", [RESOLVED_VERSION_HEADER]: pin });
    assert.equal(replay.headers.get("idempotent-replayed"), "true");
    assert.deepEqual(await replay.json(), { ok: true, decision: "approve", [pin === OLD ? "steps" : "at"]: [1] });
  }
  assert.deepEqual(JSON.parse(kept.canonical!), { ok: true, decision: "approve", at: [1] });
});

test("a refusal kept by the release before, in Anthropic's error body, replays its list in today's names", async () => {
  resetIdempotencyMemory();
  const { idempotent } = await import("../server/idempotency.ts");
  const { NextResponse } = await import("next/server");
  const url = `/v1/workspaces/${WS}/runs/run-x/message`;
  const old = { type: "error", error: { type: "invalid_request_error", message: "2 steps are running — say which with { step }", running: [{ step: 0, agent: "a" }, { step: 1, agent: "b" }] } };
  await idempotent(req("POST", url, { text: "hi" }, { "idempotency-key": "k-env" }), async () => NextResponse.json(old, { status: 400 }));
  // As a pod of the release before kept it: its own bytes, no today's form beside them.
  const { keptAnswersForTest } = await import("../server/idempotency.ts");
  const [kept] = keptAnswersForTest() as { body?: string; canonical?: string }[];
  kept.body = JSON.stringify(old);
  delete kept.canonical;
  const again = await idempotent(req("POST", url, { text: "hi" }, { "idempotency-key": "k-env", [RESOLVED_VERSION_HEADER]: NOW }), async () => NextResponse.json({ ran: true }));
  assert.equal(again.status, 400);
  // Replayed in this request's error shape (outside a request: the older, flat one); the list in today's names either way.
  const body = (await again.json()) as { error: { running?: unknown } | string; running?: unknown };
  const running = typeof body.error === "object" ? body.error.running : body.running;
  assert.deepEqual(running, [{ at: 0, agent: "a" }, { at: 1, agent: "b" }]);
});

test("a signed-in page that said no version gets the old names beside today's; a key, or a page that says its version, does not", async () => {
  const { BOTH_NAMES_HEADER } = await import("../server/api-version.ts");
  resetIdempotencyMemory();
  parkTwo("run-both");
  const page = await decide("run-both", { decision: "approve", at: 0 }, { [BOTH_NAMES_HEADER]: "1" });
  assert.deepEqual(await page.json(), { ok: true, decision: "approve", at: [0], steps: [0] });
  parkTwo("run-one-name");
  const key = await decide("run-one-name", { decision: "approve", at: 0 });
  assert.deepEqual(await key.json(), { ok: true, decision: "approve", at: [0] });

  // The proxy decides it: a session without Foldrun-Version only.
  const { apiGate } = await import("../server/api-limits.ts");
  const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
  const person = await createUser("page@both.test", "a long enough password 1", "both-co", { request: "free" });
  const cookie = `${SESSION_COOKIE}=${(await mintSession(person)).value}`;
  const gate = (headers: Record<string, string>) => apiGate(new NextRequest("http://localhost/v1/approvals", { headers }));
  assert.equal((await gate({ cookie })).requestHeaders[BOTH_NAMES_HEADER], "1", "a page that said no version");
  assert.equal((await gate({ cookie, "foldrun-version": NOW })).requestHeaders[BOTH_NAMES_HEADER], undefined, "a page that says its version");
  assert.equal((await gate({ authorization: `Bearer ${admin}` })).requestHeaders[BOTH_NAMES_HEADER], undefined, "a key never gets both");
});

test("a large kept answer keeps its claim whether both forms fit separately or only the legacy form fits", async () => {
  const { idempotent, keptAnswersForTest } = await import("../server/idempotency.ts");
  const { versionedJson } = await import("../server/api-version.ts");
  const url = `/v1/workspaces/${WS}/runs/run-big/rerun`;
  for (const size of [600_000, 1_000_001]) {
    resetIdempotencyMemory();
    // "steps" takes one character less than "agents". At the boundary,
    // only the legacy form fits and the replay has to read it back.
    const big = { ok: true, runId: "run-new", agents: Array.from({ length: 6000 }, (_, i) => ({ agent: "writer", result: "", i })) };
    big.agents[0].result = "x".repeat(size - JSON.stringify(big).length);
    let ran = 0;
    const send = () =>
      idempotent(req("POST", url, { at: 1 }, { "idempotency-key": "k-big" }), async () => {
        ran++;
        return versionedJson(req("POST", url, { at: 1 }), big);
      });
    assert.equal((await send()).status, 200);
    const [kept] = keptAnswersForTest();
    assert.ok(kept, "the claim is kept");
    assert.deepEqual(JSON.parse(kept.body!).steps, big.agents);
    assert.equal(kept.canonical?.length, size === 600_000 ? size : undefined);
    const again = await send();
    assert.equal(again.headers.get("idempotent-replayed"), "true");
    assert.equal(ran, 1, "the run is not started again");
    assert.deepEqual(await again.json(), big);
  }
});

// ---------------------------------------------------------------- Codex r5

test("an MCP tool call retried across the deploy replays: it is fingerprinted on the body the release before sent", async () => {
  const { MCP_TOOLS } = await import("../server/mcp.ts");
  const { MCP_INNER_HEADER, mcpInnerSecret, fingerprintAs } = await import("../server/mcp-inner.ts");
  const dec = MCP_TOOLS.find((t) => t.name === "decide_approval")!;
  const msg = MCP_TOOLS.find((t) => t.name === "message_run")!;
  // What the release before sent for the same arguments (origin/main server/mcp.ts).
  assert.deepEqual(dec.call({ workspace: WS, run_id: "r", decision: "approve", at: 0 })!.fingerprint, { decision: "approve", step: 0 });
  assert.deepEqual(dec.call({ workspace: WS, run_id: "r", decision: "reject", note: "no" })!.fingerprint, { decision: "reject", note: "no" });
  assert.deepEqual(msg.call({ workspace: WS, run_id: "r", text: "x", at: 1 })!.fingerprint, { text: "x", step: 1 });

  resetIdempotencyMemory();
  parkTwo("run-mcp");
  const key = { "idempotency-key": "k-mcp" };
  // The release before: the MCP adapter's inner request was { decision, step }.
  const before = await decide("run-mcp", { decision: "approve", step: 0 }, key);
  assert.equal(before.status, 200, await before.clone().text());
  // This release: the same tool call, the inner body now { decision, at, all }.
  const c = dec.call({ workspace: WS, run_id: "run-mcp", decision: "approve", at: 0 })!;
  const inner = req("POST", `/v1/workspaces/${WS}/runs/run-mcp/approve`, c.body, { ...key, [MCP_INNER_HEADER]: mcpInnerSecret() });
  fingerprintAs(inner, c.fingerprint);
  const again = await approve.POST(inner, ctx({ workspace: WS, runId: "run-mcp" }));
  assert.equal(again.status, 200, await again.clone().text());
  assert.equal(again.headers.get("idempotent-replayed"), "true", "replayed, not a 422");
  assert.equal(statuses("run-mcp")[1], "awaiting-approval", "nothing decided twice");

  // A request from outside cannot choose what it is fingerprinted on.
  const outside = req("POST", `/v1/workspaces/${WS}/runs/run-mcp/approve`, { decision: "approve", at: 1 }, key);
  fingerprintAs(outside, { decision: "approve", step: 0 });
  assert.equal((await approve.POST(outside, ctx({ workspace: WS, runId: "run-mcp" }))).status, 422);
});

test("a null at beside a step that names one is refused at every pin, never the run-wide inbox or every gate", async () => {
  resetIdempotencyMemory();
  const message = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/message/route.ts")) as unknown as { POST: Handler };
  writeRun(TENANT, WS, {
    id: "run-null-at", flow: "publish", status: "running", startedAt: new Date().toISOString(), finishedAt: null,
    steps: [{ ...gate("writer", 1), status: "running" }, { ...gate("checker", 1), status: "completed" }],
  } as never);
  const send = (body: unknown, v: string) =>
    message.POST(req("POST", `/v1/workspaces/${WS}/runs/run-null-at/message`, body, { [RESOLVED_VERSION_HEADER]: v }), ctx({ workspace: WS, runId: "run-null-at" }));
  for (const v of [OLD, NOW]) {
    const res = await send({ text: "hello", at: null, step: 1 }, v);
    assert.equal(res.status, 400, v);
    assert.match(await res.text(), /at is null but the older step names 1/);
  }
  // An older pin's null step alone is still read as left out.
  assert.equal((await send({ text: "hello", step: null }, OLD)).status, 200);

  parkTwo("run-null-gate");
  const d = await decide("run-null-gate", { decision: "approve", at: null, step: 1 }, { [RESOLVED_VERSION_HEADER]: OLD });
  assert.equal(d.status, 400);
  assert.deepEqual(statuses("run-null-gate"), ["awaiting-approval", "awaiting-approval"]);
});

test("flow edits: every op that names a line takes at (optional and instruction too), and a clash is refused single or batched", async () => {
  resetIdempotencyMemory();
  fs.writeFileSync(FLOW_FILE, FLOW);
  const patch = (body: unknown) => flowRoute.PATCH(req("PATCH", `/v1/workspaces/${WS}/flows/publish`, body), ctx({ workspace: WS, flow: "publish" }));
  for (const e of [{ op: "optional", on: true }, { op: "instruction", text: "changed" }]) {
    for (const body of [{ edit: { ...e, at: 0, step: 1 } }, { edits: [{ ...e, at: 0, step: 1 }] }, { edit: { ...e, at: null, step: 1 } }]) {
      const res = await patch(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(await res.text(), /at and the older step disagree|at is null but the older step/);
      assert.equal(fs.readFileSync(FLOW_FILE, "utf8"), FLOW, "nothing changed");
    }
  }
  // `at` alone reaches the rewrite as the line's index. The ops are core's
  // newer flow-builder edits: where the core this runs against has them, the
  // line `at` names changes; where it has not, core refuses the op by name —
  // never an edit of an undefined line.
  for (const body of [{ edit: { op: "instruction", at: 1, text: "changed" } }, { edits: [{ op: "instruction", at: 1, text: "changed" }] }]) {
    const res = await patch(body);
    const text = await res.text();
    if (res.status === 200) {
      assert.match(fs.readFileSync(FLOW_FILE, "utf8"), /1\. \[\[writer\]\] — one\n2\. \[\[writer\]\] — changed/, JSON.stringify(body));
      fs.writeFileSync(FLOW_FILE, FLOW);
    } else {
      assert.match(text, /unknown pattern edit instruction/, text);
    }
  }
  // insert and paste keep `at` as a place for new lines.
  const ins = await patch({ edit: { op: "insert", target: "writer", instruction: "three", at: { rail: 2 } } });
  assert.equal(ins.status, 200, await ins.clone().text());
  fs.writeFileSync(FLOW_FILE, FLOW);
});

test("a browser's keyed refusal is kept in today's names: a retry that says its version gets that version's names only", async () => {
  const { BOTH_NAMES_HEADER } = await import("../server/api-version.ts");
  resetIdempotencyMemory();
  parkTwo("run-browser-first");
  const key = { "idempotency-key": "k-browser-first" };
  const page = await decide("run-browser-first", { decision: "approve" }, { ...key, [BOTH_NAMES_HEADER]: "1" });
  assert.equal(page.status, 400);
  const shown = (await page.json()) as { waiting?: Record<string, unknown>[]; error?: { waiting?: Record<string, unknown>[] } };
  assert.deepEqual(shown.error?.waiting?.[0] ?? shown.waiting?.[0], { at: 0, step: 0, agent: "writer" }, "the page gets both");
  const now = await decide("run-browser-first", { decision: "approve" }, { ...key, [RESOLVED_VERSION_HEADER]: NOW });
  assert.equal(now.status, 400);
  assert.equal(now.headers.get("idempotent-replayed"), "true");
  assert.match(await now.text(), /"waiting":\[\{"at":0,"agent":"writer"\},\{"at":1,"agent":"checker"\}\]/);
  const old = await decide("run-browser-first", { decision: "approve" }, { ...key, [RESOLVED_VERSION_HEADER]: OLD });
  assert.match(await old.text(), /"waiting":\[\{"step":0,"agent":"writer"\},\{"step":1,"agent":"checker"\}\]/);
});

// ---------------------------------------------------------------- Codex r6

test("at and step are compared as the indexes the route reads: digits agree where the route takes digits, a non-index is a 400", async () => {
  const { atConflict, indexOrDigits } = await import("../server/public-names.ts");
  assert.equal(atConflict({ at: 1, step: "01" }, indexOrDigits), null);
  assert.equal(atConflict({ at: "1", step: 1 }, indexOrDigits), null);
  assert.match(String(atConflict({ at: 1, step: [1] }, indexOrDigits)), /step .* is an agent's index in the run — not \[1\]/);
  assert.match(String(atConflict({ at: 1, step: "01" })), /not "01"/, "where the route takes numbers only, digits are not an index");
  assert.match(String(atConflict({ at: [1], step: 1 })), /at is an agent's index in the run — not \[1\]/);
  assert.match(String(atConflict({ at: 0, step: 1 })), /disagree/);

  resetIdempotencyMemory();
  const message = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/message/route.ts")) as unknown as { POST: Handler };
  writeRun(TENANT, WS, {
    id: "run-digits", flow: "publish", status: "running", startedAt: new Date().toISOString(), finishedAt: null,
    steps: [{ ...gate("writer", 1), status: "running" }, { ...gate("checker", 1), status: "running" }],
  } as never);
  const send = (body: unknown) => message.POST(req("POST", `/v1/workspaces/${WS}/runs/run-digits/message`, body, { [RESOLVED_VERSION_HEADER]: NOW }), ctx({ workspace: WS, runId: "run-digits" }));
  const ok = await send({ text: "hi", at: 1, step: "01" });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(((await ok.json()) as { at: number }).at, 1);
  const bad = await send({ text: "hi", at: 1, step: [1] });
  assert.equal(bad.status, 400);
  parkTwo("run-array-step");
  assert.equal((await decide("run-array-step", { decision: "approve", at: 0, step: [0] })).status, 400);
  assert.deepEqual(statuses("run-array-step"), ["awaiting-approval", "awaiting-approval"]);
});

test("a browser's old names beside today's leave every other value as it is (a YAML date stays a date)", async () => {
  const { withOldNamesBeside } = await import("../server/public-names.ts");
  const day = new Date("2026-12-14T00:00:00Z");
  const body = { flows: [{ name: "f", filter: { day }, agents: [{ agent: "writer" }] }] };
  const both = withOldNamesBeside("GET", `/v1/workspaces/${WS}/flows`, body) as { flows: { filter: { day: unknown }; steps?: unknown }[] };
  assert.equal(both.flows[0].filter.day, day, "the same Date, not a spread {}");
  assert.equal(JSON.parse(JSON.stringify(both)).flows[0].filter.day, "2026-12-14T00:00:00.000Z");
  assert.ok(both.flows[0].steps, "the old name is beside");
});
