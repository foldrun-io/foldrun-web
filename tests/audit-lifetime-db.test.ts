// An account's audit log is read in its own lifetime (plan limits slice 1b,
// Codex s1b d6 #3): with a database a name can be given again, and the
// entries an earlier account of that name wrote — the end customers' ids an
// admin added or forgot, who did it, anything else — are not the new
// account's to read. Every reader (GET /v1/audit, the Audit page) goes
// through queryAudit.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://… node --import ./tests/register.mjs --test tests/audit-lifetime-db.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-audit-lifetime-"));
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
} else delete process.env.FOLDRUN_DATABASE_URL;

test("a deleted account's entries (its tracked customers' ids among them) are not read by a new account of the same name", opts, async () => {
  const { migrate, ormRequired } = await import("@/platform/db.ts");
  await migrate();
  const { queryAudit } = await import("../server/audit.ts");
  const tenant = `audlife${Date.now()}`;
  const q = ormRequired();
  await q.execute(`INSERT INTO audit_log (tenant, actor, action, subject, at) VALUES
    ('${tenant}', 'old-admin@old.test', 'customer.tracked_added', 'cust-of-the-old-owner', now() - interval '2 hours'),
    ('${tenant}', 'old-admin@old.test', 'customer.blocked', 'blocked-of-the-old-owner', now() - interval '2 hours'),
    ('${tenant}', 'op', 'tenant.deleted', '${tenant}', now() - interval '1 hour'),
    ('${tenant}', 'new@new.test', 'customer.tracked_added', 'cust-of-the-new-owner', now())`);
  try {
    const all = (await queryAudit({ tenant })).entries.map((e) => e.subject);
    assert.deepEqual(all, ["cust-of-the-new-owner"]);
    const customers = (await queryAudit({ tenant, action: "customer.*" })).entries.map((e) => e.subject);
    assert.deepEqual(customers, ["cust-of-the-new-owner"]);
    // An entry an old admin wrote while the delete ran (after its audit
    // entry, before its end) is not read either (Codex s1b d7 #2).
    await q.execute(`INSERT INTO audit_log (tenant, actor, action, subject, at) VALUES ('${tenant}', 'old-admin@old.test', 'customer.tracked_added', 'added-while-deleting', now() - interval '50 minutes')`);
    await q.execute(`INSERT INTO customer_tracking (key, data) VALUES ('deleted:${tenant}', jsonb_build_object('at', now() - interval '40 minutes', 'done', true)) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data`);
    assert.deepEqual((await queryAudit({ tenant })).entries.map((e) => e.subject), ["cust-of-the-new-owner"]);
    // An account never deleted reads its whole log.
    const kept = `${tenant}k`;
    await q.execute(`INSERT INTO audit_log (tenant, actor, action, subject, at) VALUES ('${kept}', 'a', 'customer.tracked_added', 'c-1', now() - interval '3 days')`);
    assert.deepEqual((await queryAudit({ tenant: kept })).entries.map((e) => e.subject), ["c-1"]);
  } finally {
    await q.execute(`DELETE FROM audit_log WHERE tenant LIKE '${tenant}%'`);
    await q.execute(`DELETE FROM customer_tracking WHERE key LIKE 'deleted:${tenant}%'`);
  }
});
