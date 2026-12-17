import { inboundId } from "@/lib/inbound";
// run.before hooks (on: run.before, In/Out S3) at every door that makes a run: REST
// flow and agent starts, re-runs (one and bulk), A2A, webhooks and email.
// A refusal makes nothing and is said to the caller; a replay of an accepted
// start returns its run and never asks again; a run.before hook named among a
// webhook flow's hooks: is not a webhook.before hook (a GET stays 405).
//
//   node --import ./tests/register.mjs --test tests/start-hooks.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-start-hooks-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_TRUST_PROXY;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://app.example.test";
process.env.FOLDRUN_A2A_WAIT_MS = "0";
process.env.ANTHROPIC_API_KEY = "sk-ant-test-invalid-start-hooks";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { listRunSummaries, readRun, writeRun } = await import("@/lib/store");
const { webhookPath, readDeliveries } = await import("../../foldrun-core/src/webhook.ts");
const { resetIdempotencyMemory } = await import("../server/idempotency.ts");
const { MCP_INNER_HEADER, mcpInnerSecret } = await import("../server/mcp-inner.ts");
const { DOOR_MARK_HEADER, socketDoorMark } = await import("../server/door-mark.ts");
type Req = InstanceType<typeof NextRequest>;
type Handler<P> = (req: Req, ctx: { params: Promise<P> }) => Promise<Response>;

const flowRun = (await import("../app/v1/projects/[workspace]/flows/[flow]/run/route.ts")) as { POST: Handler<{ workspace: string; flow: string }> };
const agentRun = (await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts")) as { POST: Handler<{ workspace: string; agent: string }> };
const rerun = (await import("../app/v1/projects/[workspace]/runs/[runId]/rerun/route.ts")) as { POST: Handler<{ workspace: string; runId: string }> };
const bulk = (await import("../app/v1/projects/[workspace]/runs/bulk/route.ts")) as { POST: Handler<{ workspace: string }> };
const hookRoute = (await import("../app/v1/inbound/[id]/route.ts")) as { POST: Handler<{ id: string }>; GET: Handler<{ id: string }> };
const inbox = (await import("../app/v1/inbound/[id]/route.ts")) as { POST: Handler<{ id: string }> };
const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (req: Req) => Promise<Response> };
const rpcRoute = (await import("../app/v1/inbound/[id]/route.ts")) as { POST: Handler<{ id: string }> };
const hookTest = (await import("../app/v1/projects/[workspace]/hooks/[flow]/test/route.ts")) as { POST: Handler<{ workspace: string; flow: string }> };

