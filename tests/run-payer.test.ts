// FOL-595 slice 1: a run names the member who pays (their user id), fixed
// when it is admitted. A signed-in person pays for what they start; so does
// a person through their own `foldrun login` key (koder's cloud jobs use the
// agent route); any other key starts unattributed work (no payer). A re-run
// is paid by whoever asks for it, never the source run's payer.
//
//   node --import ./tests/register.mjs --test tests/run-payer.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-run-payer-"));
process.env.FOLDRUN_DATA = DATA;
for (const k of ["FOLDRUN_DATABASE_URL", "FOLDRUN_DATABASE_PASSWORD", "FOLDRUN_TEST_DATABASE_URL", "FOLDRUN_REDIS_URL", "FOLDRUN_BILLING"]) delete process.env[k];
delete process.env.FOLDRUN_DEV_NO_AUTH;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";

const { createApiKey } = await import("../server/auth.ts");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { readRun, writeRun } = await import("@/lib/store");
type Handler<P> = (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>;
const flowRun = (await import("../app/v1/projects/[workspace]/flows/[flow]/run/route.ts")) as unknown as { POST: Handler<{ workspace: string; flow: string }> };
const agentRun = (await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts")) as unknown as { POST: Handler<{ workspace: string; agent: string }> };
const rerun = (await import("../app/v1/projects/[workspace]/runs/[runId]/rerun/route.ts")) as unknown as { POST: Handler<{ workspace: string; runId: string }> };

const PW = "a long and unusual passphrase 42!";
const TENANT = "payco";
const WS = "desk";
// The people first: an account folder already there reads as a taken name.
const owner = await createUser("owner@payco.test", PW, TENANT, { request: "free" });
const editor = await createUser("editor@payco.test", PW, TENANT, { joining: true, role: "editor" });
const ws = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows/nightly.md"), "---\nname: nightly\noverlap: queue\n---\n\n1. [[writer]] — draft it\n");

const cookie = `${SESSION_COOKIE}=${(await mintSession(owner)).value}`;
const cli = (await createApiKey(TENANT, "cli · laptop", editor.email, undefined, "editor", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) })).key;
const manual = (await createApiKey(TENANT, "ci", owner.email, undefined, "admin", null)).key;
// A foldrun login key whose maker is not a member here: nobody's.
const stranger = (await createApiKey(TENANT, "cli · gone", "gone@payco.test", undefined, "editor", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) })).key;

