// Getting started: every step derived from the account's real state, the
// order kept, the next step the first not done; and the route, with a
// person's dismissal kept in their prefs.
//
//   node --import ./tests/register.mjs --test tests/onboarding.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Own model keys are what these tests are about: allowed here (models.byok,
// off by default since 22 Nov 2026; tests/byok-off.test.ts has it off).
process.env.FOLDRUN_BYOK = "1";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-onboarding-"));
delete process.env.FOLDRUN_DEV_NO_AUTH;
delete process.env.FOLDRUN_DATABASE_URL;
const { onboardingSteps } = await import("../components/onboarding-model.ts");
const { onboardingFacts } = await import("../server/onboarding.ts");
const { NextRequest } = await import("next/server");
const { GET, PATCH } = await import("../app/v1/me/onboarding/route.ts");
const { createApiKey } = await import("../server/auth.ts");
const { createUser, mintSession, SESSION_COOKIE, findUserById } = await import("../server/users.ts");
const { deployWorkspace } = await import("@/lib/deploy");

const { registerPlatform, platform } = await import("@/lib/platform");
const { setSecret } = await import("@/lib/secrets");
const { ACCOUNT_MODEL_SECRETS } = await import("@/lib/model-credential");

const empty = { model: null, workspaces: [], agentAuthored: false, runs: 0, completedRuns: 0, secrets: 0, triggers: 0, members: 1, billing: null, cli: false };

test("a new account: nothing done, the workspace first, billing absent where it is not asked for", () => {
  const o = onboardingSteps(empty);
  assert.equal(o.done, 0);
  assert.equal(o.total, 8);
  assert.equal(o.next?.id, "workspace");
  assert.ok(!o.steps.some((s) => s.id === "billing"));
  assert.equal(o.complete, false);
});

test("billing is a step when the plan asks for one; links point into the first workspace", () => {
  const o = onboardingSteps({ ...empty, workspaces: ["sales"], billing: { done: false } });
  assert.equal(o.total, 9);
  assert.equal(o.done, 1);
  assert.equal(o.next?.id, "agent");
  assert.equal(o.steps.find((s) => s.id === "run")?.href, "/dashboard/sales/flows");
});

test("the next step is the first not done, in order, even when later ones are done", () => {
  const o = onboardingSteps({ ...empty, workspaces: ["a"], agentAuthored: true, runs: 3, completedRuns: 0, secrets: 2, cli: true });
  assert.equal(o.next?.id, "success");
  assert.equal(o.done, 5);
});

test("everything done: complete, no next", () => {
  const o = onboardingSteps({ model: { done: true }, workspaces: ["a"], agentAuthored: true, runs: 1, completedRuns: 1, secrets: 1, triggers: 1, members: 2, billing: { done: true }, cli: true });
  assert.equal(o.complete, true);
  assert.equal(o.next, null);
  assert.equal(o.done, o.total);
});

test("an account that must bring a model key is asked for it first", () => {
  const o = onboardingSteps({ ...empty, model: { done: false } });
  assert.equal(o.total, 9);
  assert.equal(o.steps[0].id, "model");
  assert.equal(o.next?.id, "model");
  assert.equal(o.next?.href, "/dashboard/settings?tab=models#provider");
  assert.match(o.next?.cli ?? "", /^foldrun organization model set /);
  const set = onboardingSteps({ ...empty, model: { done: true } });
  assert.equal(set.next?.id, "workspace");
  assert.equal(set.done, 1);
});

test("the model fact follows what the runner would do: platform, none, own key, account provider block", async () => {
  const prev = platform.platformKeyAllowed;
  registerPlatform({ platformKeyAllowed: (t) => t !== "cust" && t !== "gw" });
  try {
    assert.equal((await onboardingFacts("operator")).model, null, "an account on the platform's credential is not asked");
    assert.deepEqual((await onboardingFacts("cust")).model, { done: false });
    setSecret("cust", ACCOUNT_MODEL_SECRETS.key, "sk-ant-api03-test-key-0000");
    assert.deepEqual((await onboardingFacts("cust")).model, { done: true });
    const dir = path.join(process.env.FOLDRUN_DATA!, "gw");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "---\nprovider:\n  base_url: https://gateway.example.com\n  token: ${GW_TOKEN}\n---\n\nShared.\n");
    assert.deepEqual((await onboardingFacts("gw")).model, { done: true }, "an account-wide provider: block is a key");
  } finally {
    registerPlatform({ platformKeyAllowed: prev });
  }
});