const T = "acme";
const WS = "desk";
const ws = path.join(DATA, T, "workspaces", WS);
for (const d of ["agents/writer", "flows", "hooks"]) fs.mkdirSync(path.join(ws, d), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\nhooks: [policy]\n---\n\nWrite.\n");
// Refuses a task that says "forbidden"; writes what it saw into the refusal for the tests to read.
const POLICY = `export default (s) => s.task.includes("forbidden") ? { refuse: "no forbidden work via " + s.door + " by " + s.caller.kind + " for " + s.target.kind + ":" + s.target.name } : { allow: true }`;
function hook(name: string, code: string, on = "run.before") {
  fs.mkdirSync(path.join(ws, "hooks", name), { recursive: true });
  fs.writeFileSync(path.join(ws, "hooks", name, "hook.md"), `---\non: ${on}\n---\n`);
  fs.writeFileSync(path.join(ws, "hooks", name, "run.mjs"), code);
}
hook("policy", POLICY);
const flow = (name: string, front: string, body = "1. [[writer]] — do it\n") => fs.writeFileSync(path.join(ws, "flows", `${name}.md`), `---\nname: ${name}\n${front}---\n\n${body}`);
flow("open", "hooks: [policy]\noverlap: queue\n");
flow("bare", "overlap: queue\n");
flow("inbound", "trigger: webhook\nhooks: [policy]\n");
flow("mail", "trigger: email\nhooks: [policy]\n");
flow("leads", "hooks: [policy]\na2a:\n  publish: true\n");

const { key } = await createApiKey(T, "test", "owner@acme.test", undefined, "admin");
const json = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${key}`, "content-type": "application/json", ...extra });
const runs = () => listRunSummaries(T, WS).length;

const startFlow = (f: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  flowRun.POST(new NextRequest(`http://localhost/v1/projects/${WS}/flows/${f}/run`, { method: "POST", headers: json(headers), body: JSON.stringify(body) }), { params: Promise.resolve({ workspace: WS, flow: f }) });

test("a REST flow start: allowed runs; refused is 403 start_refused, nothing made, with the hook's reason", async () => {
  const before = runs();
  const ok = await startFlow("open", { task: "find leads", test: true });
  assert.equal(ok.status, 200);
  assert.equal(runs(), before + 1);
  const no = await startFlow("open", { task: "forbidden thing", test: true });
  assert.equal(no.status, 403);
  const body = (await no.json()) as { error: string; code: string };
  assert.equal(body.code, "start_refused");
  assert.match(body.error, /policy: no forbidden work via rest by api-key for flow:open/);
  assert.equal(runs(), before + 1);
  // A flow that names no run.before hook is not asked at all.
  assert.equal((await startFlow("bare", { task: "forbidden thing", test: true })).status, 200);
});

test("the door is told: an MCP tool's call and the run socket's call, by their in-process marks only", async () => {
  const mcp = await startFlow("open", { task: "forbidden" }, { [MCP_INNER_HEADER]: mcpInnerSecret() });
  assert.match(((await mcp.json()) as { error: string }).error, /via mcp/);
  const sock = await startFlow("open", { task: "forbidden" }, { [DOOR_MARK_HEADER]: socketDoorMark() });
  assert.match(((await sock.json()) as { error: string }).error, /via socket/);
  // A forged mark is just REST.
  const forged = await startFlow("open", { task: "forbidden" }, { [DOOR_MARK_HEADER]: "socket:guess" });
  assert.match(((await forged.json()) as { error: string }).error, /via rest/);
});

test("Idempotency-Key: a refusal is not kept (the same key asks again); an accepted start's replay never asks again", async () => {
  resetIdempotencyMemory();
  const k = { "idempotency-key": "idem-start-1" };
  hook("policy", `export default () => ({ refuse: "closed for now" })`);
  const first = await startFlow("open", { task: "find leads", test: true }, k);
  assert.equal(first.status, 403);
  hook("policy", POLICY);
  const second = await startFlow("open", { task: "find leads", test: true }, k);
  assert.equal(second.status, 200);
  const runId = ((await second.json()) as { runId: string }).runId;
  // Now the hook refuses everything; the retry of the accepted start still gets its run.
  hook("policy", `export default () => ({ refuse: "closed" })`);
  const again = await startFlow("open", { task: "find leads", test: true }, k);
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as { runId: string }).runId, runId);
  hook("policy", POLICY);
});

test("fail-closed: a hook that throws, or a name with no hook, refuses the start", async () => {
  hook("boom", `export default () => { throw new Error("nope") }`);
  flow("boomy", "hooks: [boom]\n");
  flow("ghost", "hooks: [no-such-hook]\n");
  const before = runs();
  const a = await startFlow("boomy", { task: "x", test: true });
  assert.equal(a.status, 403);
  assert.match(((await a.json()) as { error: string }).error, /boom: it failed/);
  const b = await startFlow("ghost", { task: "x", test: true });
  assert.equal(b.status, 403);
  assert.equal(runs(), before);
});

test("an agent's direct run asks the agent's own run.before hooks", async () => {
  const call = (task: string) => agentRun.POST(new NextRequest(`http://localhost/v1/projects/${WS}/agents/writer/run`, { method: "POST", headers: json(), body: JSON.stringify({ task, test: true }) }), { params: Promise.resolve({ workspace: WS, agent: "writer" }) });
  const before = runs();
  const no = await call("forbidden");
  assert.equal(no.status, 403);
  assert.match(((await no.json()) as { error: string }).error, /for agent:writer/);
  assert.equal(runs(), before);
  assert.equal((await call("fine")).status, 200);
});

