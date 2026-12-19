import { webhookPath } from "@/lib/webhook";
// webhook.before hooks at the webhook route (core door.ts): the customer's code at
// the door answers before any run — a GET URL check, a refusal, the reply a
// sender expects, a run — and anything wrong with it refuses.
//
//   node --import ./tests/register.mjs --test tests/hook-door.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-hook-door-"));
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
delete process.env.FOLDRUN_TRUST_PROXY;
const { NextRequest } = await import("next/server");
const { POST, GET } = await import("../app/v1/inbound/[id]/route.ts");
const { readDeliveries } = await import("../../foldrun-core/src/webhook.ts");
const { listRuns } = await import("../../foldrun-core/src/store.ts");
const { setSecret, setSecretSites } = await import("../../foldrun-core/src/secrets.ts");

const WS = "door";
const dir = path.join(process.env.FOLDRUN_DATA!, "acme/workspaces", WS);
fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
fs.mkdirSync(path.join(dir, "agents/a"), { recursive: true });
fs.writeFileSync(path.join(dir, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(dir, "agents/a/agent.md"), "---\nname: a\n---\n\nDo it.\n");

function hook(name: string, code: string, front = "") {
  fs.mkdirSync(path.join(dir, "hooks", name), { recursive: true });
  fs.writeFileSync(path.join(dir, "hooks", name, "hook.md"), `---\non: webhook.before\n${front}---\n`);
  fs.writeFileSync(path.join(dir, "hooks", name, "run.mjs"), code);
}
function flow(name: string, hooks: string[] | null) {
  fs.writeFileSync(path.join(dir, "flows", `${name}.md`), `---\ntrigger: webhook\n${hooks ? `hooks: [${hooks.join(", ")}]\n` : ""}---\n\n1. [[a]] — handle it\n`);
}
const ctx = (f: string) => ({ params: Promise.resolve({ id: webhookPath("acme", WS, f).split("/").pop()! }) });
const url = (f: string, q = "") => `http://x${webhookPath("acme", WS, f)}${q.replace(/^&/, "?")}`;
const post = (f: string, body = "{}", headers: Record<string, string> = { "content-type": "application/json" }) =>
  POST(new NextRequest(url(f), { method: "POST", headers, body }), ctx(f));
const get = (f: string, q: string) => GET(new NextRequest(url(f, q), { method: "GET" }), ctx(f));
const last = () => readDeliveries("acme", WS)[0];

hook("echo", `export default (req) => req.method === "GET"
  ? (req.query["hub.verify_token"] === req.secrets.VERIFY ? { respond: { body: req.query["hub.challenge"] } } : { refuse: "wrong", status: 403 })
  : { start: true, respond: { headers: { "content-type": "text/xml" }, body: "<Response/>" } }`, "secrets: [VERIFY]\n");
hook("deny", `export default () => ({ refuse: "bad signature", status: 403 })`);
hook("boom", `export default () => { throw new Error("nope") }`);
hook("bound", `export default () => ({ start: true })`, "secrets: [BOUND]\n");
setSecret("acme", "VERIFY", "v-123", WS);
setSecret("acme", "BOUND", "b", WS);
setSecretSites("acme", "BOUND", ["api.example.com"], WS);
hook("accel", `export default () => ({ start: true, respond: { headers: { "x-accel-redirect": "/internal/secret" }, body: "x" } })`);
hook("leak", `export default (req) => { throw new Error("key is " + req.secrets.VERIFY) }`, "secrets: [VERIFY]\n");
fs.writeFileSync(path.join(dir, "flows/signed.md"), "---\ntrigger: webhook\nsignature: hmac\nsigning_secret: VERIFY\nhooks: [echo]\n---\n\n1. [[a]] — handle it\n");
flow("accel", ["accel"]);
flow("leak", ["leak"]);
flow("plain", null);
flow("check", ["echo"]);
flow("deny", ["deny"]);
flow("boom", ["boom"]);
flow("bound", ["bound"]);
flow("missing", ["no-such-hook"]);

test("a GET without webhook.before hooks is refused; with one, the hook answers the challenge and starts nothing", async () => {
  assert.equal((await get("plain", "&hub.challenge=x")).status, 405);
  const ok = await get("check", "&hub.verify_token=v-123&hub.challenge=chal-42");
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "chal-42");
  assert.equal(ok.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.equal(last().outcome, "answered");
  assert.equal((await get("check", "&hub.verify_token=wrong&hub.challenge=x")).status, 403);
  assert.equal(listRuns("acme", WS).length, 0);
});

test("respond and start: the sender hears the hook's reply and a run starts", async () => {
  const r = await post("check");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "text/xml");
  assert.equal(await r.text(), "<Response/>");
  assert.equal(last().outcome, "accepted");
  assert.equal(listRuns("acme", WS).length, 1);
});

test("a refusal is the hook's status and reason; a throw, a missing hook and a bound secret refuse with 500", async () => {
  const d = await post("deny");
  assert.equal(d.status, 403);
  assert.equal(last().outcome, "hook-refused");
  for (const f of ["boom", "missing", "bound"]) {
    const r = await post(f);
    assert.equal(r.status, 500, f);
    const body = await r.text();
    assert.doesNotMatch(body, /nope|api\.example\.com/, "the detail stays in the log, not the sender's answer");
    assert.equal(last().outcome, "error", f);
  }
  assert.match(last().detail ?? "", /bound to api\.example\.com/);
  assert.equal(listRuns("acme", WS).length, 1, "none of these started a run");
});

test("review fixes: a proxy header is refused before any run; a GET on a signed flow reaches its hook; a big body is 413; a thrown secret never reaches the log", async () => {
  const before = listRuns("acme", WS).length;
  const a = await post("accel");
  assert.equal(a.status, 500);
  assert.equal(a.headers.get("x-accel-redirect"), null);
  assert.equal(listRuns("acme", WS).length, before, "the bad reply is caught before the run starts");
  const g = await get("signed", "&hub.verify_token=v-123&hub.challenge=c-1");
  assert.equal(g.status, 200);
  assert.equal(await g.text(), "c-1");
  const big = await post("check", "x".repeat(5 * 1024 * 1024 + 1), { "content-type": "text/plain" });
  assert.equal(big.status, 413);
  assert.equal((await post("leak")).status, 500);
  assert.doesNotMatch(JSON.stringify(readDeliveries("acme", WS)), /v-123/);
  assert.match(last().detail ?? "", /\[secret\]/);
});

test("a sender can POST its saved URL after a rotated webhook flow is renamed", async () => {
  const { rotateWebhook } = await import("@/lib/webhook");
  const { renameWorkspaceFile } = await import("@/lib/store");
  flow("before", null);
  rotateWebhook("acme", WS, "before");
  const address = url("before");
  const params = ctx("before");
  renameWorkspaceFile("acme", WS, "flows/before.md", "flows/after.md");
  assert.equal(url("after"), address);
  const res = await POST(new NextRequest(address, { method: "POST", body: "{}" }), params);
  assert.ok(res.ok, await res.text());
  assert.equal(last().flow, "after");
  assert.ok(listRuns("acme", WS).some((r) => r.flow === "after"));
});
