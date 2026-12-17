import { inboundId } from "@/lib/inbound";
// Admission at the door (FOL-477) on A2A — Codex post-merge review #8, 9 Dec
// 2026. A send the door turns away must never have shown its task to a
// second send of the same messageId first: that caller was answered with a
// task id the refusal then deleted, and GetTask said it was never there.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/admission-door-races.test.ts

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-admission-a2a-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_PUBLIC_URL = "https://app.example.test";
process.env.FOLDRUN_A2A_WAIT_MS = "0";
process.env.FOLDRUN_A2A_POLL_MS = "25";
process.env.FOLDRUN_API_RATE_LIMIT = "off";

// The door, held on cue: armed, the next permit asked for waits until the
// test lets it go and is then refused (the door was full); every other is
// asked of the real door.
process.env.FOLDRUN_ADMISSION_RUN_START = "1";
const admissionUrl = new URL("../../foldrun-platform/src/admission.ts", import.meta.url).href;
const real = await import(admissionUrl);
let armed: { entered: () => void; gate: Promise<void>; grant?: boolean } | null = null;
function arm(grant = false) {
  let entered!: () => void;
  const asked = new Promise<void>((r) => (entered = r));
  let letGo!: () => void;
  const gate = new Promise<void>((r) => (letGo = r));
  armed = { entered, gate, grant };
  return { asked, letGo };
}
const held = async (door: string, tenant: string) => {
      const a = armed;
      if (a) {
        armed = null;
        a.entered();
        await a.gate;
        if (a.grant) return real.admit(door, tenant);
        throw new real.Busy(door, "install", 1, 4);
      }
      return real.admit(door, tenant);
};
mock.module(admissionUrl, {
  namedExports: {
    ...real,
    admit: held,
    admitted: async <T>(door: string, tenant: string, work: () => Promise<T>): Promise<T> => {
      const permit = await held(door, tenant);
      try {
        return await work();
      } finally {
        await permit.release();
      }
    },
  },
});

// Which writes of a whole workspace went under the project lock (the create path).
const capUrl = new URL("../server/workspace-cap.ts", import.meta.url).href;
const realCap = await import(capUrl);
let locked = 0;
mock.module(capUrl, {
  namedExports: {
    ...realCap,
    withProjectLock: (...args: unknown[]) => {
      locked++;
      return (realCap.withProjectLock as (...a: unknown[]) => unknown)(...args);
    },
  },
});

// An eval that takes as long as the test says: its cases are not the point.
const evalsUrl = new URL("../../foldrun-core/src/evals.ts", import.meta.url).href;
const realEvals = await import(evalsUrl);
let evalGate: Promise<void> | null = null;
mock.module(evalsUrl, {
  namedExports: {
    ...realEvals,
    runEval: async (tenant: string, workspace: string, info: { name: string }) => {
      if (evalGate) await evalGate;
      return { eval: info.name, at: new Date().toISOString(), passed: 0, failed: 0, cases: [] };
    },
    writeEvalResult: () => {},
  },
});

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
type Handler<P> = (req: Req, ctx: { params: Promise<P> }) => Promise<Response>;
type Rpc = { result?: { task?: { id: string }; id?: string }; error?: { code: number; message: string } };
const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (req: Req) => Promise<Response> };
const rpcRoute = (await import("../app/v1/inbound/[id]/route.ts")) as { POST: Handler<{ id: string }> };

