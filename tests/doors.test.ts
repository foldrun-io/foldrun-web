// The in-doors that start a flow from outside without a key — a webhook and
// an email — held to what the conformance list (core door-capabilities.ts,
// FOL-684) says of them: each starts a run of its flow and answers its run
// id, and a delivery its sender sends twice starts one run.
//
//   node --import ./tests/register.mjs --test tests/doors.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-doors-"));
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_DATABASE_URL;
const { NextRequest } = await import("next/server");
// The platform's trigger gate (idempotency:, throttle:, …), as the server installs it.
await import("@/platform/index");
type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const hooks = (await import("../app/v1/inbound/[id]/route.ts")) as unknown as { POST: Handler };
const inbox = (await import("../app/v1/inbound/[id]/route.ts")) as unknown as { POST: Handler };
const { webhookToken, webhookHeaderPath } = await import("../../foldrun-core/src/webhook.ts");
const { readRun, listRunSummaries } = await import("@/lib/store");

const ws = path.join(process.env.FOLDRUN_DATA, "acme/workspaces/desk");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.mkdirSync(path.join(ws, "agents/intake"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents/intake/agent.md"), "---\nname: intake\n---\n\nRead it.\n");
fs.writeFileSync(path.join(ws, "flows/hooked.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\n---\n\n1. [[intake]] — Read the delivery.\n");
fs.writeFileSync(path.join(ws, "flows/mailed.md"), "---\ntrigger: email\nidempotency: body:message_id\n---\n\n1. [[intake]] — Read the mail.\n");

const post = (mod: { POST: Handler }, door: "hooks" | "inbox", flow: string, body: unknown, headers: Record<string, string> = {}) =>
  mod.POST(
    new NextRequest(`https://app.example.test${webhookHeaderPath("acme", "desk", flow, door === "hooks" ? "webhook" : "email")}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${webhookToken("acme", "desk", flow)}`, ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: webhookHeaderPath("acme", "desk", flow, door === "hooks" ? "webhook" : "email").split("/").pop()! }) },
  );
const runsOf = (flow: string) => listRunSummaries("acme", "desk").filter((r) => r.flow === flow).length;

test("a webhook starts its flow and answers the run's id; the same delivery id twice is one run", async () => {
  const first = await post(hooks, "hooks", "hooked", { event: "opened" }, { "x-delivery-id": "d-1" });
  assert.equal(first.status, 200);
  const body = (await first.json()) as { ok: boolean; runId: string };
  assert.equal(body.ok, true);
  assert.equal(readRun("acme", "desk", body.runId)!.flow, "hooked");
  const again = await post(hooks, "hooks", "hooked", { event: "opened" }, { "x-delivery-id": "d-1" });
  assert.ok(again.status < 300, String(again.status));
  assert.equal(runsOf("hooked"), 1, "a delivery sent twice starts one run");
  await post(hooks, "hooks", "hooked", { event: "opened" }, { "x-delivery-id": "d-2" });
  assert.equal(runsOf("hooked"), 2, "another delivery is another run");
});

test("an email starts its flow and answers the run's id; the same message id twice is one run", async () => {
  const mail = { from: "a@example.com", to: "desk@example.com", subject: "Hello", text: "Please call me.", message_id: "<m-1@example.com>" };
  const first = await post(inbox, "inbox", "mailed", mail);
  assert.equal(first.status, 200);
  const body = (await first.json()) as { ok: boolean; runId: string };
  assert.equal(body.ok, true);
  const run = readRun("acme", "desk", body.runId)!;
  assert.equal(run.flow, "mailed");
  assert.match(run.steps[0]!.instruction, /Please call me\./);
  const again = await post(inbox, "inbox", "mailed", mail);
  assert.ok(again.status < 300, String(again.status));
  assert.equal(runsOf("mailed"), 1, "a mail delivered twice starts one run");
});

// FOL-686 (Codex r6–r8): a keyed delivery's run is its claim.
test("a webhook whose start failed after its record was written leaves no run: the retry starts one, and only one", async () => {
  fs.writeFileSync(path.join(ws, "flows/late.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\n---\n\n1. [[intake]] — Read the delivery.\n");
  const pending = path.join(process.env.FOLDRUN_DATA!, "queue", "pending");
  const moved = `${pending}.moved`;
  const had = fs.existsSync(pending);
  if (had) fs.renameSync(pending, moved);
  fs.mkdirSync(path.dirname(pending), { recursive: true });
  fs.writeFileSync(pending, "not a folder"); // the queue write fails after the record is written
  let first: Response;
  try {
    first = await post(hooks, "hooks", "late", { event: "opened" }, { "x-delivery-id": "late-1" });
  } finally {
    fs.rmSync(pending, { force: true });
    if (had) fs.renameSync(moved, pending);
  }
  assert.ok(first.status >= 500, `the first answer is a failure (${first.status})`);
  assert.equal(runsOf("late"), 0, "the record went with the failed start: no queued run without a job");
  const retry = await post(hooks, "hooks", "late", { event: "opened" }, { "x-delivery-id": "late-1" });
  assert.equal(retry.status, 200);
  assert.ok(((await retry.json()) as { runId?: string }).runId);
  assert.equal(runsOf("late"), 1);
  const again = await post(hooks, "hooks", "late", { event: "opened" }, { "x-delivery-id": "late-1" });
  const body = (await again.json()) as { started: boolean; reason: string; detail: string };
  assert.equal(body.reason, "duplicate");
  assert.match(body.detail, /\(run run-/, "the answer names the run the delivery made");
  assert.equal(runsOf("late"), 1, "never a second run");
});

test("copies of one webhook delivery at once make one run", async () => {
  fs.writeFileSync(path.join(ws, "flows/racing.md"), "---\ntrigger: webhook\nidempotency: x-delivery-id\n---\n\n1. [[intake]] — Read the delivery.\n");
  const answers = await Promise.all([1, 2, 3].map(() => post(hooks, "hooks", "racing", { event: "opened" }, { "x-delivery-id": "r-1" })));
  assert.ok(answers.every((a) => a.status === 200));
  assert.equal(runsOf("racing"), 1);
});
