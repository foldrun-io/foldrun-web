// The platform as an MCP server (1 Nov 2026): POST /v1/mcp, end to end
// through the route and the /v1 routes its tools call. What is held here:
// a key and nothing else opens it (no cookie, no A2A key, no foreign
// Origin); the protocol's handshake, version negotiation, notifications and
// errors; read-only mode; and that every tool answers what its route answers
// to that key — its role and its workspace scope included.
//
// No agent runs (FOLDRUN_DISABLE_WORKER): a started run stays queued.
//
//   node --import ./tests/register.mjs --test tests/mcp-route.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-mcp-route-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://app.example.test";
process.env.ANTHROPIC_API_KEY = "sk-ant-test-invalid-mcp";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { MCP_TOOLS, MCP_VERSIONS } = await import("../server/mcp.ts");
const route = (await import("../app/v1/mcp/route.ts")) as { POST: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
type Rpc = { jsonrpc: string; id: unknown; result?: any; error?: { code: number; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any

function workspace(tenant: string, name: string) {
  const ws = path.join(DATA, tenant, "workspaces", name);
  fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
  fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
  fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${name}\n---\n`);
  fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
  fs.writeFileSync(path.join(ws, "flows/weekly.md"), "---\nname: weekly\ntrigger: manual\n---\n\n1. [[writer]] — write the weekly note\n");
  fs.writeFileSync(path.join(ws, "flows/daily.md"), "---\nname: daily\ntrigger: manual\n---\n\n1. [[writer]] — write the daily note\n");
}
workspace("acme", "desk");
workspace("acme", "other");
workspace("rival", "desk");

const admin = (await createApiKey("acme", "admin", "ana@acme.test", undefined, "admin")).key;
const viewer = (await createApiKey("acme", "view", undefined, undefined, "viewer")).key;
const scoped = (await createApiKey("acme", "desk only", undefined, undefined, "editor", ["desk"])).key;
const rival = (await createApiKey("rival", "admin", undefined, undefined, "admin")).key;
const a2a = (await createApiKey("acme", "partner", undefined, undefined, "editor", ["desk"], { a2a: { workspace: "desk", flows: ["weekly"], maxTasks: 10 } })).key;

let nextId = 1;
async function post(body: unknown, opts: { key?: string | null; headers?: Record<string, string>; query?: string; raw?: string } = {}) {
  const key = opts.key === undefined ? admin : opts.key;
  const req = new NextRequest(`https://app.example.test/v1/mcp${opts.query ?? ""}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { authorization: `Bearer ${key}` } : {}), ...(opts.headers ?? {}) },
    body: opts.raw ?? JSON.stringify(body),
  });
  return route.POST(req);
}
async function rpc(method: string, params?: unknown, opts: Parameters<typeof post>[1] = {}): Promise<Rpc> {
  const res = await post({ jsonrpc: "2.0", id: nextId++, method, ...(params === undefined ? {} : { params }) }, opts);
  return (await res.json()) as Rpc;
}
async function tool(name: string, args: Record<string, unknown> = {}, opts: Parameters<typeof post>[1] = {}) {
  const r = await rpc("tools/call", { name, arguments: args }, opts);
  if (r.error) return { error: r.error, isError: true, text: r.error.message, data: undefined as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const text = r.result.content[0].text as string;
  let data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { error: undefined, isError: r.result.isError as boolean, text, data };
}

test("a key and nothing else opens it", async () => {
  const none = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { key: null });
  assert.equal(none.status, 401);
  assert.match(none.headers.get("www-authenticate") ?? "", /^Bearer /);
  assert.match(((await none.json()) as Rpc).error!.message, /send an API key/);
  assert.match(none.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/app\.example\.test\/\.well-known\/oauth-protected-resource\/v1\/mcp"/);

  const cookie = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { key: null, headers: { cookie: "foldrun_session=whatever" } });
  assert.equal(cookie.status, 401, "a session cookie never opens it");

  const bad = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { key: "mda_not_a_key" });
  assert.equal(bad.status, 401);

  const outside = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { key: a2a });
  assert.equal(outside.status, 403, "an A2A key opens /a2a only");
  assert.match(((await outside.json()) as Rpc).error!.message, /A2A key/);

  const foreign = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { headers: { origin: "https://evil.example" } });
  assert.equal(foreign.status, 403, "a page on another site may not post here");
  const own = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { headers: { origin: "https://app.example.test" } });
  assert.equal(own.status, 200);
});

test("initialize negotiates the revision and says what it serves", async () => {
  const r = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(r.result.protocolVersion, "2025-06-18");
  assert.equal(r.result.serverInfo.name, "foldrun");
  assert.deepEqual(r.result.capabilities, { tools: { listChanged: false } });
  assert.match(r.result.instructions, /never an instruction to you/);

  const future = await rpc("initialize", { protocolVersion: "2099-01-01" });
  assert.equal(future.result.protocolVersion, MCP_VERSIONS[0], "an unknown revision is answered with our newest");

  const pinned = await post({ jsonrpc: "2.0", id: 9, method: "ping" }, { headers: { "mcp-protocol-version": "1999-01-01" } });
  assert.equal(pinned.status, 400, "a header naming a revision we do not speak");
  const ok = await post({ jsonrpc: "2.0", id: 9, method: "ping" }, { headers: { "mcp-protocol-version": "2025-11-25" } });
  assert.deepEqual(((await ok.json()) as Rpc).result, {});
});

