import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import type { UserRecord } from "../server/users.ts";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-move-offers-"));
process.env.FOLDRUN_DATA = data;
process.env.FOLDRUN_SECRET_KEY = "project-move-offers-test";
delete process.env.FOLDRUN_DATABASE_URL;
delete process.env.FOLDRUN_REDIS_URL;
delete process.env.FOLDRUN_PROJECT_MOVE_OFFERS;
delete process.env.FOLDRUN_PROJECT_MOVE_EXECUTION;
delete process.env.FOLDRUN_RESEND_API_KEY;
delete process.env.FOLDRUN_CLOUDAGENT_RESEND_API_KEY;

const { mintSession, SESSION_COOKIE } = await import("../server/users.ts");
const { createApiKey } = await import("../server/auth.ts");
const { deliverProjectMoveNotices } = await import("../server/project-move-notices.ts");
const { readMove, saveMove } = await import("@/platform/project-move-offers");
const { POST: sendRoute } = await import("../app/v1/projects/[workspace]/move/route.ts");
const { POST: decisionRoute } = await import("../app/v1/organization/project-moves/[id]/decision/route.ts");
const { GET: detailRoute } = await import("../app/v1/organization/project-moves/[id]/route.ts");
const { GET: listRoute } = await import("../app/v1/organization/project-moves/route.ts");

const createdAt = new Date().toISOString();
const person = (id: string, tenant: string, owner = true): UserRecord => ({
  id, tenant, owner, role: owner ? undefined : "admin", email: `${id}@example.test`,
  createdAt, emailVerifiedAt: createdAt, hash: `hash-${id}`, salt: "test",
});
const source = person("source-owner", "source");
const target = person("target-owner", "target");
const sender = person("sender", "source", false);
const multiple = person("multiple", "first");
const fore = person("other", "other");
const people = [source, target, sender, fore, { ...multiple, also: [
  { id: "another-stay", tenant: "second", owner: true, createdAt },
] }];
const usersFile = path.join(data, "users.json");
const putUsers = (rows: unknown[]) => fs.writeFileSync(usersFile, JSON.stringify(rows));
putUsers(people);

const root = "https://example.test";
const listPath = "/v1/organization/project-moves";
const session = async (user: UserRecord, old = false) => ({
  cookie: `${SESSION_COOKIE}=${(await mintSession(user, null, old ? {
    continues: { expires: Date.now() + (30 * 24 - 1) * 3_600_000 },
  } : {})).value}`,
});
const sourceHeaders = await session(source);
const targetHeaders = await session(target);
const senderHeaders = await session(sender);
const foreignHeaders = await session(fore);
const folder = (project: string, tenant = "source") => path.join(data, tenant, "projects", project);
function project(project: string, tenant = "source") {
  fs.mkdirSync(folder(project, tenant), { recursive: true });
  fs.writeFileSync(path.join(folder(project, tenant), "AGENTS.md"), "# Test project\n");
}
const json = (headers: Record<string, string>, key?: string) => ({
  "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}), ...headers,
});
const send = (project: string, to: unknown, headers = sourceHeaders, key?: string, preview?: boolean) =>
  sendRoute(new NextRequest(`${root}/v1/projects/${project}/move`, { method: "POST", headers: json(headers, key),
    body: JSON.stringify({ to, preview }),
  }), { params: Promise.resolve({ workspace: project }) });
const read = (id: string, headers = sourceHeaders) => detailRoute(new NextRequest(`${root}${listPath}/${id}`, { headers }), { params: Promise.resolve({ id }) });
const list = (direction: string, headers = sourceHeaders) => listRoute(new NextRequest(`${root}${listPath}?direction=${direction}`, { headers }));
const decide = (id: string, action: string, headers: Record<string, string> = targetHeaders, body: Record<string, unknown> = {}, key?: string) =>
  decisionRoute(new NextRequest(`${root}${listPath}/${id}/decision`, { method: "POST", headers: json(headers, key),
    body: JSON.stringify({ action, ...body }),
  }), { params: Promise.resolve({ id }) });