const AGENTS = "---\nname: desk\n---\n\nA desk.\n";
const AGENT = "---\nname: writer\ndescription: writes\n---\n\nWrite.\n";
const FLOW = "---\nname: daily\ntrigger: schedule\nschedule: \"0 9 * * *\"\n---\n\n1. [[writer]] — write\n";

test("facts from a fixture account: workspace, a deployed agent, a schedule, a key, a completed run", async () => {
  const before = await onboardingFacts("fixture");
  assert.deepEqual(before.workspaces, []);
  deployWorkspace("fixture", "desk", [{ path: "AGENTS.md", content: AGENTS }, { path: "agents/writer/agent.md", content: AGENT }], { by: "a@b.c", message: "made" });
  assert.equal((await onboardingFacts("fixture")).agentAuthored, false, "the first revision is the workspace being made, its example agent included");
  deployWorkspace("fixture", "desk", [
    { path: "AGENTS.md", content: AGENTS },
    { path: "agents/writer/agent.md", content: AGENT + "\nAnd edit.\n" },
    { path: "flows/daily.md", content: FLOW },
  ], { by: "a@b.c", message: "an agent" });
  const runDir = path.join(process.env.FOLDRUN_DATA!, "fixture/workspaces/desk/runs");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "r1.json"), JSON.stringify({ id: "r1", flow: "daily", status: "completed", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [] }));
  await createApiKey("fixture", "cli · laptop", "a@b.c", undefined, "admin", null);
  const f = await onboardingFacts("fixture");
  assert.deepEqual(f.workspaces, ["desk"]);
  assert.equal(f.agentAuthored, true);
  assert.equal(f.triggers, 1);
  assert.equal(f.cli, true);
  assert.equal(f.runs, 1);
  assert.equal(f.completedRuns, 1);
  assert.equal(f.secrets, 0);
});

test("the route: a key reads the steps; a person hides and brings back the card", async () => {
  const { key } = await createApiKey("acme", "ci", "ci@acme.test", undefined, "admin", null);
  const byKey = await GET(new NextRequest("http://x/v1/me/onboarding", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal(byKey.status, 200);
  const body = await byKey.json();
  assert.equal(body.dismissed, false);
  assert.ok(Array.isArray(body.steps) && body.next.id === "workspace");

  const keyPatch = await PATCH(new NextRequest("http://x/v1/me/onboarding", { method: "PATCH", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ dismissed: true }) }));
  assert.equal(keyPatch.status, 401, "a key is nobody; hiding is a person's");

  const user = await createUser("owner@acme.test", "Qz8-vmT2-plx9-Wr4k-onb", "acme2", { request: "free" });
  const { value } = await mintSession(user);
  const cookie = `${SESSION_COOKIE}=${value}`;
  const patch = (dismissed: unknown) =>
    PATCH(new NextRequest("http://x/v1/me/onboarding", { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ dismissed }) }));
  assert.equal((await patch("yes")).status, 400);
  assert.equal((await patch(true)).status, 200);
  assert.ok((await findUserById(user.id))?.prefs?.onboardingDismissedAt);
  const read = await (await GET(new NextRequest("http://x/v1/me/onboarding", { headers: { cookie } }))).json();
  assert.equal(read.dismissed, true);
  assert.equal((await patch(false)).status, 200);
  assert.equal((await findUserById(user.id))?.prefs ?? null, null);
});

const { welcomeFlow, welcomeAfter } = await import("../components/onboarding-model.ts");

