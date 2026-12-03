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
const hooks = (await import("../app/v1/hooks/[tenant]/[workspace]/[flow]/route.ts")) as unknown as { POST: Handler };
const inbox = (await import("../app/v1/inbox/[tenant]/[workspace]/[flow]/route.ts")) as unknown as { POST: Handler };
const { webhookToken } = await import("../../foldrun-core/src/webhook.ts");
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
    new NextRequest(`https://app.example.test/v1/${door}/acme/desk/${flow}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${webhookToken("acme", "desk", flow)}`, ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ tenant: "acme", workspace: "desk", flow }) },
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