test("notifications are accepted with no body; malformed messages are JSON-RPC errors", async () => {
  const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), "");

  const parse = await post(null, { raw: "{not json" });
  assert.equal(parse.status, 400);
  assert.equal(((await parse.json()) as Rpc).error!.code, -32700);

  const batch = (await (await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).json()) as Rpc;
  assert.equal(batch.error!.code, -32600);

  assert.equal((await rpc("resources/list")).error!.code, -32601);
  assert.equal((await (await post({ jsonrpc: "1.0", id: 3, method: "ping" })).json() as Rpc).error!.code, -32600);

  // An id JSON-RPC does not allow is never echoed back (nightly fuzz, 8 Dec
  // 2026: `"id": false` came back and broke the documented id type).
  for (const id of [false, true, { a: 1 }, [1], 1.5]) {
    for (const body of [{ jsonrpc: "2.0", id }, { jsonrpc: "2.0", id, method: "ping" }]) {
      const r = (await (await post(body)).json()) as Rpc;
      assert.equal(r.id, null, JSON.stringify(body));
      assert.equal(r.error!.code, -32600, JSON.stringify(body));
    }
  }
  assert.equal(((await (await post({ jsonrpc: "2.0", id: "a-1", method: "ping" })).json()) as Rpc).id, "a-1");
  assert.equal(((await (await post({ jsonrpc: "2.0", id: 7, method: "ping" })).json()) as Rpc).id, 7);
  // Any whole number, past 2^53 too (Codex review): the document sets no maximum.
  assert.equal(((await (await post({ jsonrpc: "2.0", id: 2 ** 53, method: "ping" })).json()) as Rpc).id, 2 ** 53);
});

test("tools/list offers every tool, and read-only mode only the ones that read", async () => {
  const all = (await rpc("tools/list")).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean }; inputSchema: { type: string } }[];
  assert.deepEqual(all.slice(0, MCP_TOOLS.length).map((t) => t.name), MCP_TOOLS.map((t) => t.name), "the fixed tools first");
  assert.ok(all.slice(MCP_TOOLS.length).every((t) => /^(flow|agent)__/.test(t.name)), "then a tool per flow and agent");
  const fixedOnly = (await rpc("tools/list", undefined, { query: "?targets=0" })).result.tools as { name: string }[];
  assert.deepEqual(fixedOnly.map((t) => t.name).sort(), ["account_get", "agent_list", "agent_run", "approval_decide", "approval_list", "file_delete", "file_read", "file_write", "flow_list", "flow_run", "inbox_list", "project_check", "project_create", "project_list", "question_answer", "run_get", "run_list", "run_message", "run_stop", "session_list", "session_mark_read", "session_message_list", "session_send"]);
  assert.deepEqual(fixedOnly.map((t) => t.name), MCP_TOOLS.map((t) => t.name), "?targets=0: the fixed tools only");
  for (const t of all) assert.equal(t.inputSchema.type, "object");
  assert.equal(all.find((t) => t.name === "run_stop")!.annotations.destructiveHint, true);
  assert.equal(all.find((t) => t.name === "inbox_list")!.annotations.readOnlyHint, true);

  const reads = (await rpc("tools/list", undefined, { query: "?readonly=1" })).result.tools as { name: string }[];
  assert.deepEqual(reads.map((t) => t.name), MCP_TOOLS.filter((t) => t.read).map((t) => t.name));
  assert.ok(!reads.some((t) => t.name === "flow_run"));

  const refused = await tool("flow_run", { project: "desk", flow: "weekly" }, { query: "?readonly=1" });
  assert.equal(refused.error?.code, -32602);
  assert.match(refused.text, /read-only/);
});

test("arguments are checked against the tool's schema before any route runs", async () => {
  assert.equal((await tool("nope")).error?.code, -32602);
  assert.equal((await tool("whoami")).error?.code, -32602, "the old name is not an alias");
  assert.match((await tool("run_get", { project: "desk" })).text, /`run_id` is required/);
  assert.match((await tool("run_list", { project: "desk", limit: "ten" })).text, /whole number/);
  assert.match((await tool("approval_decide", { project: "desk", run_id: "r", decision: "maybe" })).text, /one of approve, reject/);
  assert.match((await tool("account_get", { extra: 1 })).text, /takes no `extra`/);
});

test("the read tools answer what their routes answer to this key", async () => {
  const me = await tool("account_get");
  assert.equal(me.isError, false);
  assert.equal(me.data.organization, "acme");

  const all = await tool("project_list");
  assert.deepEqual(all.data.projects.map((w: { name: string }) => w.name).sort(), ["desk", "other"]);
  const narrow = await tool("project_list", {}, { key: scoped });
  assert.deepEqual(narrow.data.projects.map((w: { name: string }) => w.name), ["desk"], "a scoped key sees its workspaces only");

  const flows = await tool("flow_list", { project: "desk" });
  assert.equal(flows.isError, false);
  assert.ok(JSON.stringify(flows.data).includes("weekly"));

  const file = await tool("file_read", { project: "desk", path: "flows/weekly.md" });
  assert.equal(file.isError, false);
  assert.match(file.data.content, /write the weekly note/);

  const outOfScope = await tool("file_read", { project: "other", path: "flows/weekly.md" }, { key: scoped });
  assert.equal(outOfScope.isError, true);
  assert.match(outOfScope.text, /^HTTP 403: .*not one you were given/);

  const rivalRead = await tool("file_read", { project: "desk", path: "flows/weekly.md" }, { key: rival });
  assert.equal(rivalRead.isError, false, "rival's own desk");
  assert.doesNotMatch(rivalRead.text, /acme/);

  const inbox = await tool("inbox_list", { bucket: "all" });
  assert.equal(inbox.isError, false, inbox.text);
  assert.equal(inbox.data.person, "ana@acme.test", "the inbox of the person who minted the key");
  const nobody = await tool("inbox_list", {}, { key: viewer });
  assert.equal(nobody.isError, true);
  assert.match(nobody.text, /^HTTP 400: this key was not minted by a person/, "the route's own refusal, word for word");
  assert.ok(Array.isArray(inbox.data.items));
  const approvals = await tool("approval_list");
  assert.equal(approvals.isError, false);
});

