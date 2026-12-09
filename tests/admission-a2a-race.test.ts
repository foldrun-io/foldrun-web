// Admission at the door (FOL-477) on A2A — Codex post-merge review #8, 9 Dec
// 2026. A send the door turns away must never have shown its task to a
// second send of the same messageId first: that caller was answered with a
// task id the refusal then deleted, and GetTask said it was never there.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/admission-a2a-race.test.ts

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

// The door, held open on cue: the first permit asked for waits until the test
// lets it go and is then refused (the door was full); every other is given.
const admissionUrl = new URL("../../foldrun-platform/src/admission.ts", import.meta.url).href;
const real = await import(admissionUrl);
let asked = 0;
let entered!: () => void;
const firstAsked = new Promise<void>((r) => (entered = r));
let letGo!: () => void;
const gate = new Promise<void>((r) => (letGo = r));
mock.module(admissionUrl, {
  namedExports: {
    ...real,
    admit: async (door: string, tenant: string) => {
      if (++asked === 1) {
        entered();
        await gate;
        throw new real.Busy(door, "install", 1, 4);
      }
      return real.admit(door, tenant);
    },
  },
});

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Req = InstanceType<typeof NextRequest>;
type Handler<P> = (req: Req, ctx: { params: Promise<P> }) => Promise<Response>;
type Rpc = { result?: { task?: { id: string }; id?: string }; error?: { code: number; message: string } };
const keysRoute = (await import("../app/v1/keys/route.ts")) as { POST: (req: Req) => Promise<Response> };
const rpcRoute = (await import("../app/a2a/[tenant]/[workspace]/flows/[flow]/route.ts")) as { POST: Handler<{ tenant: string; workspace: string; flow: string }> };

const ws = path.join(DATA, "acme", "workspaces", "desk");
fs.mkdirSync(path.join(ws, "agents", "writer"), { recursive: true });
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "agents", "writer", "agent.md"), "---\nname: writer\ndescription: writes\n---\n\nWrite.\n");
fs.writeFileSync(path.join(ws, "flows", "leads.md"), "---\nname: leads\ndescription: finds leads\na2a:\n  publish: true\n---\n\n1. [[writer]] — find leads\n");

const admin = (await createApiKey("acme", "admin", undefined, undefined, "admin")).key;
const minted = await keysRoute.POST(new NextRequest("https://app.example.test/v1/keys", { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ purpose: "a2a", workspace: "desk", flows: ["leads"], label: "partner", maxTasks: 50 }) }));
const a2a = ((await minted.json()) as { key: string }).key;

let n = 0;
async function call(method: string, params: unknown): Promise<Rpc> {
  const p = { tenant: "acme", workspace: "desk", flow: "leads" };
  const res = await rpcRoute.POST(
    new NextRequest("https://app.example.test/a2a/acme/desk/flows/leads", { method: "POST", headers: { authorization: `Bearer ${a2a}`, "content-type": "application/json", "a2a-version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) }),
    { params: Promise.resolve(p) },
  );
  return (await res.json()) as Rpc;
}
const send = () => call("SendMessage", { message: { messageId: "m-race", role: "ROLE_USER", parts: [{ text: "find dentists" }] }, configuration: { returnImmediately: true } });

test("Codex #8: a task id one send is answered with is never deleted by another send's refusal at the door", async () => {
  const first = send();
  await firstAsked;
  // The same message again, while the first send waits at the door.
  const second = await send();
  letGo();
  await first;
  const id = second.result?.task?.id ?? second.result?.id;
  if (!id) return; // the second send was refused too: it was told nothing that is not so
  const got = await call("GetTask", { id });
  assert.equal(got.error, undefined, `the second send was answered with task ${id}, and then it was gone: ${JSON.stringify(got.error)}`);
});
