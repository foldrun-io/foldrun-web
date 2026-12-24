// FOL-167: a tool.before hook asked a person to approve one call. It is decided
// only on POST …/approve with `gate: <id>`, by a person (a signed-in member
// or their own `foldrun login`), under the flow's approvers: and the rule
// that nobody approves a run they started; /answer refuses it.
//
//   node --import ./tests/register.mjs --test tests/hook-approval-route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-hook-approval-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_IN_PROCESS_ACK = "1";
const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const approveRoute = await import("../app/v1/projects/[workspace]/runs/[runId]/approve/route.ts");
const answerRoute = await import("../app/v1/projects/[workspace]/runs/[runId]/answer/route.ts");
const approvalsRoute = await import("../app/v1/approvals/route.ts");
const { writeRun } = await import("../../foldrun-core/src/store.ts");
const { closeAttempt, getQuestion, postQuestion, resetOperatorMemory } = await import("../../foldrun-platform/src/operator-store.ts");

await (await import("./people-fixture.ts")).ensurePeople("acme", [
  { email: "owner@acme.test" },
  { email: "ed@acme.test", role: "editor" },
  { email: "starter@acme.test", role: "editor" },
]);

const ws = path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/desk");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "flows", "daily.md"), "---\ntrigger: manual\n---\n\n1. [[writer]] — draft\n");
fs.writeFileSync(path.join(ws, "flows", "guarded.md"), "---\ntrigger: manual\napprovers: [owner@acme.test]\n---\n\n1. [[writer]] — draft\n");

const run = (id: string, flow = "daily", status: "running" | "completed" = "running") =>
  writeRun("acme", "desk", {
    id,
    flow,
    status,
    startedBy: "starter@acme.test",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    steps: [{ agent: "writer", instruction: "draft", group: 1, optional: false, status: status === "running" ? "running" : "completed", events: [], result: null, costUsd: 0, attemptId: "go-1" }],
  } as never);

