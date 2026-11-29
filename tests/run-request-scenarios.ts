// FOL-482 scenarios, run on files (run-request-route.test.ts) and on Postgres
// (run-request-db.test.ts): the caller sets the environment first, then calls
// this with the account it made.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

type T = (name: string, fn: () => Promise<void>) => unknown;

export async function runRequestScenarios(test: T, tenant: string): Promise<void> {
  const desk = path.join(process.env.FOLDRUN_DATA!, tenant, "workspaces", "desk");
  const agentFile = (name: string) => path.join(desk, "agents", name, "agent.md");
  for (const a of ["coder", "other", "gone"]) {
    fs.mkdirSync(path.dirname(agentFile(a)), { recursive: true });
    fs.writeFileSync(agentFile(a), `---\nname: ${a}\n---\n\nWork.\n`);
  }
  fs.writeFileSync(path.join(desk, "AGENTS.md"), "---\nname: desk\n---\n");

  const { NextRequest } = await import("next/server");
  const { createApiKey } = await import("../server/auth.ts");
  const agentRun = await import("../app/v1/workspaces/[workspace]/agents/[agent]/run/route.ts");
  const runs = await import("../app/v1/workspaces/[workspace]/runs/route.ts");
  const { deleteRun } = await import("@/lib/store");
  const key = (await createApiKey(tenant, "ci", undefined, undefined, "admin")).key;

  const start = (agent: string, body: unknown) =>
    agentRun.POST(
      new NextRequest(`https://app.example.test/v1/workspaces/desk/agents/${agent}/run`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
      { params: Promise.resolve({ workspace: "desk", agent }) },
    );
  const listed = async (request: string) =>
    (await (await runs.GET(new NextRequest(`https://app.example.test/v1/workspaces/desk/runs?request=${request}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: "desk" }) })).json()).runs.map((r: { id: string }) => r.id);
  const total = async () => (await (await runs.GET(new NextRequest(`https://app.example.test/v1/workspaces/desk/runs?limit=500`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: "desk" }) })).json()).runs.length;

  await test("the same request id answers the same run, replayed; no second run; found by ?request=", async () => {
    const request = "req-8b0e3c1a-agent-0001";
    const first = await start("coder", { task: "fix it", context: "code-abc", request });
    assert.equal(first.status, 200, await first.clone().text());
    const a = await first.json();
    assert.equal(a.request, request);
    assert.equal(a.replayed, undefined);
    // The row names its request, so a client can tell it is its own start (FOL-482 CLI half).
    const row = (await (await runs.GET(new NextRequest(`https://app.example.test/v1/workspaces/desk/runs?request=${request}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ workspace: "desk" }) })).json()).runs[0];
    assert.equal(row?.request, request);
    const n = await total();
    // The retry of a start whose answer was lost: a new HTTP request, the same id.
    const b = await (await start("coder", { task: "fix it", context: "code-abc", request })).json();
    assert.equal(b.runId, a.runId);
    assert.equal(b.replayed, true);
    assert.equal(b.request, request);
    assert.equal(b.context, "code-abc");
    assert.equal(await total(), n, "no second run");
    assert.deepEqual(await listed(request), [a.runId]);
    assert.deepEqual(await listed("req-never-used-0000"), []);
  });

  await test("an id reused for another agent, conversation or test mode is a 409 naming the run; a bad id is a 400", async () => {
    const request = "req-8b0e3c1a-agent-0002";
    const a = await (await start("coder", { task: "one", context: "code-abc", request })).json();
    for (const body of [{ agent: "other", context: "code-abc" }, { agent: "coder", context: "code-xyz" }, { agent: "coder", context: "code-abc", test: true }]) {
      const r = await start(body.agent, { task: "one", context: body.context, ...(body.test ? { test: true } : {}), request });
      assert.equal(r.status, 409, JSON.stringify(body));
      assert.equal((await r.json()).runId, a.runId);
    }
    for (const bad of ["short", "has space in it", "x".repeat(129), 7, "-leading-dash"]) {
      assert.equal((await start("coder", { task: "one", request: bad })).status, 400, String(bad));
    }
  });

  await test("a retry finds its run after the agent is gone; a deleted run is 410, never a fresh run", async () => {
    const request = "req-8b0e3c1a-agent-0003";
    const a = await (await start("gone", { task: "x", request })).json();
    fs.rmSync(path.dirname(agentFile("gone")), { recursive: true, force: true });
    const again = await start("gone", { task: "x", request });
    assert.equal(again.status, 200, await again.clone().text());
    assert.equal((await again.json()).runId, a.runId);
    const plain = await start("gone", { task: "x" });
    assert.equal(plain.status, 404, "a new start still needs the agent");

    const request2 = "req-8b0e3c1a-agent-0004";
    const b = await (await start("coder", { task: "y", request: request2 })).json();
    deleteRun(tenant, "desk", b.runId);
    const n = await total();
    const after = await start("coder", { task: "y", request: request2 });
    if (process.env.FOLDRUN_DATABASE_URL) {
      assert.equal(after.status, 410, await after.clone().text());
      assert.equal(await total(), n, "nothing started");
    } else {
      // Files: the run records are the only memory, so a deleted run's id is unused again.
      assert.equal(after.status, 200);
    }
  });

  await test("a body that is not JSON starts nothing; an empty body is a start with no task, as before", async () => {
    const n = await total();
    assert.equal((await start("coder", '{"task":"cut off","request":"req-8b0e3c1a')).status, 400);
    assert.equal(await total(), n);
    assert.equal((await start("coder", "")).status, 200);
    assert.equal(await total(), n + 1);
  });

  await test("two copies of one start at once make one run", async () => {
    const request = "req-8b0e3c1a-race-0001";
    const n = await total();
    const [x, y] = await Promise.all([start("coder", { task: "race", context: "code-race", request }), start("coder", { task: "race", context: "code-race", request })]);
    const [a, b] = [await x.json(), await y.json()];
    assert.equal(a.runId, b.runId);
    assert.equal([a.replayed, b.replayed].filter(Boolean).length, 1);
    assert.equal(await total(), n + 1);
  });
}
