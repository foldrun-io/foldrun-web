// A person's linked GitHub / GitLab sign-ins (FOL-767): listed to the person
// (their session, or their own `foldrun login` key), removed only from a
// browser session, only their own; the last one kept where this install
// cannot mail a sign-in code; every removal audited.
//
//   node --import ./tests/register.mjs --test tests/sign-in-identities-route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-identities-route-"));
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_RESEND_API_KEY;
process.env.FOLDRUN_RUN_ISOLATION ??= "container";

const { createApiKey } = await import("../server/auth.ts");
const { createUser, mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const ids = await import("@/platform/sign-in-identities");
const route = await import("../app/v1/auth/identities/route.ts");
const { recentAudit } = await import("../server/audit.ts");

const PW = "a long and unusual passphrase 42!";
const tenant = "ident-co";
const me = await createUser("me@ident.test", PW, tenant, { request: "free" });
const other = await createUser("other@ident.test", PW, tenant, { joining: true, role: "editor" });
const cookie = `${SESSION_COOKIE}=${(await mintSession(me)).value}`;
const cli = (await createApiKey(tenant, "cli · laptop", me.email, undefined, "admin", null, { origin: "cli-login", expiresAt: new Date(Date.now() + 86_400_000) })).key;
const manual = (await createApiKey(tenant, "ci", me.email, undefined, "admin", null)).key;

const req = (o: { key?: string; cookie?: string; method?: string; body?: unknown }) =>
  new NextRequest("http://localhost:3900/v1/auth/identities", {
    method: o.method ?? "GET",
    headers: { ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), origin: "http://localhost:3900", "content-type": "application/json" },
    ...(o.body ? { body: JSON.stringify(o.body) } : {}),
  });

await ids.linkSignInIdentity("github", "1001", me.id, "octo");
await ids.linkSignInIdentity("gitlab:gitlab.com", "2002", me.id, "tanuki");
await ids.linkSignInIdentity("github", "3003", other.id, "someone");

test("the person lists their own links, by session or their own foldrun login; a hand-made key is refused", async () => {
  for (const r of [req({ cookie }), req({ key: cli })]) {
    const res = await route.GET(r);
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.deepEqual(body.identities.map((i: { provider: string; kind: string; host: string; login: string }) => [i.provider, i.kind, i.host, i.login]), [
      ["github", "github", "github.com", "octo"],
      ["gitlab:gitlab.com", "gitlab", "gitlab.com", "tanuki"],
    ]);
    assert.equal(body.keepsLast, true, "no mail key here: the last link is kept");
  }
  assert.equal((await route.GET(req({ key: manual }))).status, 401);
  assert.equal((await route.GET(req({}))).status, 401);
});

test("removing is the browser session's alone: every key, the person's own too, is refused", async () => {
  for (const key of [cli, manual]) {
    const res = await route.DELETE(req({ key, method: "DELETE", body: { provider: "github", subject: "1001" } }));
    assert.equal(res.status, 401);
  }
  assert.ok(await ids.findSignInIdentity("github", "1001"), "still linked");
});

test("only the person's own link goes; another person's, or one that is not a link, is a 404", async () => {
  assert.equal((await route.DELETE(req({ cookie, method: "DELETE", body: { provider: "github", subject: "3003" } }))).status, 404);
  assert.equal((await ids.findSignInIdentity("github", "3003"))?.userId, other.id);
  assert.equal((await route.DELETE(req({ cookie, method: "DELETE", body: { provider: "bitbucket", subject: "1" } }))).status, 404);
  assert.equal((await route.DELETE(req({ cookie, method: "DELETE", body: {} }))).status, 400);
});

test("without emailed codes one goes and the last is kept (409); each removal audited", async () => {
  const one = await route.DELETE(req({ cookie, method: "DELETE", body: { provider: "github", subject: "1001" } }));
  assert.equal(one.status, 200, await one.clone().text());
  assert.equal(await ids.findSignInIdentity("github", "1001"), null);
  const last = await route.DELETE(req({ cookie, method: "DELETE", body: { provider: "gitlab:gitlab.com", subject: "2002" } }));
  assert.equal(last.status, 409);
  assert.ok(await ids.findSignInIdentity("gitlab:gitlab.com", "2002"));

  // Where codes can be mailed (a database and a mail key) the route passes keepOne: false,
  // and the store lets the last one go (platform tests/sign-in-identities.test.ts).
  assert.equal(await ids.unlinkOwnSignInIdentity(me.id, "gitlab:gitlab.com", "2002", { keepOne: false }), true);
  assert.equal(await ids.findSignInIdentity("gitlab:gitlab.com", "2002"), null);
  const entries = (await recentAudit(tenant)).filter((e: { action: string }) => e.action === "identity.unlinked");
  assert.ok(entries.some((e: { detail?: { provider?: string; by?: string } }) => e.detail?.provider === "github" && e.detail?.by === "person"));
});
