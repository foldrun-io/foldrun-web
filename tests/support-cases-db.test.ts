// The support doors (/v1/support-cases, 26 Dec 2026) against a real Postgres: who reads which case, by session and by key;
// files as downloads; close with "was it solved?" and open again; the mail to the operators and to the person. That an
// install which is not hosted has no such door is authz-matrix.test.ts's.
//
//   FOLDRUN_TEST_DATABASE_URL=postgres://foldrun:test@localhost:55432/foldrun \
//     node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/support-cases-db.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const url = process.env.FOLDRUN_TEST_DATABASE_URL;
const opts = { skip: url ? false : "set FOLDRUN_TEST_DATABASE_URL to run against Postgres" };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-support-"));
process.env.FOLDRUN_DATA = DATA;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_REDIS_URL;
for (const k of ["DISABLE_WORKER", "DISABLE_SCHEDULER", "SKIP_BREACH_CHECK", "OPEN_SIGNUP"]) process.env[`FOLDRUN_${k}`] = "1";
process.env.FOLDRUN_RUN_ISOLATION = "container";
process.env.FOLDRUN_SECRET_KEY ??= "support-cases-key";
process.env.FOLDRUN_RESEND_API_KEY = "re_test";
process.env.FOLDRUN_SUPPORT_ANSWER_HOURS_HIGH = "12";
if (url) {
  const u = new URL(url);
  process.env.FOLDRUN_DATABASE_URL = `${u.protocol}//${u.username}@${u.host}${u.pathname}`;
  process.env.FOLDRUN_DATABASE_PASSWORD = u.password;
} else delete process.env.FOLDRUN_DATABASE_URL;

/** Every mail that would have gone: nothing leaves this test. */
const mails: { to: string[]; subject: string; text: string }[] = [];
let mailDown = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (to: RequestInfo | URL, init?: RequestInit) => {
  if (!String(to instanceof Request ? to.url : to).includes("api.resend.com")) return realFetch(to, init);
  if (mailDown) return Response.json({ message: "down" }, { status: 422 });
  const m = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
  mails.push({ to: [m.to].flat(), subject: m.subject, text: m.text });
  return Response.json({ id: "mail" });
}) as typeof fetch;

const { registerPlatform } = await import("../../foldrun-core/src/platform.ts");
const { NextRequest } = await import("next/server");
const doors = {
  list: await import("../app/v1/support-cases/route.ts"),
  one: await import("../app/v1/support-cases/[id]/route.ts"),
  messages: await import("../app/v1/support-cases/[id]/messages/route.ts"),
  close: await import("../app/v1/support-cases/[id]/close/route.ts"),
  reopen: await import("../app/v1/support-cases/[id]/reopen/route.ts"),
  file: await import("../app/v1/support-cases/[id]/files/[fileId]/route.ts"),
};
const cases = await import("@/platform/support-cases");
const { sql } = await import("@/platform/orm");
const { db, migrate, ormRequired } = await import("@/platform/db");
const n = Date.now().toString(36), T = `sup${n}`, T2 = `oth${n}`, at = (who: string) => `${who}-${n}@example.test`;
if (url) await migrate();
after(async () => {
  if (url) {
    for (const t of [T, T2]) await cases.deleteTenantCases(t);
    await ormRequired().execute(sql`DELETE FROM console_operators WHERE id = ${`op_${n}`}`);
    await db()?.end();
  }
  globalThis.fetch = realFetch;
  fs.rmSync(DATA, { recursive: true, force: true });
});