const ws = path.join(DATA, "acme", "workspaces", "desk");
fs.mkdirSync(path.join(ws, "agents", "writer"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents", "writer", "agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows", "leads.md"), "---\nname: leads\ndescription: finds leads\na2a:\n  publish: true\n---\n\n1. [[writer]] — find leads\n");

const flowRun = (await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts")) as unknown as { POST: Handler<{ workspace: string; flow: string }> };
const evalRun = (await import("../app/v1/workspaces/[workspace]/evals/[evalName]/run/route.ts")) as unknown as { POST: Handler<{ workspace: string; evalName: string }> };
fs.mkdirSync(path.join(ws, "evals"), { recursive: true });
for (const e of ["q1", "q2"]) fs.writeFileSync(path.join(ws, "evals", `${e}.md`), `---\nname: ${e}\nagent: writer\n---\n\n## says hi\ntask: Say hi.\nexpect:\n  - contains: hi\n`);

const admin = (await createApiKey("acme", "admin", undefined, undefined, "admin")).key;
const minted = await keysRoute.POST(new NextRequest("https://app.example.test/v1/keys", { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ purpose: "a2a", workspace: "desk", flows: ["leads"], label: "partner", maxTasks: 50 }) }));
const a2a = ((await minted.json()) as { key: string }).key;

let n = 0;
async function call(method: string, params: unknown): Promise<Rpc> {
  const p = { tenant: "acme", workspace: "desk", flow: "leads" };
  const res = await rpcRoute.POST(
    new NextRequest(`https://app.example.test/v1/inbound/${inboundId("a2a", "acme", "desk", "leads")}`, { method: "POST", headers: { authorization: `Bearer ${a2a}`, "content-type": "application/json", "a2a-version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) }),
    { params: Promise.resolve({ id: inboundId("a2a", p.tenant, p.workspace, p.flow) }) },
  );
  return (await res.json()) as Rpc;
}
const send = () => call("SendMessage", { message: { messageId: "m-race", role: "ROLE_USER", parts: [{ text: "find dentists" }] }, configuration: { returnImmediately: true } });

test("Codex #8: a task id one send is answered with is never deleted by another send's refusal at the door", async () => {
  const { asked, letGo } = arm();
  const first = send();
  await asked;
  // The same message again, while the first send waits at the door.
  const second = await send();
  letGo();
  await first;
  const id = second.result?.task?.id ?? second.result?.id;
  if (!id) return; // the second send was refused too: it was told nothing that is not so
  const got = await call("GetTask", { id });
  assert.equal(got.error, undefined, `the second send was answered with task ${id}, and then it was gone: ${JSON.stringify(got.error)}`);
});

const asAdmin = (url: string, body: unknown) => new NextRequest(`https://app.example.test${url}`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify(body) });

test("Codex r1 #3: a flow start the door turns away never leaves its body key looking started to a second start", async () => {
  const { asked, letGo } = arm();
  const at = { params: Promise.resolve({ workspace: "desk", flow: "leads" }) };
  const first = flowRun.POST(asAdmin("/v1/workspaces/desk/flows/leads/run", { idempotencyKey: "race-key-1" }), at);
  await asked;
  const second = await flowRun.POST(asAdmin("/v1/workspaces/desk/flows/leads/run", { idempotencyKey: "race-key-1" }), { params: Promise.resolve({ workspace: "desk", flow: "leads" }) });
  letGo();
  await first;
  const body = (await second.json()) as { runId?: string; started?: boolean };
  assert.ok(body.runId, `the second start was told it was a duplicate of a start that made nothing: ${JSON.stringify(body)}`);
});

test("Codex r1 #1: an eval holds its run-start permit while it runs, so a second eval waits its turn", async () => {
  let open!: () => void;
  evalGate = new Promise<void>((r) => (open = r));
  const a = evalRun.POST(asAdmin("/v1/workspaces/desk/evals/q1/run", {}), { params: Promise.resolve({ workspace: "desk", evalName: "q1" }) });
  await new Promise((r) => setTimeout(r, 50));
  const b = evalRun.POST(asAdmin("/v1/workspaces/desk/evals/q2/run", {}), { params: Promise.resolve({ workspace: "desk", evalName: "q2" }) });
  const second = await Promise.race([b, new Promise<Response>((r) => setTimeout(() => r(new Response(null, { status: 202 })), 200))]);
  open();
  evalGate = null;
  await Promise.all([a, b]);
  assert.equal(second.status, 429, `a second eval started while the first held the account's one start: ${second.status}`);
});

const workspacesRoute = (await import("../app/v1/workspaces/route.ts")) as unknown as { POST: (req: Req) => Promise<Response> };

test("Codex r2 #4: a workspace deleted while its replacement waits at the door is made again as a new one, under the project lock", async () => {
  const dir = path.join(DATA, "acme", "workspaces", "gone");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "---\nname: gone\n---\n");
  const { asked, letGo } = arm(true);
  const pending = workspacesRoute.POST(asAdmin("/v1/workspaces", { name: "gone", files: [{ path: "AGENTS.md", content: "---\nname: gone\n---\n\nagain\n" }] }));
  const early = await Promise.race([asked.then(() => null), pending]);
  assert.equal(early, null, `answered before the door: ${early && early.status} ${early && (await early.clone().text())}`);
  fs.rmSync(dir, { recursive: true, force: true });
  locked = 0;
  letGo();
  const r = await pending;
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(locked, 1, "the deleted workspace was written again by the replacement path, outside the project lock");
});
