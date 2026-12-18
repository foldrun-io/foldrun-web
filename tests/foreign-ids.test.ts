// The routes that take an id of their own (not a workspace or run name):
// webhook subscriptions, invites, connected apps, repo connections, the
// assistant's conversations. authz-matrix.test.ts calls them with an id
// nobody has ("x"), which a stranger is refused whatever the code does; here
// each is aimed at a REAL id of account A. Another account's caller (B's
// owner session, B's admin key, the operator's own account) must get the
// same refusal it gets for an id that never existed — and A's thing must
// still be there afterwards. A's own admin reads it, so the id is real.
//
//   node --import ./tests/register.mjs --experimental-test-module-mocks --test tests/foreign-ids.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { A, B, WHO, IDS, TAG, DB, type Who } from "./authz-matrix-fixture.ts";
import { call, type Result } from "./authz-matrix-engine.ts";

const { createSubscription } = await import("../../foldrun-platform/src/webhook-subscriptions.ts");
const { saveConversation } = await import("../../foldrun-platform/src/assistant/conversations.ts");
const { bindGithubInstallation } = await import("../../foldrun-platform/src/repo-connections.ts");
const { mintInvite } = await import("../server/users.ts");
const { registerMachineClient } = await import("../server/mcp-oauth.ts");

const CANARY = `CANARY-FOREIGN-ID-${TAG}`;
const OWNER_EMAIL = `owner@${A.emailDomain}`;

const sub = await createSubscription(A.tenant, { url: "https://hooks.example.test/in", events: ["run.completed"], description: CANARY }, OWNER_EMAIL);
const invite = await mintInvite(A.tenant, "viewer", { email: `newhire-${TAG}@${A.emailDomain}`, by: { id: IDS.owner, email: OWNER_EMAIL } });
const convId = await saveConversation(A.tenant, { workspace: A.ws, owner: `user:${IDS.owner}`, messages: [{ role: "user", content: CANARY } as never], files: [] });
const repo = await bindGithubInstallation({ tenant: A.tenant, brand: "foldrun", installationId: `9${String(TAG.length)}${Date.now() % 100000}`, account: `acct-${TAG}`, accountType: "Organization", createdBy: OWNER_EMAIL });
const app = await registerMachineClient({ tenant: A.tenant, userId: IDS.owner, stay: null, email: OWNER_EMAIL, origin: "http://localhost:3900", name: `bot-${TAG}`, role: "editor", workspaces: null, readOnly: true, auth: "client_secret_basic" });

interface Case { label: string; method: string; path: string; real: string; fake: string; read?: { method: string; path: string }; owner?: Who }
const CASES: Case[] = [
  { label: "webhook subscription read", method: "GET", path: "/v1/webhooks/{id}", real: sub.subscription.id, fake: "whs_000000000000deadbeef0000" },
  { label: "webhook subscription change", method: "PATCH", path: "/v1/webhooks/{id}", real: sub.subscription.id, fake: "whs_000000000000deadbeef0000" },
  { label: "webhook subscription delete", method: "DELETE", path: "/v1/webhooks/{id}", real: sub.subscription.id, fake: "whs_000000000000deadbeef0000" },
  { label: "webhook deliveries", method: "GET", path: "/v1/webhooks/{id}/deliveries", real: sub.subscription.id, fake: "whs_000000000000deadbeef0000" },
  { label: "webhook test send", method: "POST", path: "/v1/webhooks/{id}/test", real: sub.subscription.id, fake: "whs_000000000000deadbeef0000" },
  { label: "invite revoke", method: "DELETE", path: "/v1/organization/invites/{id}", real: invite.id, fake: "0".repeat(32) },
  { label: "invite link", method: "POST", path: "/v1/organization/invites/{id}/link", real: invite.id, fake: "0".repeat(32) },
  { label: "invite resend", method: "POST", path: "/v1/organization/invites/{id}/resend", real: invite.id, fake: "0".repeat(32) },
  { label: "assistant conversation read", method: "GET", path: "/v1/assistant/conversations/{id}", real: convId, fake: "c_nobodyhasthisone1" },
  { label: "assistant conversation delete", method: "DELETE", path: "/v1/assistant/conversations/{id}", real: convId, fake: "c_nobodyhasthisone1" },
  { label: "repo connection delete", method: "DELETE", path: "/v1/repos/connections/{id}", real: repo.connection.id, fake: "rc_nobodyhasthisone1" },
  { label: "repo connection repos", method: "GET", path: "/v1/repos/connections/{id}/repos", real: repo.connection.id, fake: "rc_nobodyhasthisone1" },
  { label: "connected app read", method: "GET", path: "/v1/mcp/connections/{id}", real: app.grant, fake: "nobodyhasthis" },
  { label: "connected app revoke", method: "DELETE", path: "/v1/mcp/connections/{id}", real: app.grant, fake: "nobodyhasthis" },
];

const norm = (r: Result, ids: string[]) => ids.reduce((t, v) => t.split(v).join("<id>"), r.body).replace(/"?(at|t|ts|time|checkedAt|updatedAt|createdAt)"?:"[^"]*"/g, "");
const get = async (path: string, id: string, who: Who) => call({ method: "GET", path, params: { id }, who });