const deliver = async () => {
  await deliverProjectMoveNotices();
  await deliverProjectMoveNotices();
};
const codeIs = async (res: Response, status: number, code: string) => {
  const body = await res.json();
  assert.equal(res.status, status, JSON.stringify(body));
  assert.equal(body.code ?? body.error?.code, code);
};
const idDestination = { organizationId: "target" };

async function offer(name: string, to = idDestination, headers = sourceHeaders) {
  project(name);
  const res = await send(name, to, headers);
  const body = await res.json();
  assert.equal(res.status, 202, JSON.stringify(body));
  assert.equal(res.headers.get("location"), `${listPath}/${body.id}`);
  return body as { id: string; status: string; expiresAt: string };
}

test("flag off leaves preview working, and older pins cannot send or read offers", async () => {
  project("off");
  await codeIs(await send("off", idDestination), 404, "feature_off");
  await codeIs(await decide("pm_" + "a".repeat(32), "accept"), 404, "feature_off");
  const legacy = { ...sourceHeaders, "foldrun-version": "2026-12-27" };
  for (const preview of [undefined, false]) {
    await codeIs(await send("off", idDestination, legacy, undefined, preview), 400, "move_preview_required");
  }
  putUsers(people.map((u) => u.id === source.id ? {
    ...u, also: [{ id: "preview-stay", tenant: target.tenant, role: "admin", createdAt }],
  } : u));
  try {
    assert.equal((await send("off", idDestination, legacy, undefined, true)).status, 200);
  } finally {
    putUsers(people);
  }
  process.env.FOLDRUN_PROJECT_MOVE_OFFERS = "1";
  for (const preview of [undefined, false]) {
    await codeIs(await send("off", idDestination, legacy, undefined, preview), 400, "move_preview_required");
  }
  await codeIs(await list("outgoing", legacy), 400, "version_required");
});

test("missing sources and a rate-limited sender leave the destination allowance available", async (t) => {
  const { rateLimitPeek } = await import("@/platform/cache");
  const { sessionMac } = await import("../server/session-mac.ts");
  const limited = person("limited-sender", "limited-source");
  const receiving = person("rate-target-owner", "rate-target");
  putUsers([...people, limited, receiving]);
  t.after(() => putUsers(people));
  const limitedHeaders = await session(limited);
  const to = { organizationId: receiving.tenant };
  for (let i = 0; i < 8; i++) await codeIs(await send("missing", to, limitedHeaders), 404, "project_not_found");
  project("exists", limited.tenant);
  for (let i = 0; i < 8; i++) await codeIs(await send("exists", to, limitedHeaders), 429, "rate_limited");
  const bucket = `project-move:destination:${sessionMac(JSON.stringify(to))}`;
  assert.equal((await rateLimitPeek(bucket, 12, 3600)).remaining, 12);
  project("allowed", fore.tenant);
  assert.equal((await send("allowed", to, foreignHeaders)).status, 202);
  assert.equal((await rateLimitPeek(bucket, 12, 3600)).remaining, 11);
});

