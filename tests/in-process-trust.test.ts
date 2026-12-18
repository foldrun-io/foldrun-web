// A person besides the owner who may write agents, on an install where steps
// run in the worker's own process, needs the operator's acknowledgment
// (platform in-process-trust.ts): the role change that would make the first
// one is refused with 409 needs_isolation, inside the same write.
//
//   node --import ./tests/register.mjs --test tests/in-process-trust.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-in-process-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_RUN_ISOLATION;

const { createUser, mintSession, listMembers, SESSION_COOKIE } = await import("../server/users.ts");
const memberRoute = await import("../app/v1/organization/members/[id]/route.ts");

const PW = "a long and unusual passphrase 42!";
const tenant = "solo-co";
const owner = await createUser("owner@solo.test", PW, tenant, { request: "free" });
const cookie = `${SESSION_COOKIE}=${(await mintSession(owner)).value}`;
const patch = (id: string, body: unknown) =>
  memberRoute.PATCH(
    new NextRequest(`http://localhost:3900/v1/organization/members/${id}`, { method: "PATCH", headers: { cookie, origin: "http://localhost:3900", "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  );

test("without isolation or the acknowledgment: a viewer may join, but making them an editor is refused and nothing changes", async () => {
  const prev = process.env.FOLDRUN_IN_PROCESS_ACK;
  delete process.env.FOLDRUN_IN_PROCESS_ACK;
  try {
    const viewer = await createUser("read@solo.test", PW, tenant, { joining: true, role: "viewer" });
    const r = await patch(viewer.id, { role: "editor" });
    assert.equal(r.status, 409, await r.clone().text());
    assert.equal(((await r.json()) as { code?: string }).code, "needs_isolation");
    assert.equal((await listMembers(tenant)).find((m) => m.id === viewer.id)?.role, "viewer", "rolled back");
    await assert.rejects(createUser("dev@solo.test", PW, tenant, { joining: true, role: "editor" }), /besides the owner may not write agents/);

    process.env.FOLDRUN_IN_PROCESS_ACK = "1";
    const ok = await patch(viewer.id, { role: "editor" });
    assert.equal(ok.status, 200, await ok.clone().text());
  } finally {
    if (prev === undefined) delete process.env.FOLDRUN_IN_PROCESS_ACK;
    else process.env.FOLDRUN_IN_PROCESS_ACK = prev;
  }
});