test("A's own admin reads each real id (so a refusal below is the stranger's, not a bad fixture)", async () => {
  for (const [path, id] of [["/v1/webhooks/{id}", sub.subscription.id], ["/v1/assistant/conversations/{id}", convId], ["/v1/mcp/connections/{id}", app.grant]] as const) {
    const who = path.includes("assistant") ? WHO.ownerSession : WHO.adminSession;
    const res = await get(path, id, who);
    assert.equal(res?.status, 200, `${path} as ${who.label}: ${res?.status} ${res?.body.slice(0, 120)}`);
  }
  const mine = await call({ method: "GET", path: "/v1/organization/invites", params: {}, who: WHO.adminSession });
  assert.ok(mine?.body.includes(invite.id), "the invite is listed for A");
});

test("another account's caller is refused A's real id exactly as it is for an id nobody has", async () => {
  const wrong: string[] = [];
  let n = 0;
  for (const c of CASES) {
    for (const who of [WHO.strangerSession, WHO.strangerKey, WHO.operatorSession]) {
      const real = await call({ method: c.method, path: c.path, params: { id: c.real }, who, body: c.method === "PATCH" ? { enabled: false } : undefined });
      const fake = await call({ method: c.method, path: c.path, params: { id: c.fake }, who, body: c.method === "PATCH" ? { enabled: false } : undefined });
      if (!real || !fake) { wrong.push(`${c.label}: no handler`); continue; }
      n++;
      const where = `${c.label} (${c.method} ${c.path}) as ${who.label}`;
      if (real.status < 400 || real.status >= 500) wrong.push(`${where}: ${real.status} ${real.body.slice(0, 100)}`);
      // Same status, same words: A's id is no more "there" than a nobody's.
      else if (real.status !== fake.status || norm(real, [c.real]) !== norm(fake, [c.fake])) wrong.push(`${where}: ${real.status} ${real.body.slice(0, 90)} vs nobody's ${fake.status} ${fake.body.slice(0, 90)}`);
      for (const s of [CANARY, sub.secret, A.tenant, `acct-${TAG}`, `bot-${TAG}`]) if (real.body.includes(s)) wrong.push(`${where}: A's data came back (${s.slice(0, 20)}…)`);
    }
  }
  assert.ok(n >= CASES.length * 3);
  assert.deepEqual(wrong, []);
});

test("and A's things are all still there after every one of those attempts", async () => {
  assert.equal((await get("/v1/webhooks/{id}", sub.subscription.id, WHO.adminSession))?.status, 200);
  assert.equal((await get("/v1/assistant/conversations/{id}", convId, WHO.ownerSession))?.status, 200);
  assert.equal((await get("/v1/mcp/connections/{id}", app.grant, WHO.adminSession))?.status, 200);
  const invites = await call({ method: "GET", path: "/v1/organization/invites", params: {}, who: WHO.adminSession });
  assert.ok(invites?.body.includes(invite.id));
  const repos = await call({ method: "GET", path: "/v1/repos/connections", params: {}, who: WHO.adminSession });
  if (repos && repos.status === 200) assert.ok(repos.body.includes(repo.connection.id), "the repo connection is still listed");
});

test("inside A, another member never reads the owner's assistant conversation", async () => {
  for (const who of [WHO.adminSession, WHO.editorSession, WHO.viewerSession]) {
    const res = await get("/v1/assistant/conversations/{id}", convId, who);
    assert.equal(res?.status, 404, `${who.label}: ${res?.status}`);
    assert.ok(!res?.body.includes(CANARY));
  }
});

// Conversations (sessions) keep their messages and owner in Postgres: on the file store the routes say 503, so this runs only with FOLDRUN_TEST_DATABASE_URL.
test("a stranger's own project of the same name sees none of A's session messages, owner or trust", { skip: !DB }, async () => {
  const { sendSessionMessage } = await import("../../foldrun-platform/src/session-messages.ts");
  const { registerSession } = await import("../../foldrun-platform/src/code-sessions.ts");
  const context = `ctx-${TAG}`;
  await registerSession({ tenant: A.tenant, workspace: A.ws, context, owner: `user:${IDS.owner}` });
  await sendSessionMessage({ tenant: A.tenant, workspace: A.ws, context, sender: `user:${IDS.owner}`, senderName: "owner", text: CANARY });
  const path = "/v1/projects/{workspace}/sessions/{context}";
  const own = await call({ method: "GET", path: `${path}/messages`, params: { workspace: A.ws, context }, who: WHO.adminSession });
  assert.equal(own?.status, 200);
  assert.ok(own?.body.includes(CANARY), "A's admin reads the message, so the id is real");
  const wrong: string[] = [];
  for (const who of [WHO.strangerSession, WHO.strangerKey, WHO.operatorSession, WHO.scopedKey]) {
    for (const [method, sub] of [["GET", "/messages"], ["GET", "/messages?sent=1"], ["GET", "/owner"], ["GET", "/trust"], ["POST", "/messages/take"]] as const) {
      const [p, q] = (path + sub).split("?");
      const res = await call({ method, path: p, params: { workspace: A.ws, context }, who, query: q, body: method === "POST" ? {} : undefined });
      if (!res) continue;
      for (const sec of [CANARY, `user:${IDS.owner}`, IDS.owner, B.tenant === A.tenant ? "" : A.tenant]) if (sec && res.body.includes(sec)) wrong.push(`${method} ${sub} as ${who.label}: A's ${sec.slice(0, 16)}… came back`);
    }
  }
  assert.deepEqual(wrong, []);
  const after = await call({ method: "GET", path: `${path}/messages`, params: { workspace: A.ws, context }, who: WHO.adminSession });
  assert.ok(after?.body.includes(CANARY), "still there, and not taken by the stranger's take");
});
