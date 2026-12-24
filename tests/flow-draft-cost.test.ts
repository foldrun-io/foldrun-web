// A flow draft on the platform's own credential is charged from the list
// price, before the margin, not from the SDK's figure: the SDK's price table
// does not know a model newer than itself. A local server answers as the model.
//
//   node --import ./tests/register.mjs --test tests/flow-draft-cost.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-draft-cost-"));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-draft-home-"));
Object.assign(process.env, {
  FOLDRUN_DATA: DATA, HOME, CLAUDE_CONFIG_DIR: HOME,
  FOLDRUN_DISABLE_WORKER: "1", FOLDRUN_DISABLE_SCHEDULER: "1",
  FOLDRUN_PLATFORM_KEY_ACCOUNTS: "acme", ANTHROPIC_API_KEY: "sk-local-test", ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-6",
});
for (const k of ["FOLDRUN_DRAFT_MOCK", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) delete process.env[k];

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end("{}");
    const send = (type: string, o: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: JSON.parse(raw).model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: '<file path="flows/x.md">\n---\ntrigger: manual\n---\n\n1. [[writer]] — Write.\n</file>' } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1000 } });
    send("message_stop", {});
    res.end();
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const { draftFlow } = await import("../server/flow-draft.ts");
const { platform } = await import("@/lib/platform");
const { readLedger } = await import("@/platform/ledger");

test("a draft is charged from the list price, not the SDK's figure", { timeout: 60_000 }, async (t) => {
  t.after(() => {
    server.closeAllConnections();
    server.close();
    for (const d of [DATA, HOME]) fs.rmSync(d, { recursive: true, force: true });
  });
  const ws = path.join(DATA, "acme/workspaces/desk");
  fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
  fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\n---\n\nWrite.\n");
  platform.modelPrice = (_p, model) => (model === "claude-sonnet-5-6" ? { input: 2e-6, output: 10e-6 } : null);

  const got = await draftFlow("acme", "desk", { description: "write something" });
  assert.equal(got.supply, "platform");
  const line = (await readLedger("acme")).find((e) => e.kind === "run");
  // 1000 at the list's $2 and 1000 at $10 per million; the SDK says $4 and $20.
  assert.equal(line?.cost, 0.012);
});
