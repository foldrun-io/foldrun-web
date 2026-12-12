// FOL-796: the key that started a run cannot answer that run's hook ask. A
// start made with a person's own `foldrun login` key records the person as the
// starter (it used to record nobody), so "nobody approves a run they started"
// holds for the key as it does for the signed-in person.
//
//   node --import ./tests/register.mjs --test tests/self-approval-start.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-self-approval-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
process.env.FOLDRUN_IN_PROCESS_ACK = "1";
process.env.FOLDRUN_DISABLE_WORKER = "1";
process.env.FOLDRUN_DISABLE_SCHEDULER = "1";
process.env.FOLDRUN_API_RATE_LIMIT = "off";

const { NextRequest } = await import("next/server");
const { createApiKey } = await import("../server/auth.ts");
type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: InstanceType<typeof NextRequest>, ctx: Ctx) => Promise<Response>;
const flowRun = (await import("../app/v1/workspaces/[workspace]/flows/[flow]/run/route.ts")) as unknown as { POST: Handler };
const approveRoute = (await import("../app/v1/workspaces/[workspace]/runs/[runId]/approve/route.ts")) as unknown as { POST: Handler };
const { readRun, writeRun } = await import("../../foldrun-core/src/store.ts");
const { postQuestion, resetOperatorMemory } = await import("../../foldrun-platform/src/operator-store.ts");

await (await import("./people-fixture.ts")).ensurePeople("acme", [
  { email: "owner@acme.test" },
  { email: "starter@acme.test", role: "editor" },
  { email: "other@acme.test", role: "editor" },
]);
const ws = path.join(DATA, "acme/workspaces/desk");
fs.mkdirSync(path.join(ws, "flows"), { recursive: true });
fs.writeFileSync(path.join(ws, "AGENTS.md"), "---\nname: desk\n---\n");
fs.writeFileSync(path.join(ws, "flows", "daily.md"), "---\ntrigger: manual\n---\n\n1. [[writer]] — draft\n");

const login = async (email: string) => (await createApiKey("acme", `cli · ${email}`, email, undefined, "editor", null, { origin: "cli-login" })).key;
const starterKey = await login("starter@acme.test");
const otherKey = await login("other@acme.test");
const { key: handKey } = await createApiKey("acme", "ci", "starter@acme.test", undefined, "editor");

const post = (url: string, key: string, body: unknown) =>
  new NextRequest(`http://x${url}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (params: Record<string, string>): Ctx => ({ params: Promise.resolve(params) });

async function startWith(key: string) {
  const res = await flowRun.POST(post("/v1/workspaces/desk/flows/daily/run", key, {}), ctx({ workspace: "desk", flow: "daily" }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const { runId } = (await res.json()) as { runId: string };
  const run = readRun("acme", "desk", runId)!;
  return { runId, run };
}

test("a run started with a person's own login key records that person as the starter", async () => {
  const { run } = await startWith(starterKey);
  assert.equal(run.startedBy, "starter@acme.test");
});

test("a run started with a key made by hand records no starter", async () => {
  const { run } = await startWith(handKey);
  assert.equal(run.startedBy ?? null, null);
});

test("the login key that started a run cannot approve that run's hook ask; another person's can", async () => {
  resetOperatorMemory();
  const { runId, run } = await startWith(starterKey);
  // The run is going and its step is asking (what the worker and the sandbox do).
  writeRun("acme", "desk", { ...run, status: "running", steps: [{ ...run.steps[0], status: "running", attemptId: "go-1" }] } as never);
  const q = await postQuestion("acme", runId, { question: "Approve this Bash call?", step: 0, attempt: "go-1", approval: { tool: "Bash", hooks: ["gate"] } });
  const own = await approveRoute.POST(post(`/v1/workspaces/desk/runs/${runId}/approve`, starterKey, { decision: "approve", gate: q.id }), ctx({ workspace: "desk", runId }));
  assert.equal(own.status, 403, JSON.stringify(await own.clone().json()));
  assert.match(JSON.stringify(await own.json()), /you started this run/);
  const theirs = await approveRoute.POST(post(`/v1/workspaces/desk/runs/${runId}/approve`, otherKey, { decision: "approve", gate: q.id }), ctx({ workspace: "desk", runId }));
  assert.equal(theirs.status, 200, JSON.stringify(await theirs.clone().json()));
});
