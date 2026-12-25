// A flow's `ask:` step is answered by its gate's id through …/answer, which the
// question_answer tool calls (Claude Desktop, 25 Dec 2026: 404, answer lost).
// A step that waits for a yes or no is never approved by typed text.
//
//   node --import ./tests/register.mjs --test tests/answer-ask-step.test.ts

import test from "node:test";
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

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const answer = (await import("../app/v1/projects/[workspace]/runs/[runId]/answer/route.ts")) as unknown as {
  POST: (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
};
const { writeRun, readRun } = await import("@/lib/store");

const TENANT = "acme";
const WS = "desk";
const dir = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
const { key } = await createApiKey(TENANT, "admin", "owner@acme.test", undefined, "admin");


const step = (id: string, over: Record<string, unknown>) => ({ agent: "writer", instruction: "do it", group: 1, optional: false, status: "awaiting-approval", events: [], result: null, costUsd: 0, gate: { id }, ...over });
const park = (id: string, s: unknown) =>
  writeRun(TENANT, WS, { id, flow: "f", status: "awaiting-approval", startedAt: new Date().toISOString(), finishedAt: null, steps: [s] } as never);
const say = (id: string, question: string, text = "blue") =>
  answer.POST(
    new NextRequest(`http://localhost/v1/projects/${WS}/runs/${id}/answer`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": `k-${id}-${question}` }, body: JSON.stringify({ question, answer: text }),
    }),
    { params: Promise.resolve({ workspace: WS, runId: id }) },
  );

test("an ask: step takes its answer by the gate's id", async () => {
  park("run-ask", step("sg-00000000000000a1", { ask: "Which colour?" }));
  const res = await say("run-ask", "sg-00000000000000a1");
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(((await res.json()) as { answer: string }).answer, "blue");
  const s = readRun(TENANT, WS, "run-ask")!.steps[0]! as { status: string; approvalNote?: string };
  assert.equal(s.approvalNote, "blue");
  assert.notEqual(s.status, "awaiting-approval");
});

test("a step waiting for approval is not approved by an answer", async () => {
  for (const [id, over] of [["run-yes", { approve: true }], ["run-both", { approve: true, ask: "Publish it?" }]] as const) {
    park(id, step("sg-00000000000000b2", over));
    assert.equal((await say(id, "sg-00000000000000b2", "no, stop")).status, 409);
    assert.equal(readRun(TENANT, WS, id)!.steps[0]!.status, "awaiting-approval");
  }
});

test("an id that is no gate of this run is a 404", async () => {
  park("run-other", step("sg-00000000000000c3", { ask: "Which?" }));
  assert.equal((await say("run-other", "sg-00000000000000ff")).status, 404);
});