const login = async (email: string) => (await createApiKey("acme", `cli · ${email}`, email, undefined, "editor", null, { origin: "cli-login" })).key;
const ed = await login("ed@acme.test");
const owner = await login("owner@acme.test");
const starter = await login("starter@acme.test");
const { key: handKey } = await createApiKey("acme", "ci", "ed@acme.test", undefined, "editor");
const ctx = (runId: string) => ({ params: Promise.resolve({ workspace: "desk", runId }) });
const post = (url: string, key: string, body: unknown) =>
  new NextRequest(`http://x${url}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const approve = (runId: string, key: string, body: unknown) => approveRoute.POST(post(`/v1/projects/desk/runs/${runId}/approve`, key, body), ctx(runId));
const ask = (runId: string, attempt = "go-1") => postQuestion("acme", runId, { question: "Approve this Bash call?\nrun: deploy", step: 0, attempt, approval: { tool: "Bash", hooks: ["gate"] } });

test("a person approves by naming the gate; the call's question carries the decision; a second decision is 409", async () => {
  resetOperatorMemory();
  run("run-1");
  const q = await ask("run-1");
  const res = await approve("run-1", ed, { decision: "approve", gate: q.id });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.deepEqual(await res.json(), { ok: true, decision: "approve", gate: q.id, at: [0] });
  const stored = await getQuestion("acme", "run-1", q.id);
  assert.equal(stored?.decision, "approve");
  assert.equal(stored?.by, "ed@acme.test");
  const again = await approve("run-1", owner, { decision: "reject", gate: q.id });
  assert.equal(again.status, 409);
  assert.equal((await getQuestion("acme", "run-1", q.id))?.decision, "approve");
});

test("a reject carries its reason to the call", async () => {
  resetOperatorMemory();
  run("run-2");
  const q = await ask("run-2");
  const res = await approve("run-2", ed, { decision: "reject", gate: q.id, reason: "not on a Friday" });
  assert.equal(res.status, 200);
  assert.equal((await getQuestion("acme", "run-2", q.id))?.reason, "not on a Friday");
});

test("an API key made by hand, the run's starter, and someone off the approvers: list are refused", async () => {
  resetOperatorMemory();
  run("run-3");
  const q = await ask("run-3");
  assert.equal((await approve("run-3", handKey, { decision: "approve", gate: q.id })).status, 401);
  const self = await approve("run-3", starter, { decision: "approve", gate: q.id });
  assert.equal(self.status, 403);
  assert.match(JSON.stringify(await self.json()), /you started this run/);
  // The starter may still say no to their own run.
  run("run-3b");
  const q2 = await ask("run-3b");
  assert.equal((await approve("run-3b", starter, { decision: "reject", gate: q2.id })).status, 200);

  run("run-4", "guarded");
  const g = await ask("run-4");
  const off = await approve("run-4", ed, { decision: "approve", gate: g.id });
  assert.equal(off.status, 403);
  assert.match(JSON.stringify(await off.json()), /approvers: list does not include you/);
  assert.equal((await approve("run-4", owner, { decision: "approve", gate: g.id })).status, 200);
});

test("no unnamed decision, step index or raise reaches it; a finished run or an ended try cannot be approved", async () => {
  resetOperatorMemory();
  run("run-5");
  const q = await ask("run-5");
  // An unnamed approve goes to the parked gates, of which there are none.
  assert.equal((await approve("run-5", ed, { decision: "approve" })).status, 409);
  assert.equal((await approve("run-5", ed, { decision: "approve", step: 0 })).status, 409);
  assert.equal((await approve("run-5", ed, { decision: "approve", gate: q.id, raise: 5 })).status, 400);
  assert.equal((await getQuestion("acme", "run-5", q.id))?.decision, undefined, "none of them decided it");

  run("run-6", "daily", "completed");
  const done = await ask("run-6");
  assert.equal((await approve("run-6", ed, { decision: "approve", gate: done.id })).status, 409);

  run("run-7");
  const ended = await ask("run-7", "go-1");
  await closeAttempt("acme", "run-7", "go-1");
  const late = await approve("run-7", ed, { decision: "approve", gate: ended.id });
  assert.equal(late.status, 409);
  assert.equal((await getQuestion("acme", "run-7", ended.id))?.decision, undefined);
});

test("/answer refuses an approval, whatever text is typed", async () => {
  resetOperatorMemory();
  run("run-8");
  const q = await ask("run-8");
  const res = await answerRoute.POST(post("/v1/projects/desk/runs/run-8/answer", ed, { question: q.id, answer: "approve" }), ctx("run-8"));
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /decide it with POST …\/approve/);
  assert.equal((await getQuestion("acme", "run-8", q.id))?.decision, undefined);
});

test("approvals lists a waiting call as an approval, with the tool and the hooks", async () => {
  resetOperatorMemory();
  run("run-9");
  const q = await ask("run-9");
  const res = await approvalsRoute.GET(new NextRequest("http://x/v1/approvals", { headers: { authorization: `Bearer ${ed}` } }));
  const body = await res.json();
  const listed = (body.questions ?? []).find((x: { id: string }) => x.id === q.id);
  assert.ok(listed, JSON.stringify(body));
  assert.deepEqual(listed.approval, { tool: "Bash", hooks: ["gate"] });
});

test("a call whose trace already says it stopped waiting cannot be approved, even before the close reaches the store", async () => {
  resetOperatorMemory();
  const q = await postQuestion("acme", "run-10", { question: "Approve?", step: 0, attempt: "go-1", approval: { tool: "Bash", hooks: ["gate"] } });
  writeRun("acme", "desk", {
    id: "run-10", flow: "daily", status: "running", startedBy: "starter@acme.test", startedAt: new Date().toISOString(), finishedAt: null,
    steps: [{ agent: "writer", instruction: "draft", group: 1, optional: false, status: "running", events: [], result: null, costUsd: 0, attemptId: "go-1",
      questions: [{ id: q.id, question: "Approve?", askedAt: new Date().toISOString(), unanswered: true, approval: { tool: "Bash", hooks: ["gate"] } }] }],
  } as never);
  const res = await approve("run-10", ed, { decision: "approve", gate: q.id });
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /stopped waiting/);
  assert.equal((await getQuestion("acme", "run-10", q.id))?.decision, undefined);
});

test("an earlier try's call cannot be approved while a retry of the step runs", async () => {
  resetOperatorMemory();
  run("run-11"); // the step's current try is go-1
  const old = await ask("run-11", "go-0");
  const res = await approve("run-11", ed, { decision: "approve", gate: old.id });
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /the try that asked has ended/);
  assert.equal((await getQuestion("acme", "run-11", old.id))?.decision, undefined);
});

test("approvals does not list an earlier try's call while the step retries", async () => {
  resetOperatorMemory();
  run("run-12");
  const old = await ask("run-12", "go-0");
  const now = await ask("run-12", "go-1");
  const res = await approvalsRoute.GET(new NextRequest("http://x/v1/approvals", { headers: { authorization: `Bearer ${ed}` } }));
  const ids = ((await res.json()).questions ?? []).map((x: { id: string }) => x.id);
  assert.ok(ids.includes(now.id));
  assert.ok(!ids.includes(old.id));
});

test("FOL-796: a decision after the call's wait is refused 409 and the gate reads expired, never approved", async () => {
  resetOperatorMemory();
  run("run-late");
  const q = await postQuestion("acme", "run-late", { question: "Approve this Bash call?", step: 0, attempt: "go-1", approval: { tool: "Bash", hooks: ["gate"] }, deadlineAt: new Date(Date.now() - 1_000).toISOString() });
  const res = await approve("run-late", ed, { decision: "approve", gate: q.id });
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /expired/);
  const stored = await getQuestion("acme", "run-late", q.id);
  assert.equal(stored?.answer, "expired");
  assert.equal(stored?.decision, undefined);
});

test("approval.before refuses a held call's approval with its words; its note rides the decision; a rejection goes through a broken hook; answers are asked too", async () => {
  resetOperatorMemory();
  fs.mkdirSync(path.join(ws, "hooks/two-eyes"), { recursive: true });
  fs.writeFileSync(path.join(ws, "hooks/two-eyes/hook.md"), "---\non: approval.before\n---\n");
  fs.writeFileSync(path.join(ws, "hooks/two-eyes/run.mjs"), "export default (a) => a.by.email === 'ed@acme.test' && a.decision !== 'reject' ? { refuse: 'ed does not approve ' + a.gate.kind + ' ' + (a.gate.tool ?? a.gate.question) } : { note: 'seen by ' + a.by.email }");
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\nhooks: [two-eyes]\n---\n");
  try {
    run("run-h1");
    const q = await ask("run-h1");
    const no = await approve("run-h1", ed, { decision: "approve", gate: q.id });
    assert.equal(no.status, 403);
    const said = await no.json();
    assert.match(typeof said.error === "string" ? said.error : said.error.message, /hook two-eyes refused the approval: ed does not approve hook Bash/);
    assert.equal((await getQuestion("acme", "run-h1", q.id))?.decision, undefined, "nothing was decided");
    const yes = await approve("run-h1", owner, { decision: "approve", gate: q.id });
    assert.equal(yes.status, 200);
    const stored = await getQuestion("acme", "run-h1", q.id);
    assert.equal(stored?.decision, "approve");
    assert.deepEqual(stored?.hookLines?.map((l) => [l.hook.event, l.hook.did, l.text]), [["approval.before", "note", "hook two-eyes (approval.before): seen by owner@acme.test"]]);

    // A hook that fails holds an approval, never a rejection.
    fs.writeFileSync(path.join(ws, "hooks/two-eyes/run.mjs"), "export default () => { throw new Error('bug') }");
    const q2 = await ask("run-h1", "go-1");
    assert.equal((await approve("run-h1", owner, { decision: "approve", gate: q2.id })).status, 403);
    assert.equal((await approve("run-h1", owner, { decision: "reject", gate: q2.id })).status, 200);

    // An agent's question answered on /answer is a decision too.
    fs.writeFileSync(path.join(ws, "hooks/two-eyes/run.mjs"), "export default (a) => a.decision === 'answer' && /prod/.test(a.answer) ? { refuse: 'not prod' } : {}");
    const plain = await postQuestion("acme", "run-h1", { question: "Which database?", step: 0, attempt: "go-1" });
    const answer = (text: string) => answerRoute.POST(post(`/v1/projects/desk/runs/run-h1/answer`, ed, { question: plain.id, answer: text }), ctx("run-h1"));
    assert.equal((await answer("prod")).status, 403);
    assert.equal((await answer("staging")).status, 200);
    assert.equal((await getQuestion("acme", "run-h1", plain.id))?.answer, "staging");
    // Seed the memory fixture with a browser opening. Without the controller it
    // is unavailable, but the hook must still refuse before attempting release.
    const live = await postQuestion("acme", "run-h1", { question: "Help?", step: 0, attempt: "go-1" });
    Object.assign(live, { project: "desk", browser: { sessionId: "one", generation: 1, deadlineAt: new Date(Date.now() + 30000).toISOString() } });
    const send = (key: string) => answerRoute.POST(post("/v1/projects/desk/runs/run-h1/answer", key, { question: live.id, answer: "prod" }), ctx("run-h1"));
    assert.equal((await send(handKey)).status, 401);
    assert.match(JSON.stringify(await (await send(ed)).json()), /not prod/);
    assert.equal((await getQuestion("acme", "run-h1", live.id))?.answer, undefined);
    const { inboxFor } = await import("../server/inbox.ts");
    const item = async (role: string) => (await inboxFor("acme", "ed@acme.test", null, { role })).items.find(i => i.id === `ask:${live.id}`);
    assert.equal(await item("viewer"), undefined);
    assert.equal((await item("editor"))?.browser?.available, false);
    assert.match((await item("editor"))!.href, /#step-1$/);
  } finally {
    fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  }
});

// ---- FOL-794: agent.before hooks hold an agent's start; the run is parked.

const HG = "hg-00000000000000a1";
const held = (id: string, extra: object = {}, flow = "daily") =>
  writeRun("acme", "desk", {
    id, flow, status: "awaiting-approval", parkedAt: "2026-12-24T10:00:00.000Z", startedBy: "starter@acme.test", startedAt: "2026-12-24T09:59:00.000Z", finishedAt: null,
    steps: [
      { agent: "writer", instruction: "draft", group: 1, optional: false, status: "awaiting-approval", events: [], result: null, costUsd: 0, attempts: 1,
        gate: { id: HG, openedAt: "2026-12-24T10:00:00.000Z", kind: "hook", asks: [{ hook: "sends", reason: "a person approves each send", digest: "d1" }, { hook: "spend", reason: "over 100", digest: "d2" }] }, ...extra },
    ],
  } as never);
const { readRun } = await import("../../foldrun-core/src/store.ts");
const gateNow = (id: string) => readRun("acme", "desk", id)!.steps[0]!;

test("a held start is decided by naming it, by a person; the yes is theirs and the run goes on", async () => {
  held("run-s1");
  const listed = (await (await approvalsRoute.GET(new NextRequest("http://x/v1/approvals", { headers: { authorization: `Bearer ${ed}` } }))).json()).approvals.find((g: { runId: string }) => g.runId === "run-s1");
  assert.equal(listed.gate, HG);
  assert.equal(listed.at, 0);
  assert.equal(listed.asked, false);
  assert.equal(listed.waitingSince, "2026-12-24T10:00:00.000Z");
  assert.deepEqual(listed.hooks, [{ hook: "sends", reason: "a person approves each send" }, { hook: "spend", reason: "over 100" }], "no digest leaves the record");
  assert.match(listed.question, /sends: a person approves each send\nspend: over 100/);

  assert.equal((await approve("run-s1", handKey, { decision: "approve", gate: HG })).status, 401, "a key made by hand");
  assert.equal((await approve("run-s1", starter, { decision: "approve", gate: HG })).status, 403, "their own run");
  for (const body of [{ decision: "approve" }, { decision: "approve", at: 0 }, { decision: "approve", all: true }]) {
    const res = await approve("run-s1", ed, body);
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.match(JSON.stringify(await res.json()), new RegExp(HG), "it says which gate to name");
  }
  assert.equal(gateNow("run-s1").gate?.answer, undefined);

  const res = await approve("run-s1", ed, { decision: "approve", gate: HG, note: "test list only" });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(gateNow("run-s1").status, "pending");
  assert.equal(gateNow("run-s1").gate?.by, "by ed@acme.test");
  assert.equal(gateNow("run-s1").startApprovals?.[0]?.gate, HG);
  assert.equal((await approve("run-s1", owner, { decision: "reject", gate: HG })).status, 409, "one answer");
});

test("a held start keeps the flow's approvers:, takes no payload, and is an item of its own in the inbox", async () => {
  held("run-s2", { waitFor: "event", eventPayload: "{}" }, "guarded");
  assert.equal((await approve("run-s2", ed, { decision: "approve", gate: HG })).status, 403, "not on approvers:");
  assert.equal((await approve("run-s2", ed, { payload: "x" })).status, 400, "no event releases it");
  const { inboxFor } = await import("../server/inbox.ts");
  const item = (await inboxFor("acme", "owner@acme.test", null, { role: "owner" })).items.find((i) => i.id === `gate:desk/run-s2/0/${HG}`);
  assert.equal(item?.bucket, "mine");
  assert.match(item!.title, /writer waits for approval to start/);
  assert.match(item!.detail ?? "", /a person approves each send; spend: over 100/);
  assert.equal((await approve("run-s2", owner, { decision: "reject", gate: HG, reason: "no" })).status, 200);
  assert.equal(gateNow("run-s2").gate?.decision, "reject");
});

test("the run page: a hook's question is told from the step's own gate and from an event it waited on", async () => {
  const { heldByHooks } = await import("../components/live-run-model.ts");
  const gate = { id: HG, openedAt: "t", kind: "hook" as const, asks: [{ hook: "sends", reason: "r", digest: "d" }] };
  assert.equal(heldByHooks({ status: "awaiting-approval", gate })?.[0]?.hook, "sends");
  assert.equal(heldByHooks({ status: "awaiting-approval", gate: { ...gate, answer: "c" } }), null);
  assert.equal(heldByHooks({ status: "awaiting-approval", gate: { id: "sg-1", openedAt: "t", kind: "step" } }), null);
  assert.equal(heldByHooks({ status: "pending", gate }), null);
});