test("match, miss and ambiguous email have the same sender receipt and status before consent", async (t) => {
  const cases = [
    ["matched", { ownerEmail: target.email }],
    ["missing", { ownerEmail: "missing@example.test" }],
    ["ambiguous", { ownerEmail: multiple.email }],
  ] as const;
  const mail: Array<{ to?: string; subject: string }> = [];
  process.env.FOLDRUN_RESEND_API_KEY = "test-mail";
  t.after(() => delete process.env.FOLDRUN_RESEND_API_KEY);
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    mail.push(JSON.parse(init.body as string));
    return new Response("{}", { status: 200 });
  });
  const receipts = await Promise.all(cases.map(async ([name, to]) => {
    project(name);
    const res = await send(name, to);
    assert.equal(res.status, 202);
    return res.json() as Promise<{ id: string; status: string; expiresAt: string }>;
  }));
  assert.equal(mail.length, 0);
  const sameReceipt = { id: "opaque", expiresAt: "seven days", status: "requested" };
  for (const receipt of receipts) {
    assert.ok(Math.abs(Date.parse(receipt.expiresAt) - Date.now() - 7 * 86_400_000) < 5000);
    assert.deepEqual({ ...receipt, id: "opaque", expiresAt: "seven days" }, sameReceipt);
  }
  await deliver();
  await deliver();
  await deliver();
  const privateMail = mail.filter((m) => m.to === multiple.email);
  assert.equal(privateMail.length, 1);
  assert.match(privateMail[0].subject, /Which organization/);
  assert.equal(mail.filter((m) => m.to === target.email).length, 1);
  assert.equal(mail.some((m) => m.to === "missing@example.test"), false);
  const incoming = await (await list("incoming", targetHeaders)).json();
  assert.deepEqual(incoming.moves.map((m: { id: string }) => m.id), [receipts[0].id]);
  for (const receipt of receipts) {
    const detail = await (await read(receipt.id)).json();
    assert.deepEqual(detail, { ...receipt, project: detail.project, direction: "outgoing" });
    await codeIs(await read(receipt.id, foreignHeaders), 404, "move_not_found");
  }
});

test("send replays the receipt, refuses key reuse and permits one active offer", async () => {
  project("replay");
  const first = await send("replay", idDestination, sourceHeaders, "same");
  const response = await first.json();
  const replay = await send("replay", idDestination, sourceHeaders, "same");
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(await replay.json(), response);
  await codeIs(await send("replay", { organizationId: "different" }, sourceHeaders, "same"), 422, "idempotency_mismatch");
  await codeIs(await send("replay", idDestination, senderHeaders), 409, "move_active");
  const result = await decide(response.id, "cancel", sourceHeaders, {}, "cancel");
  assert.equal(result.status, 200);
  assert.equal((await decide(response.id, "cancel", sourceHeaders, {}, "cancel")).headers.get("idempotent-replayed"), "true");
  await codeIs(await decide(response.id, "confirm_name", sourceHeaders, { reviewVersion: "a".repeat(64) }, "cancel"), 422, "idempotency_mismatch");
});

test("expiry is the same across sides and an expired offer releases its active slot", async () => {
  const { id } = await offer("expired", idDestination, senderHeaders);
  await deliver();
  const stored = (await readMove(id))!;
  await saveMove(stored, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  await codeIs(await decide(id, "decline"), 410, "move_expired");
  await codeIs(await decide(id, "cancel", senderHeaders), 410, "move_expired");
  await codeIs(await read(id, foreignHeaders), 404, "move_not_found");
  assert.equal((await (await read(id)).json()).status, "expired");
  assert.notEqual((await offer("expired", idDestination, senderHeaders)).id, id);
});

test("accept rejects changed impact, a stale sign-in, keys, and a sender who lost standing", async () => {
  const { id } = await offer("review", idDestination, senderHeaders);
  await deliver();
  const review = await (await read(id, targetHeaders)).json();
  assert.ok(review.reviewVersion);
  assert.equal(review.impact.some((item: { names?: string[] }) => item.names), false);
  await codeIs(await decide(id, "accept", await session(target, true), { reviewVersion: review.reviewVersion }), 401, "fresh_sign_in_required");
  const cli = await createApiKey("target", "cli", target.email, undefined, "admin", null, { origin: "cli-login" });
  assert.equal((await decide(id, "accept", { authorization: `Bearer ${cli.key}` }, { reviewVersion: review.reviewVersion })).status, 401);
  fs.writeFileSync(path.join(folder("review"), "AGENTS.md"), "# Change the impact size substantially\n");
  await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion }), 409, "stale_review");

  putUsers(people.map((u) => u.id === sender.id ? { ...sender, role: "viewer" } : u));
  try {
    const current = await (await read(id, targetHeaders)).json();
    await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: current.reviewVersion }), 403, "move_membership_changed");
  } finally {
    putUsers(people);
  }
});