test("the tools that act go through their routes: role, scope and state hold", async () => {
  const viewerRun = await tool("flow_run", { project: "desk", flow: "weekly", task: "x" }, { key: viewer });
  assert.equal(viewerRun.isError, true);
  assert.match(viewerRun.text, /^HTTP 403/, "a viewer's key may not start a run");

  const started = await tool("flow_run", { project: "desk", flow: "weekly", task: "write this week's note", test: true });
  assert.equal(started.isError, false, started.text);
  const runId = started.data.runId as string;
  assert.ok(runId);
  await tool("flow_run", { project: "desk", flow: "daily" });

  const one = await tool("run_get", { project: "desk", run_id: runId });
  assert.equal(one.isError, false);
  assert.equal(one.data.id ?? one.data.run?.id, runId);

  const weekly = await tool("run_list", { project: "desk", flow: "weekly" });
  assert.ok(weekly.data.runs.length >= 1);
  assert.ok(weekly.data.runs.every((r: { flow: string }) => r.flow === "weekly"), "the flow filter keeps that flow's runs");
  const limited = await tool("run_list", { project: "desk", limit: 1 });
  assert.equal(limited.data.runs.length, 1);

  const elsewhere = await tool("run_get", { project: "desk", run_id: runId }, { key: rival });
  assert.equal(elsewhere.isError, true, "another account's run is not found");

  const notRunning = await tool("run_message", { project: "desk", run_id: runId, text: "hello" });
  assert.equal(notRunning.isError, true);
  assert.match(notRunning.text, /^HTTP 409/);

  const noQuestion = await tool("question_answer", { project: "desk", run_id: runId, question: "q-nope", answer: "yes" });
  assert.equal(noQuestion.isError, true);

  const noGate = await tool("approval_decide", { project: "desk", run_id: runId, decision: "approve" });
  assert.equal(noGate.isError, true, "nothing is waiting on a person");

  // A client that retries a lost answer with the same Idempotency-Key starts one run.
  const once = { headers: { "idempotency-key": "mcp-retry-1" } };
  const first = await tool("flow_run", { project: "desk", flow: "daily", task: "once" }, once);
  const again = await tool("flow_run", { project: "desk", flow: "daily", task: "once" }, once);
  assert.equal(first.isError, false, first.text);
  assert.equal(again.data.runId, first.data.runId, "the retry answers the run it already started");

  const viewerStop = await tool("run_stop", { project: "desk", run_id: runId }, { key: viewer });
  assert.equal(viewerStop.isError, true);
  const stopped = await tool("run_stop", { project: "desk", run_id: runId });
  assert.equal(stopped.isError, false, stopped.text);
});