type Who = { key?: string; cookie?: string };
const req = (who: Who, p: string, body: unknown) =>
  new NextRequest(`http://localhost:3900${p}`, {
    method: "POST",
    headers: {
      ...(who.key ? { authorization: `Bearer ${who.key}` } : {}),
      ...(who.cookie ? { cookie: who.cookie } : {}),
      origin: "http://localhost:3900",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

async function startFlow(who: Who, body: Record<string, unknown> = { task: "go", test: true }) {
  const res = await flowRun.POST(req(who, `/v1/projects/${WS}/flows/nightly/run`, body), { params: Promise.resolve({ workspace: WS, flow: "nightly" }) });
  assert.equal(res.status, 200, await res.clone().text());
  return readRun(TENANT, WS, (await res.json()).runId)!;
}
async function startAgent(who: Who) {
  const res = await agentRun.POST(req(who, `/v1/projects/${WS}/agents/writer/run`, { task: "go", test: true }), { params: Promise.resolve({ workspace: WS, agent: "writer" }) });
  assert.equal(res.status, 200, await res.clone().text());
  return readRun(TENANT, WS, (await res.json()).runId)!;
}

test("a flow run started by a signed-in person, or their own foldrun login key, names them; another key names nobody", async () => {
  assert.equal((await startFlow({ cookie })).payer, owner.id);
  assert.equal((await startFlow({ key: cli })).payer, editor.id);
  assert.equal((await startFlow({ key: manual })).payer, undefined);
  assert.equal((await startFlow({ key: stranger })).payer, undefined, "its maker is no member here");
  assert.equal((await startFlow({ cookie }, { from: 1, test: true })).payer, owner.id, "from a step: the same rule");
});

for (const kind of ["webhook", "email"] as const) {
  test(`an immediate ${kind} run records the login key’s starter and payer`, async () => {
    const inbound = await import("../app/v1/inbound/[id]/route.ts");
    const { webhookPath } = await import("@/lib/webhook");
    fs.writeFileSync(path.join(ws, "flows", kind + ".md"), `---\ntrigger: ${kind}\noverlap: queue\n---\n\n1. [[writer]] — draft it\n`);
    const url = webhookPath(TENANT, WS, kind, kind);
    for (const key of [cli, undefined]) {
      // Next hands a route a wrapped request: copying it whole answered every keyed delivery with a 500 (dev, 26 Dec 2026).
      const given = req({ key }, url, { text: "hello" });
      const wrapped = new Proxy(given, { get: (r, k) => { const v = Reflect.get(r, k, r); return typeof v === "function" ? v.bind(r) : v; } });
      const res = await inbound.POST(wrapped, { params: Promise.resolve({ id: path.basename(url) }) });
      assert.equal(res.status, 200, await res.clone().text());
      const run = readRun(TENANT, WS, (await res.json()).runId)!;
      assert.equal(run.startedBy ?? null, key ? editor.email : null);
      assert.equal(run.payer, key ? editor.id : undefined);
    }
  });
}

test("an agent run (koder's cloud jobs) names the person behind a session or a foldrun login key; another key names nobody", async () => {
  assert.equal((await startAgent({ cookie })).payer, owner.id);
  assert.equal((await startAgent({ key: cli })).payer, editor.id);
  assert.equal((await startAgent({ key: manual })).payer, undefined);
});

test("a re-run is paid by whoever asks for it, not the source run's payer", async () => {
  const source = await startFlow({ cookie });
  source.status = "failed";
  source.finishedAt = new Date().toISOString();
  source.steps[0]!.status = "failed";
  writeRun(TENANT, WS, source);
  const again = async (who: Who) => {
    const res = await rerun.POST(req(who, `/v1/projects/${WS}/runs/${source.id}/rerun`, { step: 1 }), { params: Promise.resolve({ workspace: WS, runId: source.id }) });
    assert.equal(res.status, 200, await res.clone().text());
    return readRun(TENANT, WS, (await res.json()).runId)!;
  };
  assert.equal((await again({ key: cli })).payer, editor.id);
  assert.equal((await again({ key: manual })).payer, undefined, "not the owner who started the source");
});

test("the payer is best effort: a person lookup that fails starts the run unattributed, never refuses it", async () => {
  const users = path.join(DATA, "users.json");
  const saved = fs.readFileSync(users, "utf8");
  (await import("@/platform/member-payer.ts")).resetPayerCacheForTests();
  fs.writeFileSync(users, "{ not json");
  try {
    assert.equal((await startFlow({ key: cli })).payer, undefined);
    assert.equal((await startAgent({ key: cli })).payer, undefined);
  } finally {
    fs.writeFileSync(users, saved);
    (await import("@/platform/member-payer.ts")).resetPayerCacheForTests();
  }
});

test("no run response shows the payer: the run detail, and the record text the stream sends, to an owner or a viewer", async () => {
  const runRoute = (await import("../app/v1/projects/[workspace]/runs/[runId]/route.ts")) as unknown as { GET: Handler<{ workspace: string; runId: string }> };
  const { runTextFor } = await import("../server/run-links.ts");
  const run = await startFlow({ key: cli });
  assert.equal(run.payer, editor.id, "kept on the record");
  const viewerKey = (await createApiKey(TENANT, "view", owner.email, undefined, "viewer", null)).key;
  for (const who of [{ cookie }, { key: viewerKey }]) {
    const res = await runRoute.GET(
      new NextRequest(`http://localhost:3900/v1/projects/${WS}/runs/${run.id}`, { headers: { ...(who.key ? { authorization: `Bearer ${who.key}` } : {}), ...(who.cookie ? { cookie: who.cookie } : {}) } }),
      { params: Promise.resolve({ workspace: WS, runId: run.id }) },
    );
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.equal(body.id, run.id);
    assert.equal("payer" in body, false);
  }
  const text = fs.readFileSync(path.join(ws, "runs", `${run.id}.json`), "utf8");
  assert.ok(text.includes(editor.id));
  for (const role of ["viewer", "admin"] as const) {
    const shown = runTextFor(text, { role });
    assert.equal("payer" in JSON.parse(shown), false);
    assert.equal(shown.includes(editor.id), false);
  }
});

test("a foldrun login key's payer is one targeted membership read (not cliLoginPerson's walk of the account's keys), and keeps its rules", async () => {
  const { payerOf } = await import("../server/api.ts");
  const { resetPayerCacheForTests } = await import("@/platform/member-payer.ts");
  resetPayerCacheForTests();
  const at = new Date().toISOString();
  // A key id the key list does not hold: cliLoginPerson would answer none.
  const actor = (over: Record<string, unknown> = {}) => ({ kind: "key" as const, id: `k-${Math.random()}`, name: editor.email, role: "editor" as const, workspaces: null, origin: "cli-login" as const, keyCreatedAt: at, ...over });
  assert.equal(await payerOf(TENANT, actor()), editor.id);
  assert.equal(await payerOf(TENANT, actor({ name: "gone@payco.test" })), null, "not a member");
  assert.equal(await payerOf(TENANT, actor({ keyCreatedAt: "2000-01-01T00:00:00.000Z" })), null, "older than the stay");
  assert.equal(await payerOf(TENANT, actor({ origin: undefined })), null, "not a foldrun login key");
  assert.equal(await payerOf(TENANT, actor({ mcp: { grant: "g", client: "c", readOnly: false } })), null, "an AI app's connection");
});

test("the account export's ledger names no payer", async () => {
  const { append } = await import("@/platform/ledger");
  await append(TENANT, { t: new Date().toISOString(), kind: "run", usd: -0.1, runId: "run-exported", key: "run:run-exported", workspace: WS, payer: "u_export_secret" });
  const exp = (await import("../app/v1/organization/export/route.ts")) as unknown as { GET: (req: NextRequest) => Promise<Response> };
  const res = await exp.GET(new NextRequest("http://localhost:3900/v1/organization/export", { headers: { cookie } }));
  assert.equal(res.status, 200, await res.clone().text());
  const text = await res.text();
  assert.ok(text.includes("run-exported"));
  assert.equal(text.includes("u_export_secret"), false);
});