test("rename needs consent to the reviewed name, and only one racing decision wins", async () => {
  const { id } = await offer("rename", idDestination, senderHeaders);
  project("rename", "target");
  await deliver();
  let detail = await (await read(id, targetHeaders)).json();
  await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: detail.reviewVersion }), 409, "move_name_conflict");
  let res = await decide(id, "propose_name", targetHeaders, { projectName: "new-name" });
  assert.equal(res.status, 200, await res.clone().text());
  detail = await (await read(id, targetHeaders)).json();
  assert.equal(detail.status, "awaiting_name_confirmation");
  await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: detail.reviewVersion }), 409, "stale_review");
  const senderView = await (await read(id, senderHeaders)).json();
  assert.equal(senderView.targetProject, "new-name");
  assert.equal("capacity" in senderView, false);
  res = await decide(id, "confirm_name", senderHeaders, { reviewVersion: senderView.reviewVersion });
  assert.equal(res.status, 200, await res.clone().text());

  const race = await Promise.all([
    decide(id, "accept", targetHeaders, { reviewVersion: detail.reviewVersion }, "accept"),
    decide(id, "decline", targetHeaders, {}, "decline"),
  ]);
  assert.equal(race.filter((r) => r.ok).length, 1);
  assert.equal(race.filter((r) => r.status === 409).length, 1);
  const saved = (await readMove(id))!;
  assert.equal(saved.targetProject, "new-name");
  assert.ok(["accepted", "declined"].includes(saved.status));
  const replay = saved.status === "accepted"
    ? await decide(id, "accept", targetHeaders, { reviewVersion: detail.reviewVersion }, "accept")
    : await decide(id, "decline", targetHeaders, {}, "decline");
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.equal(fs.existsSync(folder("new-name", "target")), false);
  fs.renameSync(folder("rename"), folder("renamed-locally"));
  assert.equal((await (await read(id, senderHeaders)).json()).status, saved.status);
  assert.equal((await (await read(id, targetHeaders)).json()).status, saved.status);
});


test("accept refuses while a rename or delete of either project is still pending", async () => {
  const { saveProjectOperation, finishProjectOperation } = await import("@/platform/project-lifecycle");
  const { id } = await offer("stalled", idDestination, senderHeaders);
  await deliver();
  const review = await (await read(id, targetHeaders)).json();
  // A delete that stopped half way keeps its mark after its lock is gone.
  const stalled = { id: "op-stalled", tenant: "source", project: "stalled", to: null, actor: source.id, webhookFlows: [], phase: "delete-files" };
  saveProjectOperation(stalled);
  try {
    await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion }), 409, "move_blocked");
  } finally {
    finishProjectOperation(stalled);
  }
  // A rename in the destination onto the name the move would take.
  const renaming = { id: "op-renaming", tenant: "target", project: "elsewhere", to: "stalled", actor: target.id, webhookFlows: [], phase: "copy" };
  saveProjectOperation(renaming);
  try {
    await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion }), 409, "move_blocked");
  } finally {
    finishProjectOperation(renaming);
  }
  assert.equal((await readMove(id))?.status, "requested");
  const accepted = await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion });
  assert.equal(accepted.status, 202, await accepted.clone().text());
});

test("accept saves consent without creating a destination project", async () => {
  const { id } = await offer("accepted", idDestination, senderHeaders);
  await deliver();
  const review = await (await read(id, targetHeaders)).json();
  const result = await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion }, "accept-only");
  assert.equal(result.status, 202, await result.clone().text());
  assert.deepEqual(await result.json(), { id, status: "accepted" });
  const row = await readMove(id);
  assert.equal(row?.acceptedBy, target.id);
  assert.equal(row?.acceptedReview, review.reviewVersion);
  assert.ok(fs.existsSync(folder("accepted")));
  assert.ok(!fs.existsSync(folder("accepted", "target")));
  await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion, execute: true }, "execute-later"),
    409, "move_state_conflict");
});

