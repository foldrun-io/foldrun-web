// FOL-682: the OAuth apps suite (tests/oauth-app.test.ts) again, on Postgres —
// where the code, refresh and revocation updates are the database's
// conditional writes, not the file store's lock. Each run gets a database of
// its own, so the suite's fixed addresses never meet an earlier run's.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://postgres:<pw>@localhost:55432/postgres \
//     FOLDRUN_RUN_ISOLATION=container node --import ./tests/register.mjs --test tests/oauth-app-db.test.ts

import test from "node:test";
import { createRequire } from "node:module";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
if (!url) {
  test("OAuth apps on Postgres", { skip: "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" }, () => {});
} else {
  // pg is the platform's dependency, not the dashboard's: load it from there.
  const { Client } = createRequire(new URL("../../foldrun-platform/src/db.ts", import.meta.url))("pg") as { Client: new (c: object) => { connect(): Promise<void>; query(sql: string): Promise<unknown>; end(): Promise<void> } };
  const u = new URL(url);
  const name = `oauth_app_${Date.now()}_${process.pid}`;
  const admin = new Client({ host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: u.pathname.slice(1) || "postgres" });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'`);
  await admin.end();
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}/${name}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = decodeURIComponent(u.password);
  process.env.FOLDRUN_SECRET_KEY ??= "test-install-key";
  process.env.FOLDRUN_OAUTH_APP_ON_DB = "1";
  await import("./oauth-app.test.ts");
}