test("a re-run asks too — one and in bulk, each item its own refusal", async (t) => {
  const src = listRunSummaries(T, WS).find((r) => r.flow === "open")!;
  const run = readRun(T, WS, src.id)!;
  run.status = "failed";
  run.finishedAt = new Date().toISOString();
  writeRun(T, WS, run);
  t.after(() => hook("policy", POLICY));
  hook("policy", `export default (s) => s.rerunOf ? { refuse: "no re-runs of " + s.rerunOf + " from step " + s.from + " told " + JSON.stringify(s.task) + " by key " + s.caller.label } : { allow: true }`);
  const one = await rerun.POST(new NextRequest(`http://localhost/v1/projects/${WS}/runs/${run.id}/rerun`, { method: "POST", headers: json(), body: JSON.stringify({ step: 1 }) }), { params: Promise.resolve({ workspace: WS, runId: run.id }) });
  assert.equal(one.status, 403);
  // It is told step 1, the instruction the re-run will run, and the key by its own label (not its maker's address).
  assert.match(((await one.json()) as { error: string }).error, new RegExp(`no re-runs of ${run.id} from step 1 told "do it" by key test`));
  const bulkCall = () => bulk.POST(new NextRequest(`http://localhost/v1/projects/${WS}/runs/bulk`, { method: "POST", headers: json({ "idempotency-key": "bulk-s3" }), body: JSON.stringify({ action: "rerun", runIds: [run.id] }) }), { params: Promise.resolve({ workspace: WS }) });
  const out = (await (await bulkCall()).json()) as { runs: { ok: boolean; code?: string }[] };
  assert.equal(out.runs[0].ok, false);
  assert.equal(out.runs[0].code, "start_refused");
  // Every item refused: not kept for the key, so once the hook allows, the same key re-runs.
  hook("policy", POLICY);
  const again = (await (await bulkCall()).json()) as { runs: { ok: boolean; code?: string }[] };
  assert.equal(again.runs[0].ok, true, JSON.stringify(again));
});

const hpath = (f: string, kind: "webhook" | "email" = "webhook") => webhookPath(T, WS, f, kind);
const hctx = (f: string, kind: "webhook" | "email" = "webhook") => ({ params: Promise.resolve({ id: hpath(f, kind).split("/").pop()! }) });
const hurl = (f: string, kind: "webhook" | "email" = "webhook") => "http://x" + hpath(f, kind);

for (const [trigger, base, route] of [["webhook", "hooks", hookRoute], ["email", "inbox", inbox]] as const) {
  test(`an immediate ${trigger} pins the flow model and effort on the queued run`, async () => {
    for (const effort of ["low", null]) {
      const name = `pin-${trigger}-${effort ?? "unset"}`;
      flow(name, `trigger: ${trigger}\nmodel: sonnet\n${effort ? `effort: ${effort}\n` : ""}`);
      const response = await route.POST(new NextRequest(hurl(name, base), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "a@b.test", subject: "hello", text: "deliver this" }),
      }), hctx(name));
      const body = await response.json() as { runId: string };
      assert.equal(response.status, 200, JSON.stringify(body));
      flow(name, `trigger: ${trigger}\nmodel: opus\neffort: high\n`);
      const run = readRun(T, WS, body.runId);
      assert.equal(run?.status, "queued");
      assert.deepEqual([run.modelOverride, run.effortOverride], ["sonnet", effort]);
    }
  });
}

test("a webhook: a run.before hook is not a webhook.before hook (GET stays 405); a refused delivery is 403 and logged", async () => {
  assert.equal((await hookRoute.GET(new NextRequest(hurl("inbound"), { method: "GET" }), hctx("inbound"))).status, 405);
  const before = runs();
  const ok = await hookRoute.POST(new NextRequest(hurl("inbound"), { method: "POST", headers: { "content-type": "application/json" }, body: '{"x":"fine"}' }), hctx("inbound"));
  assert.equal(ok.status, 200);
  assert.equal(runs(), before + 1);
  const no = await hookRoute.POST(new NextRequest(hurl("inbound"), { method: "POST", headers: { "content-type": "application/json" }, body: '{"x":"forbidden"}' }), hctx("inbound"));
  assert.equal(no.status, 403);
  assert.match(((await no.json()) as { error: string }).error, /via webhook by flow-token/);
  assert.equal(readDeliveries(T, WS)[0].outcome, "hook-refused");
  assert.equal(runs(), before + 1);
});

test("an email: refused by its run.before hook, nothing made", async () => {
  const before = runs();
  const no = await inbox.POST(new NextRequest(hurl("mail", "email"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "a@b.test", subject: "forbidden", text: "forbidden" }) }), hctx("mail", "email"));
  assert.equal(no.status, 403);
  assert.match(((await no.json()) as { error: string }).error, /via email/);
  assert.equal(runs(), before);
  assert.equal(readDeliveries(T, WS).find((d) => d.flow === "mail")?.outcome, "hook-refused", "a policy refusal, not a drop");
});