test("CloudAgent's offer notice uses Persian, its branded sign-in link and a stable delivery key", async (t) => {
  await deliver();
  const { setNewTeamBrand } = await import("@/platform/team-brand");
  const local = person("ca-sender", "ca-source");
  const recipient = person("ca-owner", "ca-target");
  putUsers([...people, local, recipient]);
  await setNewTeamBrand(local.tenant, "cloudagent");
  await setNewTeamBrand(recipient.tenant, "cloudagent");
  process.env.FOLDRUN_RESEND_API_KEY = "test-cloudagent-mail";
  process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL = "https://cloudagent.example.test";
  process.env.FOLDRUN_CLOUDAGENT_HOSTS = "cloudagent.example.test";
  t.after(() => {
    putUsers(people);
    delete process.env.FOLDRUN_RESEND_API_KEY;
    delete process.env.FOLDRUN_CLOUDAGENT_PUBLIC_URL;
    delete process.env.FOLDRUN_CLOUDAGENT_HOSTS;
  });
  const mail: Array<{ to: string; subject: string; text: string; key: string | null }> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    mail.push({ ...JSON.parse(init.body as string), key: new Headers(init.headers).get("idempotency-key") });
    return new Response("{}", { status: 200 });
  });
  project("cloudagent", local.tenant);
  const response = await send("cloudagent", { organizationId: recipient.tenant }, await session(local));
  assert.equal(response.status, 202, await response.clone().text());
  const { id } = await response.json();
  await deliver();
  await deliver();
  const sent = mail.filter((m) => m.to === recipient.email);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /پیشنهاد انتقال پروژه در CloudAgent/);
  assert.match(sent[0].text, /سازمان «ca-source»/);
  assert.ok(sent[0].text.includes(`https://cloudagent.example.test/login?next=${encodeURIComponent(`/dashboard/inbox?move=${id}`)}`));
  assert.match(sent[0].key ?? "", /^project-move-[a-f0-9]{64}$/);
});

test("offer and name confirmation reach the receiving admins on the sender's move allowance", async (t) => {
  await deliver();
  const { platformMailAllowance, sendMail } = await import("@/lib/mail");
  const from = person("notice-sender", "notice-source");
  const owner = person("notice-owner", "notice-target");
  const admin = person("notice-admin", owner.tenant, false);
  const unverified = { ...person("notice-unverified", owner.tenant, false), emailVerifiedAt: undefined };
  putUsers([...people, from, owner, admin, unverified]);
  const key = "test-move-allowance";
  process.env.FOLDRUN_RESEND_API_KEY = key;
  t.after(() => {
    putUsers(people);
    delete process.env.FOLDRUN_RESEND_API_KEY;
  });
  const mail: Array<{ to: string; subject: string }> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    mail.push(JSON.parse(init.body as string));
    return new Response("{}", { status: 200 });
  });
  const inviteAllowance = platformMailAllowance(owner.tenant, "invites", key);
  const moveAllowance = platformMailAllowance(from.tenant, "project-moves", key);
  const fromHeaders = await session(from);
  const adminHeaders = await session(admin);
  project("move-notices", from.tenant);
  const response = await send("move-notices", { organizationId: owner.tenant }, fromHeaders);
  assert.equal(response.status, 202, await response.clone().text());
  const { id } = await response.json();
  await deliver();
  assert.deepEqual(mail.filter((m) => /move offer/.test(m.subject)).map((m) => m.to).sort(), [admin.email, owner.email]);

  assert.equal((await decide(id, "propose_name", adminHeaders, { projectName: "new-desk" })).status, 200);
  await deliver();
  const { reviewVersion } = await (await read(id, fromHeaders)).json();
  assert.equal((await decide(id, "confirm_name", fromHeaders, { reviewVersion })).status, 200);
  await deliver();
  assert.deepEqual(mail.filter((m) => /name confirmed/.test(m.subject)).map((m) => m.to).sort(), [admin.email, owner.email]);
  assert.equal(platformMailAllowance(owner.tenant, "invites", key), inviteAllowance);
  assert.equal(platformMailAllowance(from.tenant, "project-moves", key), moveAllowance - 6);

  const invited = await sendMail({
    tenant: owner.tenant, mail: { key, from: "example@example.test" }, to: "invitee@example.test",
    subject: "Invite", text: "body", category: "invites", face: null,
  });
  assert.ok(invited.ok);
  assert.equal(platformMailAllowance(owner.tenant, "invites", key), inviteAllowance - 1);
});