let sent = 0;
const req = (method: string, p: string, key: string | null, body?: unknown) =>
  new NextRequest(`http://localhost/v1/support-cases${p}`, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(method === "GET" ? {} : { "content-type": "application/json", "idempotency-key": `s-${n}-${++sent}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = <P extends object>(params: P) => ({ params: Promise.resolve(params) });
const json = async (r: Response, status: number) => { const b = await r.json(); assert.equal(r.status, status, JSON.stringify(b)); return b; };
const good = { subject: "A run stopped", category: "agents", severity: "high", body: "It stopped at step 2." };

test("a case, from the member who opens it to the answer and back", opts, async () => {
  registerPlatform({ edition: () => "hosted" });
  const { createApiKey } = await import("../server/auth.ts");
  const { createUser, setEmailVerified } = await import("../server/users.ts");
  const ana1 = await createUser(at("ana"), "a long enough password 1!", T, { request: "free" });
  const ben = await createUser(at("ben"), "a long enough password 1!", T, { joining: true, role: "viewer" });
  const cat = await createUser(at("cat"), "a long enough password 1!", T2, { request: "free" });
  for (const u of [ana1, ben, cat]) await setEmailVerified(u.id);
  const cli = { origin: "cli-login" as const };
  const key = async (t: string, who: string, role: "admin" | "viewer", extra?: typeof cli, projects: string[] | null = null) => (await createApiKey(t, `${who} ${++sent}`, at(who), undefined, role, projects, extra)).key;
  const ana = await key(T, "ana", "admin", cli), benLaptop = await key(T, "ben", "viewer", cli), benDesktop = await key(T, "ben", "viewer", cli);
  const ci = await key(T, "ben", "viewer"), robot = await key(T, "ana", "admin"), narrow = await key(T, "ana", "admin", undefined, ["one"]), stranger = await key(T2, "cat", "admin", cli);
  await ormRequired().execute(sql`INSERT INTO console_operators (id, email, role, created_by) VALUES (${`op_${n}`}, ${at("op")}, 'operator', 'test')`);

  assert.equal((await doors.list.GET(req("GET", "", null))).status, 401);
  assert.match(JSON.stringify(await json(await doors.list.POST(req("POST", "", benLaptop, { ...good, category: "x" })), 400)), /category is one of/);
  const { case: k } = await json(await doors.list.POST(req("POST", "", benLaptop, { ...good, files: [{ name: "log.txt", type: "text/plain", data: Buffer.from("line 1").toString("base64") }] })), 201);
  assert.deepEqual([k.status, k.severity, k.openedBy], ["open", "high", at("ben")]);
  assert.ok(Math.abs(Date.parse(k.answerDueAt) - Date.now() - 12 * 3_600_000) < 60_000);
  const told = mails.find((m) => m.to.includes(at("op")));
  assert.ok(told && told.subject.includes(`#${k.number}`) && told.text.includes(good.body), "the operators are told");

  // His other computer is him; the admin reads all; a hand-made key (an admin's too), an admin of one project and another organization read nothing.
  const file = (await json(await doors.one.GET(req("GET", `/${k.id}`, benDesktop), ctx({ id: k.id })), 200)).messages[0].files[0];
  await json(await doors.one.GET(req("GET", `/${k.id}`, ana), ctx({ id: k.id })), 200);
  const got = await doors.file.GET(req("GET", `/${k.id}/files/${file.id}`, ana), ctx({ id: k.id, fileId: file.id }));
  assert.deepEqual([got.status, await got.text(), got.headers.get("x-content-type-options")], [200, "line 1", "nosniff"]);
  assert.match(got.headers.get("content-disposition")!, /^attachment;.*log\.txt/);
  for (const other of [ci, robot, narrow, stranger]) {
    assert.deepEqual((await json(await doors.list.GET(req("GET", "", other)), 200)).cases, []);
    await json(await doors.one.GET(req("GET", `/${k.id}`, other), ctx({ id: k.id })), 404);
    await json(await doors.file.GET(req("GET", `/${k.id}/files/${file.id}`, other), ctx({ id: k.id, fileId: file.id })), 404);
    await json(await doors.messages.POST(req("POST", `/${k.id}/messages`, other, { body: "x" }), ctx({ id: k.id })), 404);
    await json(await doors.close.POST(req("POST", `/${k.id}/close`, other, {}), ctx({ id: k.id })), 404);
  }

  // Support answers: he is told at his own address, without who answered.
  const { tellCustomer } = await import("../server/support-cases.ts");
  const answered = await cases.operatorReply(at("op"), k.id, { body: "Try it again now.", files: [], internal: false });
  await tellCustomer(answered, "Try it again now.");
  const mail = mails.at(-1)!;
  assert.deepEqual(mail.to, [at("ben")]);
  assert.ok(mail.text.includes("Try it again now.") && mail.text.includes(`/dashboard/help/cases/${k.id}`) && !mail.text.includes(at("op")));
  assert.equal(answered.userId, ben.id);

  const closed = (await json(await doors.close.POST(req("POST", `/${k.id}/close`, benLaptop, { solved: true }), ctx({ id: k.id })), 200)).case;
  assert.deepEqual([closed.status, closed.solved], ["closed", true]);
  const before = mails.length;
  assert.equal((await json(await doors.reopen.POST(req("POST", `/${k.id}/reopen`, benLaptop, {}), ctx({ id: k.id })), 200)).case.status, "open");
  assert.equal(mails.length, before + 1, "whose case it is, is told that it waits again");
  await json(await doors.reopen.POST(req("POST", `/${k.id}/reopen`, benLaptop, {}), ctx({ id: k.id })), 200);
  assert.equal(mails.length, before + 1, "opening an open case tells nobody");
  await json(await doors.messages.POST(req("POST", `/${k.id}/messages`, benLaptop, { body: "Still stops" }), ctx({ id: k.id })), 201);
  assert.equal(mails.at(-1)!.to[0], at("op"));

  // A mail that cannot go never undoes what was saved, and is said in the log.
  const said: string[] = [], real = console.error;
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  mailDown = true;
  try { await json(await doors.messages.POST(req("POST", `/${k.id}/messages`, benLaptop, { body: "And now?" }), ctx({ id: k.id })), 201); await tellCustomer(answered, "x"); } finally { mailDown = false; console.error = real; }
  for (const event of ["support.operators_not_told", "support.customer_not_told"]) assert.ok(said.some((l) => l.includes(event)), `${event}: ${said.join("\n")}`);

  // Past the hour's limit: 429 with when to come back, and the same key is taken afterwards.
  const { rateLimit, rateLimitReset } = await import("@/platform/cache");
  const hour = `support-case:user:${ben.id}`;
  for (let i = 0; i < 60; i++) await rateLimit(hour, 60, 3600);
  const late = () => { const r = req("POST", `/${k.id}/messages`, benLaptop, { body: "Once more" }); r.headers.set("idempotency-key", `late-${n}`); return r; };
  const slow = await doors.messages.POST(late(), ctx({ id: k.id }));
  assert.equal(slow.status, 429);
  assert.ok(Number(slow.headers.get("retry-after")) > 0 && !slow.headers.has("x-foldrun-no-replay"));
  await rateLimitReset(hour);
  await json(await doors.messages.POST(late(), ctx({ id: k.id })), 201);

  // One request sent twice is one case.
  const same = () => { const r = req("POST", "", benLaptop, good); r.headers.set("idempotency-key", `twice-${n}`); return r; };
  const [a, b] = [await json(await doors.list.POST(same()), 201), await json(await doors.list.POST(same()), 201)];
  assert.equal(a.case.id, b.case.id);
  const page = await json(await doors.list.GET(req("GET", "?limit=1", ana)), 200);
  assert.deepEqual([page.cases.length, page.more], [1, true]);
  await json(await doors.list.GET(req("GET", "?limit=0x", ana)), 400);
  await json(await doors.list.GET(req("GET", "?status=lost", ana)), 400);
});