test("A2A: a refused task is PERMISSION_DENIED with the hook's reason, and no task or run is left", async () => {
  const admin = (await createApiKey(T, "admin", undefined, undefined, "admin")).key;
  const minted = await keysRoute.POST(new NextRequest("https://app.example.test/v1/keys", { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ purpose: "a2a", workspace: WS, flows: ["leads"], label: "partner" }) }));
  const mintedBody = (await minted.json()) as { key: string };
  assert.equal(minted.status, 200, JSON.stringify(mintedBody));
  const a2a = mintedBody.key;
  const send = async (text: string, id: string) => {
    const res = await rpcRoute.POST(
      new NextRequest(`https://app.example.test/v1/inbound/${inboundId("a2a", T, WS, "leads")}`, { method: "POST", headers: { authorization: `Bearer ${a2a}`, "content-type": "application/json", "a2a-version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: id, role: "ROLE_USER", parts: [{ text }] }, configuration: { returnImmediately: true } } }) }),
      { params: Promise.resolve({ id: inboundId("a2a", T, WS, "leads") }) },
    );
    return (await res.json()) as { result?: { task?: { id: string } }; error?: { message: string; data?: { reason?: string }[] } };
  };
  const before = runs();
  const no = await send("forbidden", "m-1");
  assert.ok(no.error, JSON.stringify(no));
  assert.match(no.error!.message, /via a2a by a2a-key for flow:leads/);
  assert.equal(no.error!.data?.[0]?.reason, "PERMISSION_DENIED");
  assert.equal(runs(), before);
  const ok = await send("fine", "m-2");
  assert.ok(ok.result?.task?.id, JSON.stringify(ok));
  assert.equal(runs(), before + 1);
});

test("the hook test route runs a run.before hook in the engine with a sample", async () => {
  const res = await hookTest.POST(new NextRequest(`http://localhost/v1/projects/${WS}/hooks/policy/test`, { method: "POST", headers: json(), body: JSON.stringify({ event: { door: "rest", target: { kind: "flow", name: "x" }, caller: { kind: "person" }, task: "forbidden", inputs: [] } }) }), { params: Promise.resolve({ workspace: WS, flow: "policy" }) });
  const body = (await res.json()) as { allow: boolean; refuse?: { reason: string } };
  assert.equal(body.allow, false);
  assert.match(body.refuse!.reason, /no forbidden work via rest/);
});

test("REST: overlap answers first (409 with the live run), no run.before hook asked; a flow whose frontmatter does not parse is refused", async (t) => {
  flow("single", "hooks: [policy]\noverlap: skip\n");
  t.after(() => hook("policy", POLICY));
  const first = await startFlow("single", { task: "fine" });
  assert.equal(first.status, 200);
  hook("policy", `export default () => ({ refuse: "should not be asked" })`);
  const second = await startFlow("single", { task: "fine" });
  assert.equal(second.status, 409, "overlap, not the hook");
  fs.writeFileSync(path.join(ws, "flows", "broken.md"), "---\nname: broken\nhooks: [policy\n---\n\n1. [[writer]] — do it\n");
  hook("policy", POLICY);
  const before = runs();
  const no = await startFlow("broken", { task: "fine" });
  assert.equal(no.status, 403);
  assert.match(((await no.json()) as { error: string }).error, /frontmatter cannot be read/);
  assert.equal(runs(), before);
});

test("a debounced webhook keeps what its webhook.before hook chose, and which hooks were run.before hooks, for the burst", async (t) => {
  fs.mkdirSync(path.join(ws, "hooks", "shape"), { recursive: true });
  fs.writeFileSync(path.join(ws, "hooks", "shape", "hook.md"), "---\non: webhook.before\n---\n");
  fs.writeFileSync(path.join(ws, "hooks", "shape", "run.mjs"), `export default () => ({ start: true, input: "shaped by the hook" })`);
  flow("deb", "trigger: webhook\ndebounce: 2m\nhooks: [shape, policy]\n");
  // What the door hands the trigger gate, which keeps it on the burst (platform trigger-gate mergeBurst).
  const { platform } = await import("../../foldrun-core/src/platform.ts");
  const real = platform.admitTrigger;
  let given: { body?: string; startHooks?: string[]; deliveryRevision?: string } | undefined;
  platform.admitTrigger = async (tn, w, f, opts) => {
    given = opts;
    return { admit: false, reason: "debounced", detail: "held" } as never;
  };
  t.after(() => { platform.admitTrigger = real; });
  const res = await hookRoute.POST(new NextRequest(hurl("deb"), { method: "POST", headers: { "content-type": "application/json" }, body: '{"raw":true}' }), hctx("deb"));
  assert.equal(res.status, 200);
  assert.equal(given?.body, "shaped by the hook", "a burst's run is handed what an immediate start would be");
  assert.deepEqual(given?.startHooks, ["policy"]);
  // The fingerprint of the door this delivery passed is the one the scheduler works out from disk…
  const { webhookDeliveryRevisionNow } = await import("../../foldrun-core/src/delivery-revision.ts");
  const { readFlow } = await import("../../foldrun-core/src/store.ts");
  const now = () => {
    const r = webhookDeliveryRevisionNow(T, WS, ws, path.join(DATA, T, "library"), readFlow(T, WS, "deb")!);
    return "revision" in r ? r.revision : r.unreadable;
  };
  assert.equal(given?.deliveryRevision, now());
  // …and not once the webhook.before hook's code is another (the burst is then dropped at fire).
  fs.writeFileSync(path.join(ws, "hooks", "shape", "run.mjs"), `export default () => ({ start: true, input: "shaped otherwise" })`);
  assert.notEqual(given?.deliveryRevision, now());
});

test("only a flow that debounces gets a door fingerprint; an inbox's is the one the scheduler works out at fire", async (t) => {
  flow("now", "trigger: webhook\n");
  flow("mailheld", "trigger: email\ndebounce: 2m\n");
  const { platform } = await import("../../foldrun-core/src/platform.ts");
  const real = platform.admitTrigger;
  const given: Record<string, { deliveryRevision?: string } | undefined> = {};
  platform.admitTrigger = async (_t, _w, f, opts) => {
    given[f.name] = opts;
    return { admit: false, reason: "debounced", detail: "held" } as never;
  };
  t.after(() => { platform.admitTrigger = real; });
  await hookRoute.POST(new NextRequest(hurl("now"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), hctx("now"));
  assert.ok(given.now, "admitted through the gate");
  assert.equal(given.now?.deliveryRevision, undefined, "no debounce: nothing held, nothing to fingerprint");
  await inbox.POST(new NextRequest(hurl("mailheld", "email"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "a@b.test", subject: "hi", text: "hi" }) }), hctx("mailheld", "email"));
  const { emailDeliveryRevisionNow } = await import("../../foldrun-core/src/delivery-revision.ts");
  const { readFlow } = await import("../../foldrun-core/src/store.ts");
  assert.equal(given.mailheld?.deliveryRevision, emailDeliveryRevisionNow(T, WS, readFlow(T, WS, "mailheld")!));
  assert.equal(typeof (given.mailheld as { arrivedAt?: unknown } | undefined)?.arrivedAt, "number", "when the door received it");
});

