// A manual start whose queue write cannot be confirmed (FOL-729): the run's
// record stays and the boot reconciler lines it up, so the Idempotency-Key
// must stay bound to that run. It was handed back, and the sender's retry
// started a second run.
//
//   node --import ./tests/register.mjs --test tests/run-lost-enqueue.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-lost-enqueue-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.ANTHROPIC_API_KEY = "sk-ant-test-invalid-lost-enqueue";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Handler<P> = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<P> }) => Promise<Response>;
const flowRun = (await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts")) as { POST: Handler<{ workspace: string; flow: string }> };

const TENANT = "acme";
const WS = "desk";
const ws = path.join(DATA, TENANT, "workspaces", WS);
fs.mkdirSync(path.join(ws, "agents/writer"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), `---\nname: ${WS}\n---\n`);
fs.writeFileSync(path.join(ws, "agents/writer/agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows/screen.md"), "---\nname: screen\noverlap: queue\n---\n\n1. [[writer]] — score it\n");
const { key } = await createApiKey(TENANT, "test", "owner@acme.test", undefined, "admin");

const runsOnDisk = () => (fs.existsSync(path.join(ws, "runs")) ? fs.readdirSync(path.join(ws, "runs")).filter((f) => /^run-[^.]+\.json$/.test(f)) : []);

function start(idem: string) {
  return flowRun.POST(
    new NextRequest(`http://localhost/v1/workspaces/${WS}/flows/screen/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": idem },
      body: JSON.stringify({ task: "applicant 7" }),
    }),
    { params: Promise.resolve({ workspace: WS, flow: "screen" }) },
  );
}

test("a start whose queue write cannot be confirmed keeps its key on the run it left: the retry is a duplicate, not a second run (FOL-729)", async () => {
  const rename = fs.renameSync;
  const readdir = fs.readdirSync;
  let failRename = true;
  let failRead = false;
  // The job's write fails, then the question "did it land?" cannot be answered either.
  (fs as { renameSync: unknown }).renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
    if (failRename && String(b).includes(`${path.sep}queue${path.sep}pending${path.sep}`)) {
      failRename = false;
      failRead = true;
      throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO", syscall: "rename" });
    }
    return rename(a, b);
  }) as typeof fs.renameSync;
  (fs as { readdirSync: unknown }).readdirSync = ((p: fs.PathLike, ...rest: unknown[]) => {
    if (failRead && String(p).endsWith(`${path.sep}queue${path.sep}pending`)) {
      failRead = false;
      throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO", syscall: "scandir" });
    }
    return (readdir as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readdirSync;
  try {
    const first = await start("lost-1");
    assert.ok(first.status >= 400, `the start failed: ${first.status} ${await first.clone().text()}`);
  } finally {
    (fs as { renameSync: unknown }).renameSync = rename;
    (fs as { readdirSync: unknown }).readdirSync = readdir;
  }
  const left = runsOnDisk();
  assert.equal(left.length, 1, "its record is left for the reconciler");
  const again = await start("lost-1");
  const body = (await again.json()) as { reason?: string; runId?: string };
  assert.equal(body.reason, "duplicate", JSON.stringify(body));
  assert.equal(body.runId, left[0]!.replace(/\.json$/, ""));
  assert.equal(runsOnDisk().length, 1, "one run");
});
