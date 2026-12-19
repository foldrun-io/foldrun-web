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
const deploy = (await import("../app/v1/projects/[workspace]/deploy/route.ts")) as unknown as { POST: Handler };
const flowRun = (await import("../app/v1/projects/[workspace]/flows/[flow]/run/route.ts")) as unknown as { POST: Handler };
const agentRun = (await import("../app/v1/projects/[workspace]/agents/[agent]/run/route.ts")) as unknown as { POST: Handler };
const rerun = (await import("../app/v1/projects/[workspace]/runs/[runId]/rerun/route.ts")) as unknown as { POST: Handler };
const storage = (await import("../app/v1/projects/[workspace]/storage/route.ts")) as unknown as { PUT: Handler };
const answer = (await import("../app/v1/projects/[workspace]/runs/[runId]/answer/route.ts")) as unknown as { POST: Handler };
const stop = (await import("../app/v1/projects/[workspace]/runs/[runId]/stop/route.ts")) as unknown as { POST: Handler };

const { key: noisy } = await createApiKey("noisy-co", "admin", "owner@noisy.test", undefined, "admin");
const { key: quiet } = await createApiKey("quiet-co", "admin", "owner@quiet.test", undefined, "admin");
for (const t of ["noisy-co", "quiet-co"]) {
  fs.mkdirSync(path.join(DATA, t, "workspaces", "ws"), { recursive: true });
  fs.writeFileSync(path.join(DATA, t, "workspaces", "ws", "AGENTS.md"), "---\nname: ws\n---\n");
  // A flow that is there: a start of one that is not is a 404 before the door.
  fs.mkdirSync(path.join(DATA, t, "workspaces", "ws", "flows"), { recursive: true });
  fs.writeFileSync(path.join(DATA, t, "workspaces", "ws", "flows", "f.md"), "---\nname: f\n---\n\n1. [[a]] — Do it.\n");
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
  const r = await deploy.POST(call("/v1/projects/ws/deploy", noisy, "POST", { files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n" }] }), ws);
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
  const burst = await Promise.all(Array.from({ length: 10 }, () => deploy.POST(call("/v1/projects/ws/deploy", noisy, "POST", { files: [] }), ws)));
  assert.deepEqual([...new Set(burst.map((r) => r.status))], [429]);
  // The quiet account's deploy gets past the door: whatever the deploy then
  // says about its files, it is not 429 or 503.
  const r = await deploy.POST(call("/v1/projects/ws/deploy", quiet, "POST", { files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n" }] }), ws);
  assert.ok(r.status !== 429 && r.status !== 503, `quiet account was turned away: ${r.status}`);
  await free();
});

test("a run start, a rerun, an agent run and an upload each take the door too", async () => {
  resetLocalAdmission();
  const starts = await fill("run_start", "noisy-co", 2);
  const flow = await flowRun.POST(call("/v1/projects/ws/flows/f/run", noisy, "POST", {}), ctx({ workspace: "ws", flow: "f" }));
  const agent = await agentRun.POST(call("/v1/projects/ws/agents/a/run", noisy, "POST", { task: "x" }), ctx({ workspace: "ws", agent: "a" }));
  const again = await rerun.POST(call("/v1/projects/ws/runs/r1/rerun", noisy, "POST", { step: 1 }), ctx({ workspace: "ws", runId: "r1" }));
  for (const r of [flow, agent, again]) {
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "4");
  }
  const uploads = await fill("upload", "noisy-co", 1);
  const put = await storage.PUT(call("/v1/projects/ws/storage?path=a.txt", noisy, "PUT", "bytes"), ws);
  assert.equal(put.status, 429);
  await Promise.all([starts(), uploads()]);
});

test("the install's cap is a 503 with Retry-After, for an account with room of its own", async () => {
  resetLocalAdmission();
  process.env.FOLDRUN_ADMISSION_INSTALL_CAP = "2";
  try {
    const free = await fill("deploy", "noisy-co", 2);
    const r = await deploy.POST(call("/v1/projects/ws/deploy", quiet, "POST", { files: [] }), ws);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "4");
    assert.equal((await r.json()).code, "busy_install");
    await free();
  } finally {
    delete process.env.FOLDRUN_ADMISSION_INSTALL_CAP;
  }
});

test("the permit goes back after a request, so the next one gets in", async () => {
  resetLocalAdmission();
  for (let i = 0; i < 6; i++) {
    const r = await deploy.POST(call("/v1/projects/ws/deploy", noisy, "POST", { files: [] }), ws);
    assert.ok(r.status !== 429, `deploy ${i} was turned away though none was in flight`);
  }
});

// ---- Codex post-merge review of FOL-477 (9 Dec 2026): each finding proved here first.

const hooks = (await import("../app/v1/inbound/[id]/route.ts")) as unknown as { POST: Handler };
const inbound = (await import("../app/v1/inbound/[id]/route.ts")) as unknown as { POST: Handler };
const workspaces = (await import("../app/v1/projects/route.ts")) as unknown as { POST: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
const restoreRoute = (await import("../app/v1/projects/[workspace]/restore/route.ts")) as unknown as { POST: Handler };
const historyRoute = (await import("../app/v1/projects/[workspace]/history/route.ts")) as unknown as { GET: Handler };
const snapshots = (await import("../app/v1/projects/[workspace]/snapshots/route.ts")) as unknown as { POST: Handler };
const importRoute = (await import("../app/v1/projects/[workspace]/import/route.ts")) as unknown as { POST: Handler };
const extractRoute = (await import("../app/v1/extract/route.ts")) as unknown as { POST: (req: InstanceType<typeof NextRequest>) => Promise<Response> };
const evalRun = (await import("../app/v1/projects/[workspace]/evals/[evalName]/run/route.ts")) as unknown as { POST: Handler };
const { webhookPath } = await import("@/lib/webhook");
const { listRunSummaries, writeRun } = await import("@/lib/store");
const { deployWorkspace } = await import("@/lib/deploy");
const { postQuestion } = await import("@/platform/operator-store");
const { packSnapshot } = await import("@/lib/snapshot-archive");
const { resetIdempotencyMemory } = await import("../server/idempotency.ts");

const DESK = path.join(DATA, "noisy-co", "workspaces", "desk");
fs.mkdirSync(path.join(DESK, "agents", "writer"), { recursive: true });
fs.mkdirSync(path.join(DESK, "flows"), { recursive: true });
fs.mkdirSync(path.join(DESK, "evals"), { recursive: true });
fs.writeFileSync(path.join(DESK, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(DESK, "agents", "writer", "agent.md"), "---\nname: writer\n---\n\nWrite.\n");
fs.writeFileSync(path.join(DESK, "flows", "hook.md"), "---\nname: hook\ntrigger: webhook\n---\n\n1. [[writer]] — Read the delivery.\n");
fs.writeFileSync(path.join(DESK, "flows", "mail.md"), "---\nname: mail\ntrigger: email\n---\n\n1. [[writer]] — Read the mail.\n");
fs.writeFileSync(path.join(DESK, "flows", "plain.md"), "---\nname: plain\n---\n\n1. [[writer]] — Write.\n");
fs.writeFileSync(path.join(DESK, "evals", "q.md"), "---\nname: q\nagent: nobody-here\n---\n\n## says hi\ntask: Say hi.\nexpect:\n  - contains: hi\n");
const desk = ctx({ workspace: "desk" });
const runsOf = (flow: string) => listRunSummaries("noisy-co", "desk").filter((r) => r.flow === flow).length;

test("Codex #1: a busy_account 429 is never kept for an Idempotency-Key's replay — the retry is asked again", async () => {
  resetLocalAdmission();
  resetIdempotencyMemory();
  const keyed = () => {
    const r = call("/v1/projects/ws/deploy", noisy, "POST", { files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n" }] });
    r.headers.set("idempotency-key", "deploy-once-1");
    return r;
  };
  const free = await fill("deploy", "noisy-co", 2);
  assert.equal((await deploy.POST(keyed(), ws)).status, 429);
  await free();
  const again = await deploy.POST(keyed(), ws);
  assert.notEqual(again.headers.get("idempotent-replayed"), "true", "the refusal was replayed from the key");
  assert.notEqual(again.status, 429, "a permit is free now, and the retry was still turned away");
});

test("Codex #2: POST /v1/projects over an existing workspace is a deploy, and takes the deploy's door", async () => {
  resetLocalAdmission();
  const free = await fill("deploy", "noisy-co", 2);
  const r = await workspaces.POST(call("/v1/projects", noisy, "POST", { name: "ws", files: [{ path: "AGENTS.md", content: "---\nname: ws\n---\n\nreplaced\n" }] }));
  await free();
  assert.equal(r.status, 429, `replaced the workspace's files past the door: ${r.status}`);
  assert.doesNotMatch(fs.readFileSync(path.join(DATA, "noisy-co", "workspaces", "ws", "AGENTS.md"), "utf8"), /replaced/);
});

test("Codex #2: a restore is a deploy of an older tree, and takes the deploy's door", async () => {
  resetLocalAdmission();
  const hist = ctx({ workspace: "hist" });
  const files = (body: string) => [{ path: "AGENTS.md", content: "---\nname: hist\n---\n" }, { path: "agents/writer/agent.md", content: `---\nname: writer\n---\n\n${body}\n` }];
  assert.ok(deployWorkspace("noisy-co", "hist", files("one"), { by: "a@noisy.test", message: "v1", keepUntracked: true }).applied);
  assert.ok(deployWorkspace("noisy-co", "hist", files("two"), { by: "a@noisy.test", message: "v2", keepUntracked: true }).applied);
  const listed = (await (await historyRoute.GET(call("/v1/projects/hist/history", noisy, "GET"), hist)).json()) as { revisions: { id: string; message: string }[] };
  const v1 = listed.revisions.find((r) => r.message === "v1");
  assert.ok(v1, JSON.stringify(listed));
  const free = await fill("deploy", "noisy-co", 2);
  const r = await restoreRoute.POST(call("/v1/projects/hist/restore", noisy, "POST", { to: v1.id, confirm: "hist" }), hist);
  await free();
  assert.equal(r.status, 429, `restored past the door: ${r.status} ${await r.clone().text()}`);
  assert.match(fs.readFileSync(path.join(DATA, "noisy-co", "workspaces", "hist", "agents", "writer", "agent.md"), "utf8"), /two/);
});

test("Codex #3: a webhook delivery takes the run-start door; nothing is queued while it is full", async () => {
  resetLocalAdmission();
  const before = runsOf("hook");
  const free = await fill("run_start", "noisy-co", 2);
  const r = await hooks.POST(
    new NextRequest(`http://localhost${webhookPath("noisy-co", "desk", "hook", "webhook")}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{\"x\":1}" }),
    ctx({ id: webhookPath("noisy-co", "desk", "hook", "webhook").split("/").pop()! }),
  );
  await free();
  assert.equal(runsOf("hook"), before, "a run was queued past a full door");
  assert.ok(r.status === 429 || r.status === 503, `the sender was not told to come back: ${r.status}`);
  assert.ok(r.headers.get("retry-after"));
});

test("Codex #3: an inbound email takes the run-start door; nothing is queued while it is full", async () => {
  resetLocalAdmission();
  const before = runsOf("mail");
  const free = await fill("run_start", "noisy-co", 2);
  const r = await inbound.POST(
    new NextRequest(`http://localhost${webhookPath("noisy-co", "desk", "mail", "email")}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "a@b.test", to: "c@d.test", subject: "hi", text: "hello" }) }),
    ctx({ id: webhookPath("noisy-co", "desk", "mail", "email").split("/").pop()! }),
  );
  await free();
  assert.equal(runsOf("mail"), before, "a run was queued past a full door");
  assert.ok(r.status === 429 || r.status === 503, `the sender was not told to come back: ${r.status}`);
  assert.ok(r.headers.get("retry-after"));
});

test("Codex #3: starting a case-based eval takes the run-start door", async () => {
  resetLocalAdmission();
  const free = await fill("run_start", "noisy-co", 2);
  const r = await evalRun.POST(call("/v1/projects/desk/evals/q/run", noisy, "POST", {}), ctx({ workspace: "desk", evalName: "q" }));
  await free();
  assert.equal(r.status, 429, `the eval ran past the door: ${r.status}`);
});

test("Codex #4: a snapshot push and a raw /v1/extract upload take the upload door", async () => {
  resetLocalAdmission();
  const free = await fill("upload", "noisy-co", 1);
  const archive = packSnapshot([{ path: "a.txt", mode: 0o644, content: Buffer.from("hi\n") }]).archive;
  const snap = await snapshots.POST(
    new NextRequest("http://localhost/v1/projects/desk/snapshots", { method: "POST", headers: { authorization: `Bearer ${noisy}`, "content-type": "application/gzip", "content-length": String(archive.length) }, body: archive as Uint8Array<ArrayBuffer> }),
    desk,
  );
  // The parser answers, so a job that starts is seen to start (tests/extract-routes.test.ts).
  process.env.FOLDRUN_EXTRACT_URL = "http://extract:8090";
  const extract = await import("@/platform/extract");
  extract.setExtractPricesForTests(() => null);
  let parsed = 0;
  extract.setExtractFetchForTests(async () => {
    parsed++;
    return new Response(JSON.stringify({ kind: "text", format: "txt", text: "plain", engine: "text", needs_speech: false, truncated: false, warnings: [] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const file = Buffer.from("plain text to read");
  const ext = await extractRoute.POST(
    new NextRequest("http://localhost/v1/extract?name=a.txt", { method: "POST", headers: { authorization: `Bearer ${noisy}`, "content-type": "application/octet-stream", "content-length": String(file.length) }, body: file }),
  );
  await free();
  assert.equal(ext.status, 429, `the extract started past the door: ${ext.status} ${await ext.clone().text()}`);
  assert.equal(parsed, 0, "the file was sent to the parser past the door");
  assert.equal(snap.status, 429, `the snapshot was saved past the door: ${snap.status}`);
});

test("Codex #5: a keyed import or deploy is turned away before its body is read", async () => {
  resetLocalAdmission();
  resetIdempotencyMemory();
  const streamed = (url: string, door: Handler, length: number) => {
    let read = false;
    // highWaterMark 0: nothing is pulled until someone reads.
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          read = true;
          c.enqueue(new Uint8Array(length));
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const req = new NextRequest(`http://localhost${url}`, {
      method: "POST",
      headers: { authorization: `Bearer ${noisy}`, "content-type": "application/octet-stream", "content-length": String(length), "idempotency-key": `k-${url}` },
      body,
      duplex: "half",
    } as never);
    return door(req, ws).then((r) => ({ r, read }));
  };
  const uploads = await fill("upload", "noisy-co", 1);
  const imp = await streamed("/v1/projects/ws/import", importRoute.POST, 1024);
  await uploads();
  const deploys = await fill("deploy", "noisy-co", 2);
  const dep = await streamed("/v1/projects/ws/deploy", deploy.POST, 64);
  await deploys();
  assert.equal(imp.r.status, 429);
  assert.equal(imp.read, false, "the import's body was read with the door full");
  assert.equal(dep.r.status, 429);
  assert.equal(dep.read, false, "the deploy's body was read with the door full");
});

test("Codex #7: a retry of a flow start by its body idempotencyKey is answered with the run it made, door full or not", async () => {
  resetLocalAdmission();
  const first = await flowRun.POST(call("/v1/projects/desk/flows/plain/run", noisy, "POST", { idempotencyKey: "body-key-1" }), ctx({ workspace: "desk", flow: "plain" }));
  assert.equal(first.status, 200, await first.clone().text());
  const { runId } = (await first.json()) as { runId: string };
  const free = await fill("run_start", "noisy-co", 2);
  const again = await flowRun.POST(call("/v1/projects/desk/flows/plain/run", noisy, "POST", { idempotencyKey: "body-key-1" }), ctx({ workspace: "desk", flow: "plain" }));
  await free();
  assert.equal(again.status, 200, `a retry of a start that was made was turned away: ${again.status}`);
  assert.equal(((await again.json()) as { runId?: string }).runId, runId);
});

test("answers and stops are never turned away, however full the house — on a live run, with a real question (Codex #11)", async () => {
  resetLocalAdmission();
  process.env.FOLDRUN_ADMISSION_INSTALL_CAP = "2";
  const step = { agent: "writer", instruction: "x", group: 1, optional: false, status: "running", events: [], result: null, costUsd: 0 };
  for (const id of ["run-live-q", "run-live-s"]) writeRun("noisy-co", "desk", { id, flow: "plain", status: "running", startedAt: new Date().toISOString(), finishedAt: null, steps: [{ ...step }] } as never);
  const q = await postQuestion("noisy-co", "run-live-q", { question: "which?", step: 0 });
  try {
    const free = await fill("deploy", "noisy-co", 2);
    const a = await answer.POST(call("/v1/projects/desk/runs/run-live-q/answer", noisy, "POST", { question: q.id, answer: "this one" }), ctx({ workspace: "desk", runId: "run-live-q" }));
    const s = await stop.POST(call("/v1/projects/desk/runs/run-live-s/stop", noisy, "POST", {}), ctx({ workspace: "desk", runId: "run-live-s" }));
    await free();
    assert.equal(a.status, 200, `the answer was not taken: ${a.status} ${await a.clone().text()}`);
    assert.equal(s.status, 200, `the stop was not taken: ${s.status} ${await s.clone().text()}`);
  } finally {
    delete process.env.FOLDRUN_ADMISSION_INSTALL_CAP;
  }
});

test("Codex r1 #6: a keyed deploy its caller may not make never holds a deploy permit while its body is read", async () => {
  resetLocalAdmission();
  resetIdempotencyMemory();
  const { key: viewer } = await createApiKey("noisy-co", "viewer", "v@noisy.test", undefined, "viewer");
  const free = await fill("deploy", "noisy-co", 1);
  let pulled!: () => void;
  const pulling = new Promise<void>((r) => (pulled = r));
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        pulled();
        await gate;
        c.enqueue(new TextEncoder().encode('{"files":[]}'));
        c.close();
      },
    },
    { highWaterMark: 0 },
  );
  const viewerDone = deploy.POST(
    new NextRequest("http://localhost/v1/projects/ws/deploy", { method: "POST", headers: { authorization: `Bearer ${viewer}`, "content-type": "application/json", "idempotency-key": "viewer-deploy-1" }, body, duplex: "half" } as never),
    ws,
  );
  await Promise.race([pulling, viewerDone]);
  const editor = await deploy.POST(call("/v1/projects/ws/deploy", noisy, "POST", { files: [] }), ws);
  open();
  const v = await viewerDone;
  await free();
  assert.equal(v.status, 403);
  assert.notEqual(editor.status, 429, "an allowed deploy was turned away while a viewer's held the last permit");
});

test("Codex r1 #8: a restore asks the deploy door before it reads any revision", async () => {
  resetLocalAdmission();
  const free = await fill("deploy", "noisy-co", 2);
  const r = await restoreRoute.POST(call("/v1/projects/hist/restore", noisy, "POST", { to: "no-such-revision", confirm: "hist" }), ctx({ workspace: "hist" }));
  await free();
  assert.equal(r.status, 429, `the restore planned past a full door: ${r.status}`);
});

test("create recovers its claimed name and recognizes a retry after losing the HTTP receipt", async (t) => {
  const name = "interrupted-create";
  const dir = path.join(DATA, "noisy-co", "workspaces", name);
  const request = () => {
    const req = call("/v1/projects", noisy, "POST", { name, ifAbsent: true, template: true });
    req.headers.set("idempotency-key", "create-project-once");
    return req;
  };
  const mkdir = fs.mkdirSync;
  const fault = t.mock.method(fs, "mkdirSync", (...args: Parameters<typeof mkdir>) => {
    const result = mkdir(...args);
    if (args[0] === dir) throw new Error("interrupted after creating the project directory");
    return result;
  });
  assert.ok((await workspaces.POST(request())).status >= 400);
  fault.mock.restore();
  resetIdempotencyMemory();
  assert.equal((await workspaces.POST(request())).status, 200);
  assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")));
  resetIdempotencyMemory();
  assert.equal((await workspaces.POST(request())).status, 200);
});

test("deletion resumes after losing the project directory", async (t) => {
  const route = await import("../app/v1/projects/[workspace]/route.ts");
  const name = "interrupted-delete";
  const dir = path.join(DATA, "noisy-co", "workspaces", name);
  fs.mkdirSync(dir);
  const request = () => route.DELETE(call("/v1/projects/" + name, noisy, "DELETE"), { params: Promise.resolve({ workspace: name }) });
  const rm = fs.rmSync;
  const fault = t.mock.method(fs, "rmSync", (...args: Parameters<typeof rm>) => {
    const result = rm(...args);
    if (args[0] === dir) throw new Error("directory removed before cleanup completed");
    return result;
  });
  assert.ok((await request()).status >= 400);
  fault.mock.restore();
  assert.equal((await workspaces.POST(call("/v1/projects", noisy, "POST", { name, template: true, ifAbsent: true }))).status, 409);
  assert.equal((await request()).status, 200);
  assert.ok(!fs.existsSync(dir));
});

test("rename resumes by the old name after the directory has moved", async (t) => {
  const route = await import("../app/v1/projects/[workspace]/route.ts");
  const name = "interrupted-rename";
  const to = "rename-target";
  const dir = path.join(DATA, "noisy-co", "workspaces", name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# original");
  const request = () => route.PATCH(call("/v1/projects/" + name, noisy, "PATCH", { name: to }), { params: Promise.resolve({ workspace: name }) });
  const rename = fs.renameSync;
  const fault = t.mock.method(fs, "renameSync", (...args: Parameters<typeof rename>) => {
    const result = rename(...args);
    if (args[0] === dir) throw new Error("directory renamed before cleanup completed");
    return result;
  });
  assert.ok((await request()).status >= 400);
  fault.mock.restore();
  assert.equal((await request()).status, 200);
  assert.ok(!fs.existsSync(dir));
});