test("a hidden step still counts, ticks itself, and is passed over for what the card offers next", () => {
  const o = onboardingSteps(empty, ["workspace", "nonsense"]);
  assert.equal(o.next?.id, "workspace", "next is the account's, whatever a person hid");
  assert.equal(o.upNext?.id, "agent", "upNext skips what this person hid");
  assert.deepEqual(o.hidden, ["workspace"]);
  assert.equal(o.steps.find((s) => s.id === "workspace")?.hidden, true);
  assert.equal(o.total, 8);
  const done = onboardingSteps({ ...empty, workspaces: ["a"] }, ["workspace"]);
  assert.equal(done.steps.find((s) => s.id === "workspace")?.done, true, "hidden and done");
  const all = onboardingSteps(empty, ["workspace", "agent", "run", "success", "secret", "trigger", "teammate", "cli"]);
  assert.equal(all.upNext, null, "everything hidden: nothing left to offer");
  assert.equal(all.complete, false);
});

test("the welcome flow: four screens from the steps, the first not done, ?step= honoured", () => {
  const fresh = welcomeFlow(onboardingSteps({ ...empty, model: { done: false } }));
  assert.deepEqual(fresh.steps.map((s) => s.id), ["model", "start", "run", "next"]);
  assert.equal(fresh.current, "want", "an empty account is asked what it wants done, before a key or a plan");
  assert.equal(welcomeFlow(onboardingSteps({ ...empty, model: { done: false } }), "model").current, "model", "?step= still opens its screen");
  const platform = welcomeFlow(onboardingSteps(empty), "model");
  assert.deepEqual(platform.steps.map((s) => s.id), ["start", "run", "next"], "no model screen where the platform supplies models");
  assert.equal(platform.current, "want", "a screen not in the flow falls back as if none was asked for");
  assert.equal(welcomeFlow(onboardingSteps(empty), "start").current, "start");
  const made = welcomeFlow(onboardingSteps({ ...empty, model: { done: true }, workspaces: ["demo-pipeline"], runs: 1 }));
  assert.equal(made.current, "run", "resumes where the account is");
  assert.equal(welcomeFlow(onboardingSteps({ ...empty, model: { done: true }, workspaces: ["home"] }), null, true).current, "want", "a first visit starts with the question");
  assert.equal(welcomeFlow(onboardingSteps({ ...empty, model: { done: false }, workspaces: ["home"] })).current, "want", "only the project it was created with: still the question");
  assert.equal(welcomeFlow(onboardingSteps({ ...empty, model: { done: false }, workspaces: ["a"], agentAuthored: true })).current, "model", "work was done here: it resumes");
  assert.equal(welcomeFlow(onboardingSteps({ ...empty, workspaces: ["a"], runs: 3 }), "want").current, "want");
  assert.equal(welcomeFlow(onboardingSteps(empty), "next").current, "next");
  assert.equal(welcomeAfter(made, "start"), "run");
  assert.equal(welcomeAfter(made, "next"), null);
  const finished = welcomeFlow(onboardingSteps({ ...empty, workspaces: ["a"], completedRuns: 1, runs: 1, members: 2, triggers: 1, secrets: 1 }));
  assert.ok(finished.steps.every((s) => s.done));
  assert.equal(finished.current, "next");
});

