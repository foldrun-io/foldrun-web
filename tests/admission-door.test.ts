// Admission at the door (FOL-477): the routes that start work take a permit
// per account, answer 429 or 503 with Retry-After when there is none, and the
// calls that must always go through never ask for one.
//
// A permit is held here the way a deploy in flight holds it, by taking it
// from the platform directly; the request that follows is the one turned away.
//
//   node --import ./tests/register.mjs --test tests/admission-door.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-admission-door-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_API_RATE_LIMIT = "off";
for (const k of ["DEPLOY", "RUN_START", "UPLOAD", "INSTALL_CAP", "RETRY_AFTER"]) delete process.env[`FOLDRUN_ADMISSION_${k}`];
process.env.FOLDRUN_ADMISSION_DEPLOY = "2";
process.env.FOLDRUN_ADMISSION_RUN_START = "2";
process.env.FOLDRUN_ADMISSION_UPLOAD = "1";
process.env.FOLDRUN_ADMISSION_RETRY_AFTER = "4";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
const { admit, resetLocalAdmission } = await import("@/platform/admission");
type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: InstanceType<typeof NextRequest>, ctx: Ctx) => Promise<Response>;
const deploy = (await import("../app/v1/workspaces/[workspace]/deploy/route.ts")) as unknown as { POST: Handler };
const flowRun = (await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts")) as unknown as { POST: Handler };
const agentRun = (await import("../app/v1/workspaces/[workspace]/agents/[agent]/run/route.ts")) as unknown as { POST: Handler };
const rerun = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/rerun/route.ts")) as unknown as { POST: Handler };
const storage = (await import("../app/v1/workspaces/[workspace]/storage/route.ts")) as unknown as { PUT: Handler };
const answer = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/answer/route.ts")) as unknown as { POST: Handler };
const stop = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/stop/route.ts")) as unknown as { POST: Handler };

const { key: noisy } = await createApiKey("noisy-co", "admin", "owner@noisy.test", undefined, "admin");
const { key: quiet } = await createApiKey("quiet-co", "admin", "owner@quiet.test", undefined, "admin");
for (const t of ["noisy-co", "quiet-co"]) {
  fs.mkdirSync(path.join(DATA, t, "workspaces", "ws"), { recursive: true });
  fs.writeFileSync(path.join(DATA, t, "workspaces", "ws", "AGENTS.md"), "---\nname: ws\n---\n");
}

const call = (url: string, key: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
const ctx = (params: Record<string, string>): Ctx => ({ params: Promise.resolve(params) });
const ws = ctx({ workspace: "ws" });

async function fill(door: "deploy" | "run_start" | "upload", tenant: string, n: number) {
  const held: Awaited<ReturnType<typeof admit>>[] = [];
  for (let i = 0; i < n; i++) held.push(await admit(door, tenant));
  return () => Promise.all(held.map((p) => p.release()));
}

test("a deploy past the account's limit is 429 with Retry-After and a body that says so", async () => {
  resetLocalAdmission();
  const free = await fill("deploy", "noisy-co", 2);
  const r = await deploy.POST(call("/v1/workspaces/ws/deploy", noisy, "POST", { files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n" }] }), ws);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("retry-after"), "4");
  const body = await r.json();
  assert.equal(body.code, "busy_account");
  assert.equal(body.retry_after, 4);
  assert.match(body.error, /nothing was started/);
  await free();
});

test("one account's burst does not starve another account", async () => {
  resetLocalAdmission();
  const free = await fill("deploy", "noisy-co", 2);
  const burst = await Promise.all(Array.from({ length: 10 }, () => deploy.POST(call("/v1/workspaces/ws/deploy", noisy, "POST", { files: [] }), ws)));
  assert.deepEqual([...new Set(burst.map((r) => r.status))], [429]);
  // The quiet account's deploy gets past the door: whatever the deploy then
  // says about its files, it is not 429 or 503.
  const r = await deploy.POST(call("/v1/workspaces/ws/deploy", quiet, "POST", { files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n" }] }), ws);
  assert.ok(r.status !== 429 && r.status !== 503, `quiet account was turned away: ${r.status}`);
  await free();
});

test("a run start, a rerun, an agent run and an upload each take the door too", async () => {
  resetLocalAdmission();
  const starts = await fill("run_start", "noisy-co", 2);
  const flow = await flowRun.POST(call("/v1/workspaces/ws/flows/f/run", noisy, "POST", {}), ctx({ workspace: "ws", flow: "f" }));
  const agent = await agentRun.POST(call("/v1/workspaces/ws/agents/a/run", noisy, "POST", { task: "x" }), ctx({ workspace: "ws", agent: "a" }));
  const again = await rerun.POST(call("/v1/workspaces/ws/runs/r1/rerun", noisy, "POST", { step: 1 }), ctx({ workspace: "ws", runId: "r1" }));
  for (const r of [flow, agent, again]) {
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "4");
  }
  const uploads = await fill("upload", "noisy-co", 1);
  const put = await storage.PUT(call("/v1/workspaces/ws/storage?path=a.txt", noisy, "PUT", "bytes"), ws);
  assert.equal(put.status, 429);
  await Promise.all([starts(), uploads()]);
});

test("the install's cap is a 503 with Retry-After, for an account with room of its own", async () => {
  resetLocalAdmission();
  process.env.FOLDRUN_ADMISSION_INSTALL_CAP = "2";
  try {
    const free = await fill("deploy", "noisy-co", 2);
    const r = await deploy.POST(call("/v1/workspaces/ws/deploy", quiet, "POST", { files: [] }), ws);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "4");
    assert.equal((await r.json()).code, "busy_install");
    await free();
  } finally {
    delete process.env.FOLDRUN_ADMISSION_INSTALL_CAP;
  }
});

test("answers and stops are never turned away, however full the house", async () => {
  resetLocalAdmission();
  process.env.FOLDRUN_ADMISSION_INSTALL_CAP = "2";
  try {
    const free = await fill("deploy", "noisy-co", 2);
    const a = await answer.POST(call("/v1/workspaces/ws/runs/nope/answer", noisy, "POST", { answer: "yes" }), ctx({ workspace: "ws", runId: "nope" }));
    const s = await stop.POST(call("/v1/workspaces/ws/runs/nope/stop", noisy, "POST", {}), ctx({ workspace: "ws", runId: "nope" }));
    for (const r of [a, s]) assert.ok(r.status !== 429 && r.status !== 503, `a reserved call was turned away: ${r.status}`);
    await free();
  } finally {
    delete process.env.FOLDRUN_ADMISSION_INSTALL_CAP;
  }
});

test("the permit goes back after a request, so the next one gets in", async () => {
  resetLocalAdmission();
  for (let i = 0; i < 6; i++) {
    const r = await deploy.POST(call("/v1/workspaces/ws/deploy", noisy, "POST", { files: [] }), ws);
    assert.ok(r.status !== 429, `deploy ${i} was turned away though none was in flight`);
  }
});
