import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { EMPTY_MANIFEST_ID } from "@/lib/manifest";
import { takeTurnsOnLiveDb } from "../../foldrun-platform/tests/live-db-lock.ts";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
takeTurnsOnLiveDb(url);

test("migrated Postgres accepts an offer made before the project's first revision", { skip: !url && "set FOLDRUN_TEST_DATABASE_URL" }, async (t) => {
  const database = new URL(url!);
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "foldrun-move-db-offer-"));
  process.env.FOLDRUN_DATA = data;
  process.env.FOLDRUN_SECRET_KEY = "test-project-move-offers";
  process.env.FOLDRUN_PROJECT_MOVE_OFFERS = "1";
  process.env.FOLDRUN_DATABASE_PASSWORD = database.password;
  database.password = "";
  process.env.FOLDRUN_DATABASE_URL = database.toString();
  delete process.env.FOLDRUN_REDIS_URL;
  delete process.env.FOLDRUN_RESEND_API_KEY;
  delete process.env.FOLDRUN_CLOUDAGENT_RESEND_API_KEY;
  t.after(() => fs.rm(data, { recursive: true, force: true }));

  const { db, migrate, resetPool } = await import("@/platform/db");
  const { inventoryProjectMove, projectMoveIdentity } = await import("@/platform/project-move");
  const { deliverProjectMoveNotices } = await import("../server/project-move-notices.ts");
  const { mintSession, SESSION_COOKIE, standingOf } = await import("../server/users.ts");
  const { POST: send } = await import("../app/v1/projects/[workspace]/move/route.ts");
  const { GET: detail } = await import("../app/v1/organization/project-moves/[id]/route.ts");
  const { POST: decide } = await import("../app/v1/organization/project-moves/[id]/decision/route.ts");
  const source = `source-${randomUUID()}`;
  const target = `target-${randomUUID()}`;
  const pool = db()!;
  await migrate();
  t.after(async () => {
    try {
      await pool.query("DELETE FROM project_moves WHERE source = $1", [source]);
      for (const table of ["workspace_heads", "workspace_revisions", "audit_log", "sessions", "users"]) {
        await pool.query(`DELETE FROM ${table} WHERE tenant IN ($1, $2)`, [source, target]);
      }
    } finally {
      await resetPool();
    }
  });

  const cookie = async (tenant: string) => {
    await pool.query(`INSERT INTO users (id, tenant, email, salt, hash, owner, email_verified_at)
      VALUES ($1, $1, $1 || '@example.test', 'salt', 'hash', true, now())`, [tenant]);
    const standing = await standingOf(tenant, tenant);
    assert.ok(standing);
    return `${SESSION_COOKIE}=${(await mintSession(standing.person)).value}`;
  };
  const sender = await cookie(source);
  const receiver = await cookie(target);
  const dir = path.join(data, source, "projects", "desk");
  await fs.mkdir(dir, { recursive: true });
  assert.deepEqual((await inventoryProjectMove(source, "desk"))?.blockers, []);
  const initial = await projectMoveIdentity(source, "desk");
  assert.ok(initial);
  assert.equal(initial.head, null);

  const request = (route: string, cookie: string, body?: unknown) => new NextRequest(`https://example.test${route}`, {
    headers: { cookie, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  const sent = await send(request("/v1/projects/desk/move", sender, { to: { organizationId: target } }),
    { params: Promise.resolve({ workspace: "desk" }) });
  assert.equal(sent.status, 202, await sent.clone().text());
  const { id } = await sent.json();
  await deliverProjectMoveNotices();
  await deliverProjectMoveNotices();

  const revision = randomUUID();
  await pool.query(`INSERT INTO workspace_revisions (id, tenant, workspace, seq, authored, state, "by", message, op_id)
    VALUES ($1, $2, 'desk', 1, $3, $3, 'test', 'First publish', $1)`, [revision, source, EMPTY_MANIFEST_ID]);
  await pool.query("INSERT INTO workspace_heads (tenant, workspace, revision_id, seq) VALUES ($1, 'desk', $2, 1)", [source, revision]);
  assert.deepEqual(await projectMoveIdentity(source, "desk", initial.instance), { instance: initial.instance, head: revision });
  assert.deepEqual(await projectMoveIdentity(source, "desk"), { instance: revision, head: revision });

  const route = `/v1/organization/project-moves/${id}`;
  const params = { params: Promise.resolve({ id }) };
  const incoming = await detail(request(route, receiver), params);
  assert.equal(incoming.status, 200, await incoming.clone().text());
  const review = await incoming.json();
  assert.ok(review.reviewVersion);
  assert.deepEqual(review.blockers, []);
  const accepted = await decide(request(`${route}/decision`, receiver, { action: "accept", reviewVersion: review.reviewVersion }), params);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  assert.deepEqual(await accepted.json(), { id, status: "accepted" });

  await pool.query("DELETE FROM workspace_heads WHERE tenant = $1", [source]);
  await pool.query("DELETE FROM workspace_revisions WHERE tenant = $1", [source]);
  await fs.rename(dir, path.join(data, "deleted-desk"));
  await fs.mkdir(dir);
  assert.notEqual((await projectMoveIdentity(source, "desk", initial.instance))?.instance, initial.instance);
});