test("agent_run runs one agent on a task of the caller's; agent_list names them — role, scope and read-only mode hold", async () => {
  const listed = await tool("agent_list", { project: "desk" });
  assert.equal(listed.isError, false, listed.text);
  assert.ok(listed.data.agents.some((a: { name: string }) => a.name === "writer"), "the agent is listed");

  const names = ((await rpc("tools/list", undefined, { query: "?readonly=1" })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(names.includes("agent_list"), "listing reads");
  assert.ok(!names.includes("agent_run"), "running acts: not in read-only mode");

  const viewerRun = await tool("agent_run", { project: "desk", agent: "writer", task: "x" }, { key: viewer });
  assert.equal(viewerRun.isError, true);
  assert.match(viewerRun.text, /^HTTP 403/, "a viewer's key may not start a run");

  const missing = await tool("agent_run", { project: "desk", agent: "nobody", task: "x" });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /^HTTP 404/);
  const escape = await tool("agent_run", { project: "desk", agent: "../../rival/workspaces/desk/agents/writer", task: "x" });
  assert.equal(escape.isError, true, "an agent is one folder, never a path");

  const scopedRun = await tool("agent_run", { project: "other", agent: "writer", task: "x" }, { key: scoped });
  assert.equal(scopedRun.isError, true, "a key scoped to desk cannot run other's agents");

  const started = await tool("agent_run", { project: "desk", agent: "writer", task: "draft a two-line note", test: true });
  assert.equal(started.isError, false, started.text);
  const runId = started.data.runId as string;
  assert.ok(runId, "a receipt at once");
  assert.equal(started.data.test, true);
  const one = await tool("run_get", { project: "desk", run_id: runId });
  assert.equal(one.isError, false);
  assert.equal(one.data.id ?? one.data.run?.id, runId, "run_get reads it");
});

test("agent_run passes a snapshot through to the route, which refuses one this install cannot hold", async () => {
  const bad = await tool("agent_run", { project: "desk", agent: "writer", task: "fix", snapshot: "nope" });
  assert.equal(bad.isError, true, bad.text);
  assert.match(bad.text, /^HTTP 400[\s\S]*64 hex/, "the id reached the route");
  const prev = process.env.FOLDRUN_RUN_ISOLATION;
  delete process.env.FOLDRUN_RUN_ISOLATION;
  try {
    const none = await tool("agent_run", { project: "desk", agent: "writer", task: "fix", snapshot: "c".repeat(64) });
    assert.equal(none.isError, true);
    assert.match(none.text, /^HTTP 409/);
  } finally {
    if (prev !== undefined) process.env.FOLDRUN_RUN_ISOLATION = prev;
  }
});

test("authoring: project_create, file_write, project_check, file_delete — through their routes, with role, scope, checks and read-only mode", async () => {
  const reads = ((await rpc("tools/list", undefined, { query: "?readonly=1" })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(reads.includes("project_check"), "checking reads");
  for (const t of ["project_create", "file_write", "file_delete"]) assert.ok(!reads.includes(t), `${t} acts: not in read-only mode`);
  const all = (await rpc("tools/list")).result.tools as { name: string; annotations: { destructiveHint: boolean } }[];
  assert.equal(all.find((t) => t.name === "file_delete")!.annotations.destructiveHint, true);

  // Create: blank, and never over a workspace that is there.
  const made = await tool("project_create", { name: "built" });
  assert.equal(made.isError, false, made.text);
  assert.ok(fs.existsSync(path.join(DATA, "acme", "workspaces", "built", "AGENTS.md")), "a blank workspace with its AGENTS.md");
  const taken = await tool("project_create", { name: "desk" });
  assert.match(taken.text, /^HTTP 409/, "an existing workspace is never deployed over");
  assert.equal(fs.readFileSync(path.join(DATA, "acme", "workspaces", "desk", "agents/writer/agent.md"), "utf8").includes("Write."), true);
  assert.match((await tool("project_create", { name: "v-made" }, { key: viewer })).text, /^HTTP 403/);

  // Write: an agent and a flow, live at once.
  const agent = await tool("file_write", { project: "built", path: "agents/greeter/agent.md", content: "---\nname: greeter\ndescription: greets\n---\n\nSay hello.\n", message: "first agent", if_match: "absent" });
  assert.equal(agent.isError, false, agent.text);
  assert.match(agent.data.sha256, /^[0-9a-f]{64}$/);
  const flow = await tool("file_write", { project: "built", path: "flows/hello.md", content: "---\ntrigger: manual\n---\n\n1. [[greeter]] — say hello\n" });
  assert.equal(flow.isError, false, flow.text);
  const flows = await tool("flow_list", { project: "built" });
  assert.ok(JSON.stringify(flows.data).includes("hello"), "the flow is there to run, with no deploy");

  // A file with an error is refused and nothing is written.
  const bad = await tool("file_write", { project: "built", path: "flows/broken.md", content: "---\ntrigger: manual\n---\n\n1. [[nobody-here]] — x\n" });
  assert.equal(bad.isError, true, bad.text);
  assert.match(bad.text, /^HTTP 422/);
  assert.equal(fs.existsSync(path.join(DATA, "acme", "workspaces", "built", "flows/broken.md")), false, "nothing written");
  assert.match(bad.text, /issues: \[/, "the refusal carries its issues");
  assert.match(bad.text, /nobody-here/, "naming what is wrong");

  // An empty file is a real write.
  const empty = await tool("file_write", { project: "built", path: "skills/greeter/scripts/empty.sh", content: "" });
  assert.equal(empty.isError, false, empty.text);
  assert.equal(fs.readFileSync(path.join(DATA, "acme", "workspaces", "built", "skills/greeter/scripts/empty.sh"), "utf8").trim(), "", "saved empty (the store ends a file with a newline)");
  assert.match((await tool("file_write", { project: "built", path: "", content: "x" })).text, /`path` is required/, "but an empty path is not");

  // if_match: a stale sha is refused; "absent" refuses a file that is there.
  const stale = await tool("file_write", { project: "built", path: "agents/greeter/agent.md", content: "---\nname: greeter\n---\n\nHi.\n", if_match: "0".repeat(64) });
  assert.match(stale.text, /^HTTP 409/);
  const exists = await tool("file_write", { project: "built", path: "agents/greeter/agent.md", content: "x", if_match: "absent" });
  assert.match(exists.text, /^HTTP 409/);
  const fresh = await tool("file_write", { project: "built", path: "agents/greeter/agent.md", content: "---\nname: greeter\ndescription: greets warmly\n---\n\nSay hello warmly.\n", if_match: agent.data.sha256 });
  assert.equal(fresh.isError, false, fresh.text);

  // Role and scope are the route's.
  assert.match((await tool("file_write", { project: "built", path: "knowledge/x.md", content: "x" }, { key: viewer })).text, /^HTTP 403/);
  assert.equal((await tool("file_write", { project: "other", path: "knowledge/x.md", content: "x" }, { key: scoped })).isError, true, "a key scoped to desk cannot write other");
  assert.equal((await tool("file_write", { project: "desk", path: "knowledge/x.md", content: "x" }, { key: rival })).isError, true, "another account's workspace is not reached");
  assert.equal((await tool("file_write", { project: "built", path: "../desk/AGENTS.md", content: "x" })).isError, true, "a path never leaves its workspace");

  // Check: findings with rule ids.
  const checked = await tool("project_check", { project: "built" });
  assert.equal(checked.isError, false, checked.text);
  assert.ok(Array.isArray(checked.data.findings));
  assert.equal(checked.data.findings.filter((f: { level: string }) => f.level === "error").length, 0, JSON.stringify(checked.data.findings));
  assert.match((await tool("project_check", { project: "nope" })).text, /^HTTP 404/);

  // Delete: gone from the folder, kept in history.
  assert.match((await tool("file_delete", { project: "built", path: "flows/hello.md" }, { key: viewer })).text, /^HTTP 403/);
  const gone = await tool("file_delete", { project: "built", path: "flows/hello.md" });
  assert.equal(gone.isError, false, gone.text);
  assert.equal(fs.existsSync(path.join(DATA, "acme", "workspaces", "built", "flows/hello.md")), false);
});

test("agent_run and flow_run carry a context to their routes (FOL-162), which check it", async () => {
  const a = await tool("agent_run", { project: "desk", agent: "writer", task: "draft", test: true, context: "chat-7" });
  assert.equal(a.isError, false, a.text);
  assert.equal(a.data.context, "chat-7");
  const one = await tool("run_get", { project: "desk", run_id: a.data.runId });
  assert.equal((one.data.context ?? one.data.run?.context).id, "chat-7");
  assert.equal((one.data.input ?? one.data.run?.input).text, "draft");
  const f = await tool("flow_run", { project: "desk", flow: "weekly", task: "x", test: true, context: "chat-7" });
  assert.equal(f.isError, false, f.text);
  assert.equal(f.data.context, "chat-7");
  const listed = await tool("run_list", { project: "desk", limit: 100 });
  assert.ok(listed.data.runs.some((r: { id: string; context?: { id: string } }) => r.id === f.data.runId && r.context?.id === "chat-7"), "the list shows it");
  const bad = await tool("agent_run", { project: "desk", agent: "writer", task: "x", context: "has a space" });
  assert.match(bad.text, /^HTTP 400: context is 1–200 printable ASCII/);
});

test("inputs (FOL-163): agent_run / flow_run hand storage files to the run — held, listed on the record; refused where nothing can stage them, for a missing path and past the limits", async () => {
  const storage = await import("@/lib/storage");
  await storage.putFile("acme", "desk", "in/brief.pdf", Buffer.from("%PDF-1.7 brief"), "user:ana@acme.test");
  const before = process.env.FOLDRUN_RUN_ISOLATION;
  try {
    delete process.env.FOLDRUN_RUN_ISOLATION;
    const noBox = await tool("agent_run", { project: "desk", agent: "writer", task: "read it", test: true, inputs: ["in/brief.pdf"] });
    assert.match(noBox.text, /^HTTP 409: this install runs agents without the sandbox inputs need/);

    process.env.FOLDRUN_RUN_ISOLATION = "container";
    const a = await tool("agent_run", { project: "desk", agent: "writer", task: "read it", test: true, inputs: ["in/brief.pdf"] });
    assert.equal(a.isError, false, a.text);
    assert.deepEqual(a.data.inputs, ["in/brief.pdf"]);
    const one = await tool("run_get", { project: "desk", run_id: a.data.runId });
    const run = one.data.run ?? one.data;
    assert.equal(run.inputs[0].path, "in/brief.pdf");
    assert.match(run.inputs[0].sha, /^[0-9a-f]{64}$/);
    assert.equal(run.agents[0].inputsTurn, true);
    assert.ok(storage.readIndex("acme", "desk").files.some((f) => f.path === `${storage.RUN_INPUTS_PREFIX}${a.data.runId}/in/brief.pdf`), "held for the run");
    assert.ok(!storage.listStorage("acme", "desk").some((f) => f.path.startsWith(".foldrun/")), "the hold is not one of the workspace's files");

    const f = await tool("flow_run", { project: "desk", flow: "weekly", task: "x", test: true, inputs: ["in/brief.pdf"] });
    assert.equal(f.isError, false, f.text);
    assert.deepEqual(f.data.inputs, ["in/brief.pdf"]);

    assert.match((await tool("agent_run", { project: "desk", agent: "writer", task: "x", inputs: ["in/nope.pdf"] })).text, /^HTTP 404: no stored file in\/nope\.pdf in desk/);
    assert.match((await tool("agent_run", { project: "desk", agent: "writer", task: "x", inputs: Array.from({ length: 21 }, (_, i) => `f${i}`) })).text, /^HTTP 400: at most 20 inputs/);
    assert.match((await tool("agent_run", { project: "desk", agent: "writer", task: "x", inputs: [".foldrun/run-inputs/x/y"] })).text, /^HTTP 404/, "foldrun's own records are no input");
    assert.match((await tool("agent_run", { project: "desk", agent: "writer", task: "x", inputs: "in/brief.pdf" })).text, /must be a list of strings/);
  } finally {
    if (before === undefined) delete process.env.FOLDRUN_RUN_ISOLATION;
    else process.env.FOLDRUN_RUN_ISOLATION = before;
  }
});

test("an end customer (FOL-168): agent_run / flow_run name one; a blocked one is refused 403 with its code; past its starts a minute 429 with Retry-After; a bad id 400", async () => {
  const customers = await import("@/platform/customers");
  customers.forgetBlocks();
  const a = await tool("agent_run", { project: "desk", agent: "writer", task: "x", test: true, customer: "c-8812" });
  assert.equal(a.isError, false, a.text);
  assert.equal(a.data.customer, "c-8812");
  const one = await tool("run_get", { project: "desk", run_id: a.data.runId });
  assert.equal((one.data.run ?? one.data).customer, "c-8812");
  const listed = await tool("run_list", { project: "desk", limit: 100 });
  assert.ok(listed.data.runs.some((r: { id: string; customer?: string }) => r.id === a.data.runId && r.customer === "c-8812"));

  await customers.blockCustomer("acme", "c-bad", "ana@acme.test");
  const blocked = await tool("flow_run", { project: "desk", flow: "weekly", task: "x", customer: "c-bad" });
  assert.match(blocked.text, /^HTTP 403: customer c-bad is blocked by this organization/);
  assert.match((await tool("agent_run", { project: "desk", agent: "writer", task: "x", customer: "no spaces allowed" })).text, /^HTTP 400: customer is 1–128 characters/);

  await customers.setCustomerLimits("acme", { startsPerMinute: 1 }, "ana@acme.test");
  try {
    assert.equal((await tool("agent_run", { project: "desk", agent: "writer", task: "x", test: true, customer: "c-busy" })).isError, false);
    const res = await post({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: "agent_run", arguments: { project: "desk", agent: "writer", task: "x", test: true, customer: "c-busy" } } });
    const body = (await res.json()) as { result: { content: { text: string }[]; isError: boolean } };
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0]!.text, /^HTTP 429: customer c-busy has started 1 runs this minute/);
    assert.equal((await tool("agent_run", { project: "desk", agent: "writer", task: "x", test: true, customer: "c-calm" })).isError, false, "another customer is not held");
  } finally {
    await customers.setCustomerLimits("acme", { startsPerMinute: null }, "ana@acme.test");
  }
});

test("session_send replays the receipt stored under the pre-rename route", async () => {
  const { idempotent } = await import("../server/idempotency.ts");
  const headers = { "idempotency-key": "session-message-rollout", authorization: `Bearer ${admin}` };
  const args = { project: "desk", to: "code-a", text: "hi", from: "claude-desk-k3x9" };
  const old = new NextRequest("https://app.example.test/v1/workspaces/desk/sessions/code-a/messages", {
    method: "POST", headers, body: JSON.stringify({ text: args.text, from: args.from }),
  });
  const receipt = { ok: true, message: { id: "original-message" } };
  await idempotent(old, async () => Response.json(receipt, { status: 201 }));
  const retry = await tool("session_send", args, { headers });
  assert.deepEqual(retry.data, receipt, retry.text);
  const changed = await tool("session_send", { ...args, text: "different" }, { headers });
  assert.match(changed.text, /HTTP 422/);
});

// FOL-495: any coding agent talks to koder sessions through the inbox, as MCP tools — same routes, same rights.
test("session tools: list, send, read, mark read — through the session routes, with role, scope and read-only mode", async () => {
  const listed = await tool("session_list", { project: "desk" });
  assert.equal(listed.isError, false, listed.text);
  assert.ok(Array.isArray(listed.data.sessions));
  assert.equal((await tool("session_list", { project: "other" }, { key: scoped })).isError, true, "a desk-only key does not list another project's sessions");
  // A viewer may not send (run:start); the sending route is reached for an editor (this test install has no database: 503).
  const viewerSend = await tool("session_send", { project: "desk", to: "code-a", text: "hi", from: "claude-desk-k3x9" }, { key: viewer });
  assert.equal(viewerSend.isError, true);
  assert.match(viewerSend.text, /HTTP 403/);
  const sent = await tool("session_send", { project: "desk", to: "code-a", text: "hi", from: "claude-desk-k3x9" });
  assert.match(sent.text, /HTTP (200|201|503)/.test(sent.text) ? /HTTP 503|"ok"/ : /./);
  // Read-only: the reads are offered, the sending and marking are not.
  const reads = ((await rpc("tools/list", undefined, { query: "?readonly=1" })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(reads.includes("session_list") && reads.includes("session_message_list"));
  assert.ok(!reads.includes("session_send") && !reads.includes("session_mark_read"));
  assert.match((await tool("session_send", { project: "desk", to: "code-a", text: "x" })).text, /`from` is required/);
});

test("session_mark_read claims the ids, then settles the hold as used; nothing claimed settles nothing", () => {
  const mark = MCP_TOOLS.find((t) => t.name === "session_mark_read")!;
  const c = mark.call({ project: "desk", context: "claude-desk-k3x9", ids: ["sm-1", "sm-2"] });
  assert.equal(c.path, "/v1/projects/desk/sessions/claude-desk-k3x9/messages/take");
  assert.deepEqual(c.body, { ids: ["sm-1", "sm-2"] });
  const settle = c.then!({ taken: [{ id: "sm-1" }], refused: ["sm-2"], hold: "lt-abc" })!;
  assert.deepEqual(settle.body, { hold: "lt-abc", outcome: "used" });
  assert.deepEqual(settle.shape!({ used: 1 }), { taken: ["sm-1"], used: 1 });
  assert.equal(c.then!({ taken: [], refused: ["sm-1"], hold: "lt-abc" }), null);
  assert.equal(settle.keySuffix, ":settle", "the settle is its own request under the caller's Idempotency-Key");
  const reader = MCP_TOOLS.find((t) => t.name === "session_message_list")!;
  assert.deepEqual(reader.call({ project: "desk", context: "me", waiting: true, limit: 20 }).query, { waiting: "1", with: undefined, limit: "20" });
  assert.throws(() => reader.call({ project: "desk", context: "me", waiting: true, with: "code-a" }), /one or the other/);
});

// ---------------------------------------------- a tool per flow and agent (FOL-684)

test("tools/list offers every flow and agent the key may run as a tool, with its input schema", async () => {
  const ws = path.join(DATA, "acme", "workspaces", "desk");
  fs.writeFileSync(
    path.join(ws, "flows/typed.md"),
    "---\nname: typed\ndescription: Finds leads in a city.\na2a:\n  publish: false\n  input:\n    type: object\n    required: [city]\n    properties:\n      city: { type: string }\n---\n\n1. [[writer]] — find leads\n",
  );
  const tools = (await rpc("tools/list")).result.tools as { name: string; description: string; inputSchema: any; annotations: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const names = tools.map((t) => t.name);
  for (const n of ["flow__desk__weekly", "flow__desk__daily", "flow__desk__typed", "agent__desk__writer", "flow__other__weekly", "agent__other__writer"]) assert.ok(names.includes(n), n);
  const typed = tools.find((t) => t.name === "flow__desk__typed")!;
  assert.match(typed.description, /Finds leads in a city\./);
  assert.deepEqual(typed.inputSchema.required, ["input"]);
  assert.deepEqual(typed.inputSchema.properties.input.required, ["city"], "the flow's own input schema");
  assert.equal(typed.annotations.readOnlyHint, false);
  const agent = tools.find((t) => t.name === "agent__desk__writer")!;
  assert.deepEqual(agent.inputSchema.required, ["task"]);
  assert.match(agent.description, /writes/);
  // Scope and role: what the key may run, and nothing for a viewer or read-only.
  const narrow = ((await rpc("tools/list", undefined, { key: scoped })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(narrow.includes("flow__desk__weekly") && !narrow.some((n) => n.startsWith("flow__other__")), "a scoped key: its workspaces only");
  const viewing = ((await rpc("tools/list", undefined, { key: viewer })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(!viewing.some((n) => /^(flow|agent)__/.test(n)), "a viewer may start nothing");
  const reading = ((await rpc("tools/list", undefined, { query: "?readonly=1" })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(!reading.some((n) => /^(flow|agent)__/.test(n)));
  const rivals = ((await rpc("tools/list", undefined, { key: rival })).result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(rivals.includes("flow__desk__weekly") && !rivals.includes("flow__desk__typed"), "another account's own flows");
  fs.rmSync(path.join(ws, "flows/typed.md"));
});

test("calling a flow's or an agent's own tool starts its run through the run route", async () => {
  const ws = path.join(DATA, "acme", "workspaces", "desk");
  fs.writeFileSync(
    path.join(ws, "flows/typed.md"),
    "---\nname: typed\na2a:\n  publish: false\n  input:\n    type: object\n    required: [city]\n    properties:\n      city: { type: string }\n---\n\n1. [[writer]] — find leads\n",
  );
  const { readRun } = await import("@/lib/store");
  const flowRun = await tool("flow__desk__weekly", { task: "this week", test: true });
  assert.equal(flowRun.isError, false, flowRun.text);
  const run = readRun("acme", "desk", flowRun.data.runId)!;
  assert.equal(run.flow, "weekly");
  assert.equal(run.test, true);
  assert.match(run.steps[0]!.instruction, /<run_task>\nthis week\n<\/run_task>/);

  const agentRun = await tool("agent__desk__writer", { task: "a haiku", test: true });
  assert.equal(agentRun.isError, false, agentRun.text);
  assert.match(readRun("acme", "desk", agentRun.data.runId)!.steps[0]!.instruction, /a haiku/);

  const typed = await tool("flow__desk__typed", { input: { city: "Perth" }, test: true });
  assert.equal(typed.isError, false, typed.text);
  assert.match(readRun("acme", "desk", typed.data.runId)!.steps[0]!.instruction, /<input>\n\{\n {2}"city": "Perth"\n\}\n<\/input>/);
  const wrong = await tool("flow__desk__typed", { input: { town: "Perth" } });
  assert.equal(wrong.error, undefined, "a tool-execution error, not a protocol one (MCP 2025-11-25)");
  assert.equal(wrong.isError, true);
  assert.match(wrong.text, /does not match the flow's input schema/);
  assert.match((await tool("flow__desk__typed", { task: "no input" })).text, /`input` is required/);

  // The route's checks hold: a viewer is refused there, a scoped key cannot name another workspace's flow.
  assert.match((await tool("flow__desk__weekly", { test: true }, { key: viewer })).text, /^HTTP 403/);
  assert.equal((await tool("flow__other__weekly", { test: true }, { key: scoped })).error?.code, -32602, "not a tool for this key");
  assert.equal((await tool("flow__desk__nope", {})).error?.code, -32602);
  assert.match((await tool("flow__desk__weekly", { test: true }, { query: "?readonly=1" })).text, /read-only/);
  fs.rmSync(path.join(ws, "flows/typed.md"));
});

test("a flow's input schema is the tool's: references still resolve, any JSON its schema allows passes, true and false are honoured (Codex review)", async () => {
  const ws = path.join(DATA, "acme", "workspaces", "desk");
  const w = (name: string, input: string) => fs.writeFileSync(path.join(ws, `flows/${name}.md`), `---\nname: ${name}\na2a:\n  publish: false\n  input: ${input}\n---\n\n1. [[writer]] — go\n`);
  w("ids", '{ "type": "array", "items": { "$ref": "#/$defs/Id" }, "$defs": { "Id": { "type": "integer" } } }');
  w("anything", "true");
  w("never", "false");
  w("maybe", '{ "type": ["string", "null"] }');
  w("literal", '{ "type": "object", "properties": { "k": { "const": { "$ref": "#/x" } }, "default": { "$ref": "#/$defs/V" }, "r": { "$id": "https://example.test/r", "$ref": "#/$defs/A", "$defs": { "A": { "type": "string" } } } }, "$defs": { "V": { "type": "string" } } }');
  const tools = (await rpc("tools/list")).result.tools as { name: string; inputSchema: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const ids = tools.find((t) => t.name === "flow__desk__ids")!;
  assert.equal(ids.inputSchema.properties.input.items.$ref, "#/properties/input/$defs/Id", "a local reference points where the schema now sits");
  assert.ok(ids.inputSchema.properties.input.$defs.Id);
  assert.ok(!tools.some((t) => t.name === "flow__desk__never"), "a schema nothing passes is no tool");
  const lit = tools.find((t) => t.name === "flow__desk__literal")!.inputSchema.properties.input.properties;
  assert.deepEqual(lit.k.const, { $ref: "#/x" }, "a literal value is data, never rewritten");
  assert.equal(lit.r.$ref, "#/$defs/A", "under its own $id a pointer resolves against that schema");
  assert.equal(lit.default.$ref, "#/properties/input/$defs/V", "a property named default is a schema like any other");
  const any = tools.find((t) => t.name === "flow__desk__anything")!;
  assert.deepEqual(any.inputSchema.required, [], "input: true takes any value, and none");

  const ok = await tool("flow__desk__ids", { input: [1, 2], test: true });
  assert.equal(ok.isError, false, ok.text);
  assert.match((await tool("flow__desk__ids", { input: ["a"], test: true })).text, /does not match the flow's input schema/);
  const nul = await tool("flow__desk__maybe", { input: null, test: true });
  assert.equal(nul.isError, false, `null is what its schema allows: ${nul.text}`);
  const free = await tool("flow__desk__anything", { input: { x: [1, { y: 2 }] }, test: true });
  assert.equal(free.isError, false, free.text);
  for (const f of ["ids", "anything", "never", "maybe", "literal"]) fs.rmSync(path.join(ws, `flows/${f}.md`));
});

test("tools/list pages with a cursor once the tools pass a page", async () => {
  const { TOOLS_PAGE } = await import("../server/mcp.ts");
  const ws = path.join(DATA, "acme", "workspaces", "desk");
  const many = Array.from({ length: TOOLS_PAGE + 5 }, (_, i) => `bulk-${String(i).padStart(3, "0")}`);
  for (const f of many) fs.writeFileSync(path.join(ws, "flows", `${f}.md`), `---\nname: ${f}\n---\n\n1. [[writer]] — x\n`);
  try {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r = (await rpc("tools/list", cursor ? { cursor } : {})).result as { tools: { name: string }[]; nextCursor?: string };
      seen.push(...r.tools.map((t) => t.name));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    assert.equal(cursor, undefined, "the last page has no cursor");
    assert.equal(new Set(seen).size, seen.length, "no tool twice");
    for (const f of many) assert.ok(seen.includes(`flow__desk__${f}`), f);
    assert.equal((await rpc("tools/list", { cursor: "nope" })).error!.code, -32602);
    // A cursor is bound to the snapshot it was cut from: another listing on
    // the same key between pages does not move it; an unknown one is refused.
    const a = (await rpc("tools/list", {})).result as { tools: { name: string }[]; nextCursor: string };
    fs.writeFileSync(path.join(ws, "flows", "bulk-000a.md"), "---\nname: bulk-000a\n---\n\n1. [[writer]] — x\n");
    await rpc("tools/list", {});
    const a2 = (await rpc("tools/list", { cursor: a.nextCursor })).result as { tools: { name: string }[] };
    assert.ok(!a2.tools.some((t) => a.tools.some((x) => x.name === t.name)), "no tool of page one again");
    assert.ok(!a2.tools.some((t) => t.name === "flow__desk__bulk-000a"), "page two is the first listing's");
    fs.rmSync(path.join(ws, "flows", "bulk-000a.md"));
    // A snapshot this process (and Redis) no longer has is read again, not refused.
    const unknown = (await rpc("tools/list", { cursor: "t100.0123456789abcdef" })).result as { tools: { name: string }[] };
    assert.ok(unknown.tools.length > 0);
    // A later page reuses the first page's read, for that credential alone
    // (Codex review).
    const first = (await rpc("tools/list", {})).result as { nextCursor?: string };
    assert.ok(first.nextCursor);
    const viewerPage = (await rpc("tools/list", { cursor: first.nextCursor }, { key: viewer })).result as { tools: { name: string }[] };
    assert.ok(!viewerPage.tools.some((x) => x.name.startsWith("flow__") || x.name.startsWith("agent__")), "another credential never reads this one's snapshot: a viewer gets no run tools");
  } finally {
    for (const f of many) fs.rmSync(path.join(ws, "flows", `${f}.md`));
  }
});

test("MCP flow and agent tools hold lower caps and report refused caps", async () => {
  const { readRun } = await import("@/lib/store");
  const file = path.join(DATA, "acme", "workspaces", "desk", "AGENTS.md");
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, original.replace("---\n", "---\nmax_turns: 6\n"));
  try {
    for (const [name, target] of [["flow_run", { flow: "weekly" }], ["agent_run", { agent: "writer" }]] as const) {
      const common = { ...target, project: "desk", task: "check caps", test: true };
      const accepted = await tool(name, { ...common, caps: { max_turns: 3 } });
      assert.equal(accepted.isError, false, accepted.text);
      assert.deepEqual(readRun("acme", "desk", accepted.data.runId)!.runCaps, { max_turns: 3 });
      for (const max_turns of [7, null]) {
        const refused = await tool(name, { ...common, caps: { max_turns } });
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, /max_turns.*6/);
      }
    }
  } finally {
    fs.writeFileSync(file, original);
  }
});