test("the route: welcomed, per-step hide and show, a workspace's checklist", async () => {
  // A second account on this install: signups are open for it.
  process.env.FOLDRUN_OPEN_SIGNUP = "1";
  const user = await createUser("hider@acme3.test", "Qz8-vmT2-plx9-Wr4k-hid", "acme3", { request: "free" });
  delete process.env.FOLDRUN_OPEN_SIGNUP;
  const { value } = await mintSession(user);
  const cookie = `${SESSION_COOKIE}=${value}`;
  const patch = (body: unknown) =>
    PATCH(new NextRequest("http://x/v1/me/onboarding", { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) }));
  const get = async (q = "") => {
    const r = await GET(new NextRequest(`http://x/v1/me/onboarding${q}`, { headers: { cookie } }));
    return { status: r.status, body: await r.json() };
  };

  assert.equal((await patch({})).status, 400, "nothing to change");
  assert.equal((await patch({ hide: ["no-such-step"] })).status, 400);
  assert.equal((await patch({ welcomed: "yes" })).status, 400);

  assert.equal((await get()).body.welcomedAt, null);
  const w = await patch({ welcomed: true });
  assert.equal(w.status, 200);
  const at = (await w.json()).welcomedAt;
  assert.ok(at);
  assert.equal((await (await patch({ welcomed: true })).json()).welcomedAt, at, "the first visit is kept");

  assert.deepEqual((await (await patch({ hide: ["workspace", "cli"] })).json()).hidden, ["workspace", "cli"]);
  let read = (await get()).body;
  assert.deepEqual(read.hidden, ["workspace", "cli"]);
  assert.equal(read.next.id, "workspace");
  assert.equal(read.upNext.id, "agent");
  assert.deepEqual((await (await patch({ show: ["workspace"] })).json()).hidden, ["cli"]);

  assert.equal((await get("?project=nope")).status, 404);
  deployWorkspace("acme3", "desk", [{ path: "AGENTS.md", content: AGENTS }], { by: "a@b.c", message: "made" });
  read = (await get("?project=desk")).body;
  assert.equal(read.checklist.project, "desk");
  assert.equal(read.checklist.total, 5);
  assert.equal(read.checklist.show, true);
  assert.equal((await get()).body.checklist, undefined, "only when asked for");

  assert.equal((await patch({ checklist: { project: "nope", dismissed: true } })).status, 404);
  assert.equal((await patch({ checklist: { project: "desk", hide: ["owner-ish"] } })).status, 400);
  assert.equal((await patch({ checklist: { project: "desk", hide: ["eval"] } })).status, 200);
  read = (await get("?project=desk")).body;
  assert.equal(read.checklist.items.find((i: { id: string }) => i.id === "eval").hidden, true);
  assert.equal(read.checklist.dismissed, false);
  assert.equal((await patch({ checklist: { project: "desk", dismissed: true } })).status, 200);
  read = (await get("?project=desk")).body;
  assert.equal(read.checklist.dismissed, true);
  assert.equal(read.checklist.show, false);
  assert.equal(read.checklist.items.find((i: { id: string }) => i.id === "eval").hidden, true, "dismissing keeps the hidden items");
  await patch({ checklist: { project: "desk", dismissed: false, show: ["eval"] } });
  assert.equal((await findUserById(user.id))?.prefs?.onboardingChecklists, undefined, "nothing left: the entry is gone");
});

test("identity uses the issuer's subject for both project query spellings", async () => {
  const { GET: identity } = await import("../app/v1/identity/route.ts");
  const { subjectOf } = await import("../../foldrun-platform/src/oidc-issuer.ts");
  const { key } = await createApiKey("acme", "identity", undefined, undefined, "admin", null);
  const signed = subjectOf({ tenant: "acme", workspace: "desk", agent: "worker" });
  for (const [query, version] of [["project=desk", undefined], ["workspace=desk", "2026-12-28"], ["project=desk", "2026-12-28"]] as const) {
    const res = await identity(new NextRequest(`http://x/v1/identity?${query}`, { headers: { authorization: `Bearer ${key}`, ...(version ? { "foldrun-version": version } : {}) } }));
    assert.equal(res.status, 200, query);
    assert.equal((await res.json()).subject.replace("<agent>", "worker"), signed);
  }
  const unpinned = await identity(new NextRequest("http://x/v1/identity?workspace=desk", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal(unpinned.status, 200, "the old query name is read until the sunset");
  assert.match(unpinned.headers.get("deprecation") ?? "", /^@\d+$/);
});

test("jobs reads project values before a partial settings update", async () => {
  const { GET: jobs } = await import("../app/v1/organization/jobs/route.ts");
  const root = path.join(process.env.FOLDRUN_DATA!, "acme/workspaces/desk");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "AGENTS.md"), "---\nalerts: { min_runs: 4, new_host: true }\njudge: { model: sonnet, effort: high }\n---\n");
  const { key } = await createApiKey("acme", "jobs", undefined, undefined, "admin", null);
  const res = await jobs(new NextRequest("http://x/v1/organization/jobs?project=desk", { headers: { authorization: `Bearer ${key}` } }));
  assert.equal(res.status, 200);
  const body = await res.json();
  const fields = body.jobs.flatMap((job: { fields: { key: string; project?: unknown }[] }) => job.fields);
  assert.deepEqual(fields.find((f: {key: string}) => f.key === "alerts")?.project, { min_runs: 4, new_host: true });
  assert.deepEqual(fields.find((f: {key: string}) => f.key === "judge")?.project, { model: "sonnet", effort: "high" });
});