test("execution on refuses a file-backed project before accepting", async () => {
  const { id } = await offer("local-execution", idDestination, sourceHeaders);
  await deliver();
  process.env.FOLDRUN_PROJECT_MOVE_EXECUTION = "1";
  try {
    const review = await (await read(id, targetHeaders)).json();
    assert.equal(review.executionAvailable, false);
    assert.equal(review.executionBlocker, "unsupported_layout");
    await codeIs(await decide(id, "accept", targetHeaders, { reviewVersion: review.reviewVersion, execute: true }), 422, "unsupported_project_data");
    assert.equal((await readMove(id))?.status, "requested");
    const pinned = { ...targetHeaders, "foldrun-version": "2026-12-28" };
    assert.equal((await (await decide(id, "accept", pinned, { reviewVersion: review.reviewVersion })).json()).status, "accepted");
    assert.equal((await readMove(id))?.execution, undefined);
    assert.equal((await (await decide(id, "cancel", sourceHeaders)).json()).status, "cancelled");
  } finally {
    delete process.env.FOLDRUN_PROJECT_MOVE_EXECUTION;
  }
});

test("cutover rejects a destination roster changed after the review", async () => {
  const { assertMoveRoster } = await import("../server/project-move-offers.ts");
  const { id } = await offer("locked-roster");
  await deliver();
  const stored = (await readMove(id))!;
  const accepted = { ...stored, execution: { phase: "verified" as const, startedAt: Date.now(), roster: [[target.id, "owner"]] } };
  assert.doesNotThrow(() => assertMoveRoster(accepted, people));
  const granted = { ...sender, tenant: "target", owner: false, role: "editor" as const, workspaces: ["locked-roster"] };
  assert.throws(() => assertMoveRoster(accepted, [...people, granted]), { code: "move_target_changed" });
  const reviewed = { ...accepted, execution: { ...accepted.execution, roster: [[target.id, "owner"], [sender.id, "editor"]].sort() } };
  assert.throws(() => assertMoveRoster(reviewed, [...people, { ...granted, role: "admin" }]), { code: "move_target_changed" });
});

test("execution admits storage overage when the destination has a project slot", async () => {
  const { assertMoveCapacity } = await import("../server/project-move-offers.ts");
  const capacity = {
    projects: { used: 1, limit: 2, fits: true, nameAvailable: true },
    storage: { usedBytes: 90, incomingBytes: 20, projectedBytes: 110, includedBytes: 100, withinAllowance: false },
  };
  assert.doesNotThrow(() => assertMoveCapacity(capacity));
  assert.throws(() => assertMoveCapacity({ ...capacity, projects: { ...capacity.projects, fits: false } }), { status: 402 });
});

test("send needs a fresh browser sign-in and tells every source owner and admin", async (t) => {
  await deliver();
  const cli = await createApiKey("source", "cli", source.email, undefined, "admin", null, { origin: "cli-login" });
  project("send-proof");
  await codeIs(await send("send-proof", idDestination, { authorization: `Bearer ${cli.key}` } as unknown as typeof sourceHeaders), 401, "fresh_sign_in_required");
  await codeIs(await send("send-proof", idDestination, await session(source, true)), 401, "fresh_sign_in_required");

  const key = "test-move-requested";
  process.env.FOLDRUN_RESEND_API_KEY = key;
  t.after(() => { delete process.env.FOLDRUN_RESEND_API_KEY; });
  const mail: Array<{ to: string; subject: string }> = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    mail.push(JSON.parse(init.body as string));
    return new Response("{}", { status: 200 });
  });
  const res = await send("send-proof", idDestination, senderHeaders);
  assert.equal(res.status, 202, await res.clone().text());
  await deliver();
  assert.deepEqual(mail.filter((m) => /move requested/.test(m.subject)).map((m) => m.to).sort(), [sender.email, source.email].sort());
});