test("a door that changed while a delivery was checked: 503 with code door_changed and Retry-After, in the API's error shape, from the webhook and the inbox", async (t) => {
  flow("moved", "trigger: webhook\ndebounce: 2m\n");
  flow("movedmail", "trigger: email\ndebounce: 2m\n");
  const { platform } = await import("../../foldrun-core/src/platform.ts");
  const real = platform.admitTrigger;
  platform.admitTrigger = async () => {
    throw Object.assign(new Error("moved: the flow's door changed while this delivery was checked — send it again"), { status: 503, code: "door_changed" });
  };
  t.after(() => { platform.admitTrigger = real; });
  const { withErrorShape } = await import("../server/error-shape.ts");
  for (const shape of ["legacy", "anthropic"] as const) {
    await withErrorShape(shape, async () => {
      for (const [res, name] of [
        [await hookRoute.POST(new NextRequest(hurl("moved"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), hctx("moved")), "webhook"],
        [await inbox.POST(new NextRequest(hurl("movedmail", "email"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "a@b.test", subject: "s", text: "t" }) }), hctx("movedmail", "email")), "inbox"],
      ] as const) {
        assert.equal(res.status, 503, `${name} ${shape}`);
        assert.equal(res.headers.get("retry-after"), "2", `${name} ${shape}`);
        const body = (await res.json()) as { code?: string; error?: { code?: string; type?: string } };
        if (shape === "legacy") assert.equal(body.code, "door_changed", `${name} legacy: body.code`);
        else assert.equal(body.error?.code, "door_changed", `${name} anthropic: body.error.code`);
      }
    });
  }
});

test("a webhook flow that names run.after or failure.before hooks still takes deliveries: they are the runner's, not the door's (Codex)", async () => {
  hook("ended", "export default () => ({})", "run.after");
  hook("retrygate", "export default () => ({})", "failure.before");
  flow("watched", "trigger: webhook\nhooks: [ended, retrygate]\n");
  const before = runs();
  const ok = await hookRoute.POST(new NextRequest(hurl("watched"), { method: "POST", headers: { "content-type": "application/json" }, body: '{"x":"fine"}' }), hctx("watched"));
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(runs(), before + 1);
  assert.equal((await hookRoute.GET(new NextRequest(hurl("watched"), { method: "GET" }), hctx("watched"))).status, 405);
});
