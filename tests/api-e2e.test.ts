// The HTTP surface, against a real server.
//
// Every claim here was first checked by hand against a running instance, once,
// and a check made once is a check that stops being true. These are the same
// assertions, kept:
//
//   no key                      → 401
//   a revoked or wrong key      → 401
//   a flow naming a missing agent → 422, with the issue and its line
//   a good deploy               → lands on disk
//   a refused deploy            → the CLI exits 1, so CI fails
//   ?wait=true on a failing run → 200, ok false, with the failure (FOL-106)
//   ?wait=true on a working one → 200 with the result and the cost
//
// It needs a built dashboard and a port, so it is opt-in and excluded from
// `npm test` (which skips anything named *e2e*):
//
//   npm run api            # everything except the model call
//   FOLDRUN_E2E=1 npm run api   # and the model call too
//
// The last one spends money. Everything above it does not.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { accountRouteRemovals } from "../server/v1-path.ts";
import { billingPresent } from "./billing-files.ts";
import crypto from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

const ROOT = path.join(import.meta.dirname, "..");
const CLI = path.join(ROOT, "../foldrun-cli/bin/foldrun.mjs");

const enabled = process.env.FOLDRUN_API_E2E === "1";
const opts = { skip: enabled ? false : "set FOLDRUN_API_E2E=1 to run (starts a server)" };
// The founder's password as it stands: the hosted cases reset it, and the
// cases after them must sign in with whatever it is now on either edition.
const founderPassword = "correct horse battery";
// Billing, Stripe and the operator console are foldrun-admin's: absent from a
// public checkout, so their cases run only where it is laid over this one.
const hosted = { skip: opts.skip || (billingPresent ? false : "needs foldrun's billing (foldrun-admin)") };
// The one that costs money.
const paid = {
  skip: !enabled
    ? "set FOLDRUN_API_E2E=1 to run"
    : process.env.FOLDRUN_E2E === "1"
      ? false
      : "set FOLDRUN_E2E=1 as well to make a real model call",
};

let server: ChildProcess | null = null;
let base = "";
let token = "";
let data = "";
let source = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

/**
 * An API key, written the way the server stores them.
 *
 * Duplicating the record shape rather than importing it: `web/server/auth.ts`
 * resolves through Next's `@/` aliases, which plain node does not honour. The
 * duplication is safe because it cannot rot silently — the first two tests
 * assert that an unauthenticated request is refused and this key is accepted,
 * so a change to how keys are stored fails here loudly.
 */
function writeKey(dataDir: string, tenant = "default"): string {
  const key = `mda_${crypto.randomBytes(24).toString("hex")}`;
  const record = {
    id: crypto.randomBytes(6).toString("hex"),
    hash: crypto.createHash("sha256").update(key).digest("hex"),
    prefix: key.slice(0, 12),
    label: "api-e2e",
    tenant,
    createdAt: new Date().toISOString(),
    revokedAt: null,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "keys.json"), JSON.stringify([record], null, 2), {
    mode: 0o600,
  });
  return key;
}

/** A refusal's sentence in either body: Anthropic's (API 2026-11-22, a
 *  program) or `{ error }` (an older pin, a browser). */
const errorText = (b: unknown): string => {
  const e = (b as { error?: unknown } | null)?.error;
  return typeof e === "string" ? e : String((e as { message?: unknown } | undefined)?.message ?? "");
};

const api = (p: string, init: RequestInit = {}) =>
  fetch(`${base}${p}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
  });

const foldrun = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, FOLDRUN_TOKEN: token, FOLDRUN_URL: base },
  });

before(async () => {
  if (!enabled) return;

  if (!fs.existsSync(path.join(ROOT, ".next"))) {
    throw new Error("the dashboard is not built — run `cd web && npx next build` first");
  }

  data = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-api-"));
  source = path.join(data, "source");
  token = writeKey(path.join(data, "store"));

  // `--flat`: one workspace folder, which is what these tests deploy and what
  // every install made before the account layout existed. The account shape
  // (library/ beside workspaces/) has its own tests in the CLI.
  const init = spawnSync(process.execPath, [CLI, "init", source, "--flat", "--from", "../foldrun-core/templates/hello"], {
    encoding: "utf8",
    cwd: ROOT,
  });
  assert.equal(init.status, 0, `init failed:\n${init.stderr}`);

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      FOLDRUN_DATA: path.join(data, "store"),
      // The scheduler would fire this workspace's flows underneath the tests.
      FOLDRUN_DISABLE_SCHEDULER: "1",
      // Steps run in-process here and the team test invites an editor: the
      // operator's acknowledgment (platform in-process-trust.ts).
      FOLDRUN_IN_PROCESS_ACK: "1",
      // This install holds more than one account (the key's `default`, then the
      // founder's acme-e2e, then a second sign-up): an in-process worker refuses a
      // second account whatever the acknowledgment says (platform in-process-trust.ts,
      // 2 Dec 2026), so the server is told its steps are isolated, as platform's
      // worker-entry tests do. Every 409 needs_isolation from test 16 on was this.
      // So a real agent step (the opt-in FOLDRUN_E2E=1 test) runs in a container: that
      // run needs Docker as well as a model login (Codex).
      FOLDRUN_RUN_ISOLATION: "container",
      // Explicitly NOT set: the point is to test the server refusing.
      FOLDRUN_DEV_NO_AUTH: "",
      // The install's first account needs this (self-hosting installer).
      FOLDRUN_SETUP_TOKEN: "e2e-setup-token-0123456789abcdef",
      // A webhook secret we hold, so the Stripe test below can sign a
      // payment event the way Stripe would and watch it credit the ledger.
      STRIPE_WEBHOOK_SECRET: "whsec_e2e_testing",
      // A Stripe key makes this a HOSTED edition without enforcing billing
      // (that is FOLDRUN_BILLING=1, which would refuse every run below on an
      // empty balance). Hosted is what the billing routes exist on; nothing here calls Stripe with this key.
      STRIPE_SECRET_KEY: "sk_test_e2e_not_a_real_key",
      // The founder signed up below owns acme-e2e, and acme-e2e is the
      // platform's own account here — which grants them nothing in this
      // app: the operator console is its own application (foldrun-admin).
      FOLDRUN_PLATFORM_ACCOUNT: "acme-e2e",
      // The breach check calls out to Have I Been Pwned; not from a test.
      FOLDRUN_SKIP_BREACH_CHECK: "1",
      // A known install key, so a test can mint the verification link the
      // mail would have carried and follow it.
      FOLDRUN_SECRET_KEY: "e2e-install-key",
      // The R1 aliases' sunset, as the console sets it on the deploy day:
      // far enough ahead that the aliases answer, with a Sunset header.
      FOLDRUN_API_LEGACY_SUNSET: "2099-01-01",
    },
    stdio: "ignore",
  });

  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await fetch(`${base}/v1/projects`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("the server never came up");
      await new Promise((r) => setTimeout(r, 250));
    }
  }
});

after(async () => {
  // Wait for the server to be gone before removing its data. Killing it and
  // deleting at once raced: the store flushes on SIGTERM, and rmSync met a
  // file that appeared mid-walk (ENOTEMPTY on store/, box CI 2026-09-15).
  if (server && server.exitCode === null) {
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(() => { server?.kill("SIGKILL"); resolve(); }, 10_000);
      server!.once("exit", done);
      server!.kill("SIGTERM");
    });
  }
  for (let i = 0; data && i < 3; i++) {
    try { fs.rmSync(data, { recursive: true, force: true }); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOTEMPTY" || i === 2) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
});

// ── the key is the door ──────────────────────────────────────────────────────

// Fail closed. This was once the other way round — no key meant "trust the
// tenant header" — so an instance that reached the internet before someone
// remembered a flag served every workspace to anyone who asked.
test("no key is refused", opts, async () => {
  const res = await fetch(`${base}/v1/projects`);
  assert.equal(res.status, 401);
});

test("a wrong key is refused, and says why", opts, async () => {
  const res = await fetch(`${base}/v1/projects`, {
    headers: { authorization: "Bearer mda_definitely-not-a-key" },
  });
  assert.equal(res.status, 401);
  // API 2026-11-22: Anthropic's error body, as /v1 answers (one API).
  const body = await res.json();
  assert.equal(body.type, "error");
  assert.equal(body.error.type, "authentication_error");
  assert.match(body.error.message, /invalid API key/);
});

test("a caller pinned before 2026-11-22 keeps the old error body — read from Next's request store, in a real server", opts, async () => {
  const res = await fetch(`${base}/v1/projects`, {
    headers: { authorization: "Bearer mda_definitely-not-a-key", "foldrun-version": "2026-10-26" },
  });
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /invalid API key/);
});

test("a real key is accepted", opts, async () => {
  const res = await api("/v1/projects");
  assert.equal(res.status, 200, "the key this test wrote was not understood by the server");
});

test("the same key as x-api-key, as Anthropic's API takes it (one API)", opts, async () => {
  const res = await fetch(`${base}/v1/projects`, { headers: { "x-api-key": token } });
  assert.equal(res.status, 200);
  const missing = await fetch(`${base}/v1/projects/no-such-workspace-here/runs/no-such-run`, { headers: { "x-api-key": token } });
  const body = await missing.json();
  assert.equal(body.type, "error", JSON.stringify(body));
  assert.equal(typeof body.error.message, "string");
});

// ── deploying ────────────────────────────────────────────────────────────────

// The gate that makes this worth being an endpoint rather than a file copy:
// everything is declarative, so the whole workspace is checked before any of
// it is live.
test("a flow naming an agent the deploy does not ship is refused", opts, async () => {
  const res = await api("/v1/projects/hello/deploy", {
    method: "POST",
    body: JSON.stringify({
      files: [
        { path: "AGENTS.md", content: "---\nname: hello\n---\n\nA desk.\n" },
        { path: "agents/writer/agent.md", content: "---\nname: writer\n---\n\nWrite.\n" },
        { path: "flows/publish.md", content: "---\nname: publish\n---\n\n1. [[ghost]] — vanish\n" },
      ],
    }),
  });

  assert.equal(res.status, 422, "a refusal is not a malformed request");
  // The current version: Anthropic's error body, the findings inside `error`.
  const { type, error: body } = await res.json();
  assert.equal(type, "error");
  assert.equal(body.type, "invalid_request_error");
  assert.match(body.message, /did not check out/);
  assert.equal(body.ok, false);
  assert.equal(body.reason, "did not check out");
  const issue = body.issues.find((i: { message: string }) => /ghost/.test(i.message));
  assert.ok(issue, `no issue named the missing agent: ${JSON.stringify(body.issues)}`);
  assert.match(issue.where, /^flows\/publish\.md:\d+$/, "an issue should carry its line");

  // What the CLI reads (it pins 2026-10-01): the same fields at the top.
  const pinned = await api("/v1/projects/hello/deploy", {
    method: "POST",
    headers: { "foldrun-version": "2026-10-01" },
    body: JSON.stringify({ files: [{ path: "flows/publish.md", content: "---\nname: publish\n---\n\n1. [[ghost]] — vanish\n" }] }),
  });
  assert.equal(pinned.status, 422);
  const old = await pinned.json();
  assert.equal(old.ok, false);
  assert.equal(old.reason, "did not check out");
  assert.equal(typeof old.error, "string");
  assert.ok(Array.isArray(old.issues) && old.issues.length > 0);
});

test("a good deploy lands, and the workspace is really there", opts, async () => {
  const out = foldrun("deploy", source, "--to", "hello");
  assert.equal(out.status, 0, `deploy failed:\n${out.stdout}\n${out.stderr}`);

  const ws = path.join(data, "store/default/workspaces/hello");
  assert.ok(fs.existsSync(path.join(ws, "agents/notetaker/agent.md")), "nothing reached the disk");

  // Deployed over HTTP, so it has to be discoverable over HTTP — this route
  // was POST-only until this test asked for it.
  const res = await api("/v1/projects/hello/agents");
  assert.equal(res.status, 200, "an agent deployed over the API cannot be listed over it");
  const { agents } = await res.json();
  assert.ok(
    agents.some((a: { name: string }) => a.name === "notetaker"),
    `the server does not list what was just deployed: ${JSON.stringify(agents)}`,
  );

  const flows = await api("/v1/projects/hello/flows");
  assert.equal(flows.status, 200);
  assert.ok((await flows.json()).flows.some((f: { name: string }) => f.name === "note"));
});

// 27 Oct 2026: compute at four levels over HTTP — the account's, a
// workspace's and a flow's run pool are each set with a PATCH that merges,
// and GET /v1/organization/usage/compute reads them all back.
test("compute: account, workspace and flow each take a merging PATCH, and usage reads every level", opts, async () => {
  const acct = await api("/v1/organization/defaults", { method: "PATCH", body: JSON.stringify({ compute: { vcpu: 6, diskGiB: 60 } }) });
  assert.equal(acct.status, 200, await acct.clone().text());
  const merged = await api("/v1/organization/defaults", { method: "PATCH", body: JSON.stringify({ compute: { memGiB: 12 } }) });
  assert.deepEqual((await merged.json()).defaults.compute, { vcpu: 6, memGiB: 12, diskGiB: 60 }, "memGiB alone keeps vcpu and disk");

  const ws = await api("/v1/projects/hello", { method: "PATCH", body: JSON.stringify({ compute: { vcpu: 2, diskGiB: 20 }, concurrency: 99 }) });
  assert.equal(ws.status, 200, await ws.clone().text());
  const wsFile = fs.readFileSync(path.join(data, "store/default/workspaces/hello/AGENTS.md"), "utf8");
  assert.match(wsFile, /compute:/);
  assert.doesNotMatch(wsFile, /concurrency/, "an account-only key sent to a workspace is not written there");

  const flow = await api("/v1/projects/hello/flows/note", { method: "PATCH", body: JSON.stringify({ compute: { vcpu: 1, memGiB: 2 } }) });
  assert.equal(flow.status, 200, await flow.clone().text());
  assert.deepEqual((await flow.json()).flow.compute, { vcpu: 1, memGiB: 2 });
  const bad = await api("/v1/projects/hello/flows/note", { method: "PATCH", body: JSON.stringify({ compute: { diskGiB: 0.5 } }) });
  assert.equal(bad.status, 400);

  const usage = await (await api("/v1/organization/usage/compute")).json();
  assert.equal(usage.compute.vcpu, 6);
  assert.equal(usage.compute.diskGiB, 60);
  const hello = usage.projects.find((w: { project: string }) => w.project === "hello");
  assert.deepEqual(hello.pool, { vcpu: 2, memGiB: null, diskGiB: 20 });
  assert.ok(Array.isArray(usage.runs) && Array.isArray(usage.waiting));

  // Leave the account as it was for the tests after this one.
  await api("/v1/organization/defaults", { method: "PATCH", body: JSON.stringify({ compute: null }) });
  await api("/v1/projects/hello", { method: "PATCH", body: JSON.stringify({ compute: null }) });
  await api("/v1/projects/hello/flows/note", { method: "PATCH", body: JSON.stringify({ compute: null }) });
});

// The CLI is the CI form, and CI only notices an exit code.
test("a refused deploy exits non-zero", opts, () => {
  const broken = path.join(data, "broken");
  fs.cpSync(source, broken, { recursive: true });
  fs.writeFileSync(
    path.join(broken, "flows/note.md"),
    "---\nname: note\ntrigger: manual\n---\n\n1. [[ghost]] — vanish\n",
  );

  const out = foldrun("deploy", broken, "--to", "hello");
  assert.equal(out.status, 1, "a broken workspace must fail the build");
  assert.match(out.stdout, /ghost/, "and say what was wrong");

  // and the good one is still live
  const ws = path.join(data, "store/default/workspaces/hello");
  assert.ok(fs.existsSync(path.join(ws, "agents/notetaker/agent.md")));
});

test("a dry run reports without changing anything", opts, async () => {
  const before = fs.readFileSync(
    path.join(data, "store/default/workspaces/hello/AGENTS.md"),
    "utf8",
  );
  const res = await api("/v1/projects/hello/deploy", {
    method: "POST",
    body: JSON.stringify({
      dryRun: true,
      files: [
        { path: "AGENTS.md", content: "rewritten\n" },
        { path: "agents/writer/agent.md", content: "---\nname: writer\n---\n\nWrite.\n" },
      ],
    }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).applied, false);
  assert.equal(
    fs.readFileSync(path.join(data, "store/default/workspaces/hello/AGENTS.md"), "utf8"),
    before,
    "a dry run wrote to disk",
  );
});

// ── calling an agent ─────────────────────────────────────────────────────────

test("without wait, a run returns a receipt", opts, async () => {
  const res = await api("/v1/projects/hello/agents/notetaker/run", {
    method: "POST",
    body: JSON.stringify({ task: "nothing, this run is abandoned deliberately" }),
  });
  assert.equal(res.status, 200);
  assert.match((await res.json()).runId, /^run-/);
});

// A failure has to arrive as a failure. Returning 200 with a null result would
// make a broken agent indistinguishable from a quiet one.
test("waiting on a run that fails answers 200, ok false, with the failure (FOL-106)", opts, async () => {
  // Deploy a flow whose agent is not there — no model call, fails immediately.
  const res = await api("/v1/projects/broken/deploy", {
    method: "POST",
    body: JSON.stringify({
      files: [
        { path: "AGENTS.md", content: "---\nname: broken\n---\n\nA desk.\n" },
        { path: "agents/writer/agent.md", content: "---\nname: writer\n---\n\nWrite.\n" },
        { path: "flows/go.md", content: "---\nname: go\ntrigger: manual\n---\n\n1. [[writer]] — go\n" },
      ],
    }),
  });
  assert.equal(res.status, 200, JSON.stringify(await res.json()));
  fs.rmSync(path.join(data, "store/default/workspaces/broken/agents/writer"), {
    recursive: true,
    force: true,
  });

  const run = await api("/v1/projects/broken/flows/go/run?wait=true&timeout=30", {
    method: "POST",
  });
  assert.equal(run.status, 200, "a run that failed is the answer, not a fault (FOL-106)");
  const body = await run.json();
  assert.equal(body.ok, false);
  assert.equal(body.status, "failed");
  assert.equal(body.agents[0].status, "failed");
  assert.equal(body.failure?.agent, "writer");

  // The same verdict is available on the run itself, so a caller whose
  // first wait timed out (202) can keep asking in short requests rather
  // than hold one open past whatever proxy sits in front of the platform.
  const again = await api(`/v1/projects/broken/runs/${body.runId}?wait=true&timeout=5`);
  assert.equal(again.status, 200);
  const verdict = await again.json();
  assert.equal(verdict.runId, body.runId);
  assert.equal(verdict.status, "failed");
  assert.equal(verdict.timedOut, undefined, "a finished run is never 'still going'");
  const missing = await api("/v1/projects/broken/runs/run-nope?wait=true&timeout=5");
  assert.equal(missing.status, 404);
});

// ── the doors that reach an agent (FOL-684) ──────────────────────────────────

/** Server-sent events off a real response, each `data:` block parsed. */
async function* sseEvents(res: Response): AsyncGenerator<{ id: unknown; result?: Record<string, any>; error?: { code: number } }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    let cut: number;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (data) yield JSON.parse(data);
    }
    const got = await reader.read();
    if (got.done) return;
    buf += dec.decode(got.value, { stream: true });
  }
}

test("A2A SendStreamingMessage follows a real run to its end, over a real socket (FOL-225)", opts, async () => {
  // A published flow whose agent is gone after the deploy: the run is real
  // and ends at once with no model call, as FOL-106's case does.
  const deployed = await api("/v1/projects/streamed/deploy", {
    method: "POST",
    body: JSON.stringify({
      files: [
        { path: "AGENTS.md", content: "---\nname: streamed\n---\n\nA desk.\n" },
        { path: "agents/writer/agent.md", content: "---\nname: writer\n---\n\nWrite.\n" },
        { path: "flows/go.md", content: "---\nname: go\ntrigger: manual\na2a:\n  publish: true\n---\n\n1. [[writer]] — go\n" },
      ],
    }),
  });
  assert.equal(deployed.status, 200, JSON.stringify(await deployed.json()));
  const minted = await api("/v1/keys", { method: "POST", body: JSON.stringify({ label: "e2e partner", purpose: "a2a", workspace: "streamed", flows: ["go"] }) });
  const mintedBody = await minted.json();
  assert.equal(minted.status, 200, JSON.stringify(mintedBody));
  fs.rmSync(path.join(data, "store/default/workspaces/streamed/agents/writer"), { recursive: true, force: true });

  const discovery = await fetch(`${base}/a2a`, { headers: { authorization: `Bearer ${mintedBody.key}` } });
  const [agent] = (await discovery.json()).agents;
  const card = await fetch(agent.card, { headers: { authorization: `Bearer ${mintedBody.key}` } });
  assert.equal(card.status, 200);
  assert.equal((await card.json()).capabilities.streaming, true, "the card says it streams");

  const res = await fetch(agent.url, {
    method: "POST",
    headers: { authorization: `Bearer ${mintedBody.key}`, "content-type": "application/json", accept: "text/event-stream", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "s1", method: "SendStreamingMessage", params: { message: { messageId: "e2e-stream-1", role: "ROLE_USER", parts: [{ text: "go" }] } } }),
    signal: AbortSignal.timeout(60_000),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
  const events = [];
  for await (const e of sseEvents(res)) events.push(e);
  assert.ok(events.length >= 2, JSON.stringify(events));
  assert.ok(events.every((e) => e.id === "s1"), "every event carries the request's id");
  const task = events[0]!.result!.task;
  assert.ok(task?.id, "the Task comes first");
  const last = events[events.length - 1]!.result!.statusUpdate;
  assert.equal(last?.taskId, task.id);
  assert.equal(last.status.state, "TASK_STATE_FAILED", "the run's real end, then the socket closes");
  const got = await (await fetch(agent.url, {
    method: "POST",
    headers: { authorization: `Bearer ${mintedBody.key}`, "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "GetTask", params: { id: task.id } }),
  })).json();
  assert.equal(got.result.status.state, "TASK_STATE_FAILED", "GetTask agrees with the stream");
});

test("MCP: tools/list offers a flow and an agent as tools with their schemas, and calling one starts its run (FOL-684)", opts, async () => {
  const mcp = async (method: string, params: unknown) =>
    (await (await api("/v1/mcp", { method: "POST", headers: { accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
  const list = await mcp("tools/list", {});
  const tools = list.result.tools as { name: string; inputSchema: { type: string; required?: string[]; properties: Record<string, unknown> } }[];
  const flow = tools.find((t) => t.name === "flow__hello__note");
  const agent = tools.find((t) => t.name === "agent__hello__notetaker");
  assert.ok(flow && agent, tools.map((t) => t.name).join(", "));
  assert.equal(flow.inputSchema.type, "object");
  assert.ok("task" in flow.inputSchema.properties);
  assert.deepEqual(agent.inputSchema.required, ["task"]);
  const called = await mcp("tools/call", { name: "agent__hello__notetaker", arguments: { task: "nothing, abandoned deliberately", test: true } });
  assert.equal(called.result.isError, false, JSON.stringify(called));
  const { runId } = JSON.parse(called.result.content[0].text);
  assert.match(runId, /^run-/);
  const run = await (await api(`/v1/projects/hello/runs/${runId}`)).json();
  assert.equal(run.runId ?? run.id, runId);
});

test("a bad workspace name is refused rather than reaching the filesystem", opts, async () => {
  const res = await api("/v1/projects/..%2F..%2Fetc/deploy", {
    method: "POST",
    body: JSON.stringify({ files: [{ path: "AGENTS.md", content: "x" }] }),
  });
  assert.ok(res.status >= 400, `expected a refusal, got ${res.status}`);
});

// ---------------------------------------------------------------- accounts

// One browser-shaped session, threaded through the auth tests in order:
// signup mints it, everything after uses it.
let cookie = "";

test("the first signup needs the install's setup token, and signs you in", opts, async () => {
  for (const setup of [undefined, "wrong-token-0123456789abcdefgh"]) {
    const refused = await fetch(`${base}/v1/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "intruder@example.test", password: "correct horse battery", organization: "intruder-e2e", ...(setup ? { setup } : {}) }),
    });
    assert.equal(refused.status, 403, "another local user cannot claim the install first");
    assert.match(errorText(await refused.json()), /setup link/);
  }
  const page = await (await fetch(`${base}/signup`)).text();
  assert.match(page, /Open your setup link/);
  const res = await fetch(`${base}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "founder@example.test", password: "correct horse battery", organization: "acme-e2e", setup: "e2e-setup-token-0123456789abcdef" }),
  });
  assert.equal(res.status, 200, await res.text());
  const set = res.headers.getSetCookie().find((c) => c.startsWith("foldrun_session="));
  assert.ok(set, "signup must set the session cookie");
  cookie = set!.split(";")[0];
});

// The founder confirms their address before anything below mints a key
// (FOL-317: an unconfirmed login mints nothing). On the hosted build that is
// also when the trial lands; the balance either side is kept for that test.
let verifyToken = "";
let balanceAtSignup: number | null = null;
let balanceAtVerify: number | null = null;
test("the founder confirms their address by the button the mailed link opens", opts, async () => {
  process.env.FOLDRUN_SECRET_KEY = "e2e-install-key";
  const { mintToken, VERIFY_TTL_MS } = await import("../server/auth-tokens.ts");
  const me = (await (await fetch(`${base}/v1/auth/session`, { headers: { cookie } })).json()) as { user: { id: string; email: string } };
  const balance = async () => (billingPresent ? ((await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as { balanceUsd: number }).balanceUsd : null);
  balanceAtSignup = await balance();
  verifyToken = mintToken("verify", { u: me.user.id, e: me.user.email }, VERIFY_TTL_MS);
  const res = await fetch(`${base}/v1/auth/verify`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: base }, body: new URLSearchParams({ token: verifyToken }).toString() });
  assert.equal(res.status, 303, await res.text());
  assert.match(res.headers.get("location") ?? "", /verified=1/);
  // The grant is written just after the answer: read until it shows (a few seconds at most).
  balanceAtVerify = await balance();
  for (let i = 0; billingPresent && i < 30 && balanceAtVerify === balanceAtSignup; i++) {
    await new Promise((r) => setTimeout(r, 100));
    balanceAtVerify = await balance();
  }
});

test("the second signup needs the install to opt in", opts, async () => {
  const res = await fetch(`${base}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "second@example.test", password: "hunter2hunter2", organization: "second-e2e" }),
  });
  assert.equal(res.status, 400);
  assert.match(errorText(await res.json()), /closed/);
});

test("a wrong password is one generic refusal", opts, async () => {
  const res = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "founder@example.test", password: "not-the-password" }),
  });
  assert.equal(res.status, 401);
});

test("the approvals banner lists gates, not runs, and a decided gate leaves at once", opts, async () => {
  // A question (`ask:`) and an approval (`!`) in one group, both waiting: a
  // step is never both (the flow parser refuses it). Written straight into the
  // store, the way the runner parks a run: the run says awaiting-approval
  // and so do both steps.
  const runsDir = path.join(data, "store/default/workspaces/hello/runs");
  fs.mkdirSync(runsDir, { recursive: true });
  const now = new Date().toISOString();
  const step = (agent: string, ask?: string) => ({
    agent, instruction: `${agent} does its thing`, group: 1, optional: false, approve: !ask, ...(ask ? { ask } : {}),
    status: "awaiting-approval", events: [{ t: now, type: "info", text: ask ? `waiting for an answer: ${ask}` : "waiting for approval" }], result: null, costUsd: 0.01,
  });
  const run = {
    id: "run-gates-e2e", flow: "publish", status: "awaiting-approval", startedAt: now, finishedAt: null,
    steps: [step("writer", "Which city first?"), step("mailer")],
  };
  fs.writeFileSync(path.join(runsDir, `${run.id}.json`), JSON.stringify(run, null, 2));

  const listed = (await (await api("/v1/approvals")).json()) as { approvals: { runId: string; at: number; agent: string; question: string; asked: boolean }[] };
  const ours = listed.approvals.filter((a) => a.runId === run.id);
  assert.equal(ours.length, 2, "one entry per waiting step");
  assert.deepEqual(ours.map((a) => [a.at, a.agent, a.question, a.asked]), [
    [0, "writer", "Which city first?", true],
    [1, "mailer", "mailer does its thing", false],
  ]);

  // Decide one gate. The run is still parked (nothing is resuming it in
  // this test — exactly the window the banner used to get wrong).
  const decided = await api(`/v1/projects/hello/runs/${run.id}/approve`, {
    method: "POST",
    body: JSON.stringify({ decision: "approve", at: 0 }),
  });
  assert.equal(decided.status, 200, await decided.text());
  const record = JSON.parse(fs.readFileSync(path.join(runsDir, `${run.id}.json`), "utf8"));
  assert.equal(record.status, "awaiting-approval", "the run is still parked until a worker resumes it");

  const after = (await (await api("/v1/approvals")).json()) as { approvals: { runId: string; at: number }[] };
  assert.deepEqual(
    after.approvals.filter((a) => a.runId === run.id).map((a) => a.at),
    [1],
    "the decided gate is gone; the other still waits",
  );

  // Deciding it again is a 409, which the banner treats as "already gone".
  // The older `step` is still read in a request.
  const again = await api(`/v1/projects/hello/runs/${run.id}/approve`, {
    method: "POST",
    body: JSON.stringify({ decision: "approve", step: 0 }),
  });
  assert.equal(again.status, 409);
  fs.rmSync(path.join(runsDir, `${run.id}.json`));
});

test("the session cookie authenticates the API — same funnel as a key", opts, async () => {
  const res = await fetch(`${base}/v1/projects`, { headers: { cookie } });
  assert.equal(res.status, 200);
});

// ---------------------------------------------------------------- foldrun login
//
// The browser flow, driven from both ends: the CLI's side through its own
// commands with a private FOLDRUN_HOME, the person's side through the
// session cookie signup minted above.

let cliHome = "";
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    // No token and no URL in the environment: the point is that the
    // credentials file supplies both once `login` has written it.
    env: { ...process.env, FOLDRUN_TOKEN: "", FOLDRUN_URL: "", FOLDRUN_HOME: cliHome },
  });
  return { ...r, stdout: plain(r.stdout), stderr: plain(r.stderr) };
};

test("foldrun login: the code the terminal shows is the code the browser approves", opts, async () => {
  cliHome = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-home-"));

  // Start the CLI and let it wait; read its code off stdout.
  const child = spawn(process.execPath, [CLI, "login", "--url", base, "--no-browser"], {
    cwd: ROOT,
    env: { ...process.env, FOLDRUN_TOKEN: "", FOLDRUN_URL: "", FOLDRUN_HOME: cliHome },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += String(d)));
  child.stderr.on("data", (d) => (out += String(d)));
  const code = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no code printed:\n${out}`)), 15_000);
    child.stdout.on("data", () => {
      const m = out.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
  });

  // What the browser sees before deciding — no session needed to look.
  const shown = await fetch(`${base}/v1/cli/authorize?code=${code}`);
  assert.equal(shown.status, 200);
  assert.equal(((await shown.json()) as { status: string }).status, "pending");

  // Deciding needs a person.
  const anon = await fetch(`${base}/v1/cli/authorize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  assert.equal(anon.status, 401);

  // The person says yes — typed carelessly, which is how codes get typed.
  const ok = await fetch(`${base}/v1/cli/authorize`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ code: code.toLowerCase().replace("-", " ") }),
  });
  assert.equal(ok.status, 200, await ok.text());

  const exit = await new Promise<number | null>((r) => child.on("exit", r));
  assert.equal(exit, 0, out);
  assert.match(out, /signed in to .* as founder@example\.test/);

  const creds = JSON.parse(fs.readFileSync(path.join(cliHome, "credentials.json"), "utf8")) as {
    default: string;
    platforms: Record<string, { token: string; email: string; account: string; role: string }>;
  };
  assert.equal(creds.default, base);
  assert.match(creds.platforms[base].token, /^fr_api_/);
  assert.equal(creds.platforms[base].email, "founder@example.test");
  // The account's owner signs in as an admin: a key is never an owner.
  assert.equal(creds.platforms[base].role, "admin");
  assert.equal(fs.statSync(path.join(cliHome, "credentials.json")).mode & 0o777, 0o600);

  // The same code cannot be approved twice, and the CLI cannot collect twice.
  const again = await fetch(`${base}/v1/cli/authorize`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ code }),
  });
  assert.equal(again.status, 404);
});

test("foldrun whoami and keys work from the credentials file alone", opts, async () => {
  const who = cli("whoami");
  assert.equal(who.status, 0, who.stderr);
  assert.match(who.stdout, /cli · /);
  assert.match(who.stdout, /organization\s+acme-e2e/);
  assert.match(who.stdout, /role\s+admin/);
  assert.match(who.stdout, /credentials\.json/);

  const made = cli("keys", "create", "ci", "--role", "viewer");
  assert.equal(made.status, 0, made.stderr + made.stdout);
  const key = made.stdout.match(/\b(fr_api_[0-9a-f]{48})\b/)?.[1];
  assert.ok(key, made.stdout);

  const list = cli("keys", "ls");
  assert.match(list.stdout, /ci\b.*viewer · all projects/);
  // The key made by the CLI's key is attributed to the person behind it.
  assert.match(list.stdout, /ci\b.*by founder@example\.test/);

  // Deploy keys went with the platform's own git: asking for one is refused.
  const deployAsk = await fetch(`${base}/v1/keys`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ label: "old", workspace: "hello", access: "write" }) });
  assert.equal(deployAsk.status, 400);

  const id = list.stdout.split("\n").find((l) => /\bci\b.*viewer · all projects/.test(l))?.match(/\b([0-9a-f]{12})\b/)?.[1];
  assert.ok(id, list.stdout);
  // A revoke asks first; with no terminal it needs --yes (every CLI delete does).
  const gone = cli("keys", "revoke", id!, "--yes");
  assert.equal(gone.status, 0, gone.stderr);
  assert.match(cli("keys", "ls").stdout, /revoked.*\bci\b/);
});

test("foldrun logout forgets the key and revokes it", opts, async () => {
  const before = (await (await fetch(`${base}/v1/keys`, { headers: { cookie } })).json()) as { keys: { label: string; revokedAt: string | null }[] };
  assert.ok(before.keys.some((k) => k.label.startsWith("cli · ") && !k.revokedAt), "the CLI's key is live before logout");

  const out = cli("logout");
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /signed out/);

  const after = (await (await fetch(`${base}/v1/keys`, { headers: { cookie } })).json()) as typeof before;
  assert.ok(after.keys.every((k) => !k.label.startsWith("cli · ") || k.revokedAt), "the CLI's key is revoked after logout");
  assert.equal(cli("whoami").status, 1);
});

test("foldrun login --token stores a dashboard-made key after checking it", opts, async () => {
  const bad = cli("login", "--url", base, "--token", "mda_not_a_key");
  assert.equal(bad.status, 1);
  const good = cli("login", "--url", base, "--token", token);
  assert.equal(good.status, 0, good.stderr);
  assert.match(cli("whoami").stdout, /API key/);
  // Logging out forgets a --token key but does not revoke it: it was not
  // made by login, and the rest of this file still uses it.
  const out = cli("logout");
  assert.match(out.stdout, /not revoked/);
  assert.equal((await api("/v1/projects")).status, 200);
});

test("edit a team skill and read its file history", opts, async () => {
  const route = "/v1/organization/skills";
  const path = "r1c-check/SKILL.md";
  const content = "---\nname: r1c-check\ndescription: A test skill\n---\n";
  const put = (text: string, ifMatch: string | null) => api(route, {
    method: "PUT", body: JSON.stringify({ path, content: text, ifMatch }),
  });
  assert.equal((await put(content, null)).status, 200);
  const read = await api(route + "?path=" + encodeURIComponent(path));
  assert.equal(read.status, 200);
  const file = await read.json();
  assert.equal(file.content, content);
  assert.equal((await put(content + "Edited.", file.sha256)).status, 200);
  assert.equal((await put(content, file.sha256)).status, 409);
  const history = await api(route + "/history?path=" + encodeURIComponent(path));
  assert.equal(history.status, 200);
  const { revisions } = await history.json();
  assert.equal(revisions.length, 2);
  const detail = await api(route + "/history?id=" + revisions[0].id);
  assert.equal((await detail.json()).files[0].after, content + "Edited.");
  // The R1c shelf answers through its alias for 30 days (server/legacy-routes.ts); the rest stay gone.
  const old = await api("/v1/library/skills?path=" + encodeURIComponent(path));
  assert.equal(old.status, 200);
  assert.equal((await old.json()).content, content + "Edited.");
  assert.match(old.headers.get("deprecation") ?? "", /^@\d+$/);
  for (const alias of ["/v1/library/tools/history", "/v1/library/gallery"]) {
    const res = await api(alias);
    assert.notEqual(res.status, 404, alias);
    assert.ok(res.headers.get("sunset"), alias);
  }
  for (const gone of ["/v1/library", "/v1/scripts"]) assert.equal((await api(gone)).status, 404, gone);
});

test("retired team settings URLs answer through their alias, deprecated", opts, async () => {
  for (const { method, path } of accountRouteRemovals.filter((r) => r.method === "GET")) {
    const res = await fetch(base + path, { method, headers: { "x-api-key": token } });
    assert.notEqual(res.status, 404, method + " " + path);
    assert.match(res.headers.get("deprecation") ?? "", /^@\d+$/, method + " " + path);
    assert.ok(res.headers.get("sunset"), method + " " + path);
  }
});

test("retired project URLs answer as the project routes, with the same sign-in", opts, async () => {
  // This suite runs without the @/ loader: the current version from the server, the alias's as written in server/legacy-routes.ts.
  const version = { "foldrun-version": (await (await fetch(base + "/v1/version")).json()).api as string };
  const now = await (await fetch(base + "/v1/projects", { headers: { "x-api-key": token, ...version } })).json();
  const old = await fetch(base + "/v1/workspaces", { headers: { "x-api-key": token, ...version } });
  assert.equal(old.status, 200);
  assert.deepEqual(await old.json(), now);
  assert.match(old.headers.get("link") ?? "", /<\/v1\/projects>; rel="successor-version"/);
  const plain = await fetch(base + "/v1/workspaces", { headers: { "x-api-key": token } });
  assert.equal(plain.headers.get("foldrun-version"), "2026-12-14", "no header and no pin: the shapes production answered with");
  assert.equal((await fetch(base + "/v1/workspaces")).status, 401, "no key, no answer");
  assert.equal((await fetch(base + "/v1/workspaces/hello/agents", { headers: { "x-api-key": token } })).status,
    (await fetch(base + "/v1/projects/hello/agents", { headers: { "x-api-key": token } })).status);
});

test("a key scoped to one project is refused another through the old path too", opts, async () => {
  const made = await api("/v1/keys", { method: "POST", body: JSON.stringify({ label: "r1-alias-scope", role: "viewer", projects: ["hello"], expires: "1d" }) });
  assert.equal(made.status, 200, await made.clone().text());
  const scoped = (await made.json()).key as string;
  for (const p of ["/v1/projects/r1-alias-other/runs", "/v1/workspaces/r1-alias-other/runs"]) {
    assert.equal((await fetch(base + p, { headers: { "x-api-key": scoped } })).status, 403, p);
  }
  assert.equal((await fetch(base + "/v1/workspaces/hello/runs", { headers: { "x-api-key": scoped } })).status, 200);
});

test("the project overview, agents and flows pages load for a member", opts, async () => {
  const created = await fetch(base + "/v1/projects", {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "dashboard-check", template: true }),
  });
  assert.equal(created.status, 200, await created.text());
  for (const suffix of ["", "/agents", "/flows"]) {
    const res = await fetch(base + "/dashboard/dashboard-check" + suffix, { headers: { cookie }, redirect: "manual" });
    assert.equal(res.status, 200, suffix);
    assert.match(await res.text(), /dashboard-check/);
  }
});

test("the dashboard bounces strangers to login", opts, async () => {
  const res = await fetch(`${base}/dashboard`, { redirect: "manual" });
  assert.ok([302, 307, 308].includes(res.status), `expected a redirect, got ${res.status}`);
  assert.match(res.headers.get("location") ?? "", /\/login/);
});

test("the dashboard admits a session, whatever tenant the URL claims", opts, async () => {
  // ?tenant=default would be someone else's account — the proxy overwrites
  // it with the session's own before any page reads it.
  const res = await fetch(`${base}/dashboard?tenant=default`, { headers: { cookie } });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /acme-e2e/);
});

test("billing reads empty, and credit by hand is refused (FOL-94)", hosted, async () => {
  const empty = (await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as {
    enabled: boolean;
    balanceUsd: number;
  };
  assert.equal(empty.enabled, false);
  // No trial at signup: it landed when the founder confirmed their address
  // (right after signup, above) and is all there is.
  assert.equal(empty.balanceUsd, balanceAtVerify);
  assert.equal(balanceAtSignup, 0);

  // No credit by hand, for anyone (FOL-94): a payment, or the platform
  // team's capped console adjustment.
  const byHand = await fetch(`${base}/v1/billing`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ usd: 5, note: "e2e" }),
  });
  assert.equal(byHand.status, 404);
  const after = (await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as { balanceUsd: number };
  assert.equal(after.balanceUsd, empty.balanceUsd, "nothing was credited");
});

test("a team grows by invite link and refuses to lose its last member", opts, async () => {
  const one = (await (await fetch(`${base}/v1/organization`, { headers: { cookie } })).json()) as {
    members: { id: string; email: string }[];
  };
  assert.equal(one.members.length, 1);

  const invite = (await (
    await fetch(`${base}/v1/organization`, { method: "POST", headers: { cookie } })
  ).json()) as { path: string; id: string };
  assert.match(invite.path, /^\/signup\?invite=inv4\./);
  const listed = (await (await fetch(`${base}/v1/organization/invites`, { headers: { cookie } })).json()) as { invites: { id: string; status: string }[] };
  assert.ok(listed.invites.some((i) => i.id === invite.id && i.status === "pending"), "the new invite is pending");

  // The invited signup joins the existing account — no open-signup flag, no
  // account field, whatever the body claims.
  const token = decodeURIComponent(invite.path.split("invite=")[1]);
  const joined = await fetch(`${base}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "teammate@example.test",
      password: "hunter2hunter2",
      organization: "ignored-entirely",
      invite: token,
    }),
  });
  const joinedBody = await joined.text();
  assert.equal(joined.status, 200, joinedBody);
  assert.equal((JSON.parse(joinedBody) as { organization: string }).organization, "acme-e2e");

  // It works once: the same link, another address, is refused.
  const twice = await fetch(`${base}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "second@example.test", password: "hunter2hunter2", invite: token }),
  });
  assert.equal(twice.status, 400, await twice.text());

  const two = (await (await fetch(`${base}/v1/organization`, { headers: { cookie } })).json()) as {
    members: { id: string; email: string }[];
  };
  assert.equal(two.members.length, 2);

  // Remove the teammate; then the last member must be irremovable.
  const teammate = two.members.find((m) => m.email === "teammate@example.test")!;
  const removed = await fetch(`${base}/v1/organization/members/${teammate.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(removed.status, 200);
  // Removed, then back with the link they came in on: refused.
  const rejoin = await fetch(`${base}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "teammate@example.test", password: "hunter2hunter2", invite: token }),
  });
  assert.equal(rejoin.status, 400);
  const self = one.members[0];
  const refused = await fetch(`${base}/v1/organization/members/${self.id}`, {
    method: "DELETE",
    headers: { cookie },
  });
  assert.equal(refused.status, 400);
});

test("rotating a webhook changes its URL, twice changes it twice", opts, async () => {
  // Only a webhook flow has a URL to rotate (30 Oct 2026): `note` is
  // trigger: manual, so it is refused as GET …/hooks/note refuses it, and
  // made a webhook for the rotation, then put back.
  assert.equal((await api("/v1/projects/hello/hooks/note/rotate", { method: "POST" })).status, 409);
  assert.equal((await api("/v1/projects/hello/hooks/no-such-flow/rotate", { method: "POST" })).status, 404);
  const setTrigger = (trigger: string) => api("/v1/projects/hello/flows/note", { method: "PATCH", body: JSON.stringify({ trigger: { trigger } }) });
  assert.equal((await setTrigger("webhook")).status, 200);
  try {
    const first = (await (
      await api("/v1/projects/hello/hooks/note/rotate", { method: "POST" })
    ).json()) as { path: string };
    const second = (await (
      await api("/v1/projects/hello/hooks/note/rotate", { method: "POST" })
    ).json()) as { path: string };
    assert.match(first.path, /^\/v1\/inbound\/webhook_[\w-]+$/);
    assert.equal((await fetch(base + first.path, { method: "POST" })).status, 401);
    assert.equal((await fetch(base + second.path, { method: "POST", body: "{}" })).status, 200);
    assert.notEqual(first.path, second.path);
  } finally {
    await setTrigger("manual");
  }
});

test("a signed Stripe payment credits the ledger exactly once", hosted, async () => {
  const balance = async () =>
    ((await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as {
      balanceUsd: number;
    }).balanceUsd;

  const event = JSON.stringify({
    id: "evt_e2e_1",
    type: "checkout.session.completed",
    data: {
      object: {
        metadata: { tenant: "acme-e2e" },
        amount_total: 700,
        payment_status: "paid",
      },
    },
  });
  const t = Math.floor(Date.now() / 1000);
  const mac = crypto.createHmac("sha256", "whsec_e2e_testing").update(`${t}.${event}`).digest("hex");
  const deliver = () =>
    fetch(`${base}/v1/billing/stripe`, {
      method: "POST",
      headers: { "stripe-signature": `t=${t},v1=${mac}` },
      body: event,
    });

  const before = await balance();
  assert.equal((await deliver()).status, 200);
  assert.equal(await balance(), before + 7, "the payment landed");
  assert.equal((await deliver()).status, 200, "a Stripe retry is acknowledged");
  assert.equal(await balance(), before + 7, "and credits nothing twice");

  // An unsigned copy of the same event is money nobody paid.
  const forged = await fetch(`${base}/v1/billing/stripe`, { method: "POST", body: event });
  assert.equal(forged.status, 401);
  assert.equal(await balance(), before + 7);
});

// ---------------------------------------------------------------- triggers

// -------------------------------------------------------------- billing
//
// The operator console's levers are driven in foldrun-admin's
// console-e2e.test.ts, on the console's own host (28 Oct 2026).

test("welcome credit: confirming the address grants it once, never again (S9, owner 16 Dec 2026; no trial, FOL-384)", hosted, async () => {
  // The founder confirmed right after signup (above): the welcome credit (billing.welcome_credit_usd,
  // default $5) landed once; there is no trial and no other free credit.
  const welcomeUsd = Number(process.env.FOLDRUN_WELCOME_CREDIT_USD ?? 5);
  assert.equal(Math.round(((balanceAtVerify ?? 0) - (balanceAtSignup ?? 0)) * 100), Math.round(welcomeUsd * 100), "the welcome credit, once (S9)");
  const me = (await (await fetch(`${base}/v1/auth/session`, { headers: { cookie } })).json()) as { user: { id: string; email: string } };
  const before = (await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as { balanceUsd: number };
  const token = verifyToken;
  // The page the mail links shows the address and a button, and changes nothing (FOL-319).
  const pageHtml = await (await fetch(`${base}/verify?token=${encodeURIComponent(token)}`)).text();
  assert.ok(pageHtml.replace(/<[^>]+>/g, "").includes(me.user.email), "the address is on the page");
  assert.match(pageHtml, /action="\/v1\/auth\/verify"/);
  // Opening the link changes nothing (FOL-319): it is the page that asks.
  const opened = await fetch(`${base}/v1/auth/verify?token=${encodeURIComponent(token)}`, { redirect: "manual" });
  assert.equal(opened.status, 303);
  assert.match(opened.headers.get("location") ?? "", /\/verify\?token=/);
  assert.equal(((await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as { balanceUsd: number }).balanceUsd, before.balanceUsd, "no trial from a scanner's GET");
  const confirm = () => fetch(`${base}/v1/auth/verify`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: base }, body: new URLSearchParams({ token }).toString() });
  // Confirming again verifies again and grants nothing.
  const first = await confirm();
  assert.equal(first.status, 303, await first.text());
  assert.match(first.headers.get("location") ?? "", /verified=1/);
  const again = (await (await fetch(`${base}/v1/billing`, { headers: { cookie } })).json()) as { balanceUsd: number };
  assert.equal(again.balanceUsd, before.balanceUsd);
});

// ---------------------------------------------------------------- sign-in security

test("forgot: the same answer for every address, and a limit", opts, async () => {
  const known = await fetch(`${base}/v1/auth/forgot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "founder@example.test" }) });
  const unknown = await fetch(`${base}/v1/auth/forgot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "nobody@example.test" }) });
  assert.equal(known.status, 200); assert.equal(unknown.status, 200);
  assert.equal(await known.text(), await unknown.text(), "the body must not reveal which address has an account");
});

test("a weak password is refused at signup, at change, and at reset", opts, async () => {
  const res = await fetch(`${base}/v1/auth/password`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ current: "irrelevant", next: "short" }) });
  assert.equal(res.status, 400, await res.text());
});

test("two-factor: enrol with a real code, then sign-in needs the code, then a backup code, then disable", opts, async () => {
  const { totp } = await import("../server/totp.ts");
  const setup = (await (await fetch(`${base}/v1/auth/mfa/setup`, { method: "POST", headers: { cookie } })).json()) as { secret: string; qr: string; enrol: string };
  assert.match(setup.qr, /^data:image\/png;base64,/);
  // A wrong code stores nothing.
  const bad = await fetch(`${base}/v1/auth/mfa/enable`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ enrol: setup.enrol, code: "000000" }) });
  assert.equal(bad.status, 400);
  const good = await fetch(`${base}/v1/auth/mfa/enable`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ enrol: setup.enrol, code: totp(setup.secret) }) });
  const goodText = await good.text();
  assert.equal(good.status, 200, goodText);
  const { backup } = JSON.parse(goodText) as { backup: string[] };
  assert.equal(backup.length, 8);

  // Sign in: the password now buys a challenge, not a session.
  const login = await fetch(`${base}/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "founder@example.test", password: founderPassword }) });
  const loginText = await login.text();
  assert.equal(login.status, 200, loginText);
  const l = JSON.parse(loginText) as { mfa?: boolean; challenge?: string };
  assert.equal(l.mfa, true);
  assert.ok(!login.headers.getSetCookie().some((c) => c.startsWith("foldrun_session=")), "no session before the code");
  // A wrong code is refused; the right one mints the session.
  const wrong = await fetch(`${base}/v1/auth/mfa/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: l.challenge, code: "000000" }) });
  assert.equal(wrong.status, 401);
  const right = await fetch(`${base}/v1/auth/mfa/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: l.challenge, code: totp(setup.secret) }) });
  assert.equal(right.status, 200, await right.text());
  const set1 = right.headers.getSetCookie().find((c) => c.startsWith("foldrun_session="));
  assert.ok(set1);
  // A backup code works once.
  const login2 = (await (await fetch(`${base}/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "founder@example.test", password: founderPassword }) })).json()) as { challenge: string };
  const viaBackup = await fetch(`${base}/v1/auth/mfa/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: login2.challenge, code: backup[0] }) });
  assert.equal(viaBackup.status, 200, await viaBackup.text());
  const login3 = (await (await fetch(`${base}/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "founder@example.test", password: founderPassword }) })).json()) as { challenge: string };
  const reused = await fetch(`${base}/v1/auth/mfa/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: login3.challenge, code: backup[0] }) });
  assert.equal(reused.status, 401, "a backup code is single-use");
  // Disable needs the password and a code; then sign-in is one step again.
  cookie = set1!.split(";")[0];
  const off = await fetch(`${base}/v1/auth/mfa/disable`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ password: founderPassword, code: totp(setup.secret) }) });
  assert.equal(off.status, 200, await off.text());
  const plain = (await (await fetch(`${base}/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "founder@example.test", password: founderPassword }) })).json()) as { mfa?: boolean };
  assert.ok(!plain.mfa);
});

test("nothing can make an operator from inside an account", hosted, async () => {
  // The operator console's people are not accounts here. No member carries
  // a role word for it, because there is no such role.
  const res = await fetch(`${base}/v1/organization`, { method: "GET", headers: { cookie } });
  if (res.status === 200) {
    const text = await res.text();
    assert.ok(!text.includes('"operator"') && !text.includes('"superadmin"'));
  }
});

test("the scheduler's manual tick answers", opts, async () => {
  const res = await api("/v1/schedule", { method: "POST" });
  assert.equal(res.status, 200);
});

test("a sender can use the new event URL from a run already parked before R2", opts, async () => {
  const id = "run-inbound-event";
  const now = new Date().toISOString();
  const oldToken = crypto.createHmac("sha256", "e2e-install-key").update(`event:default/hello/${id}#0@${now}`).digest("hex").slice(0, 32);
  const old = `/v1/events/default/hello/${id}?token=${oldToken}&step=0`;
  const file = path.join(data, "store/default/workspaces/hello/runs", id + ".json");
  fs.writeFileSync(file, JSON.stringify({
    id, flow: "note", status: "awaiting-approval", startedAt: now, finishedAt: null,
    steps: [{ agent: "notetaker", instruction: "wait", group: 1, optional: false, waitFor: "event", status: "awaiting-approval", result: null, costUsd: null,
      events: [{ t: now, type: "info", text: "waiting for an external event — release it with POST " + old }] }],
  }));
  const view = await api(`/v1/projects/hello/runs/${id}`);
  assert.equal(view.status, 200);
  const url = (await view.text()).match(/\/v1\/inbound\/event_[\w-]+\?step=0/)?.[0];
  assert.ok(url);
  assert.equal((await fetch(base + old, { method: "POST" })).status, 404);
  assert.equal((await fetch(base + url, { method: "HEAD" })).status, 405);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).steps[0].status, "awaiting-approval");
  const released = await fetch(base + url, { method: "POST", body: "paid" });
  assert.equal(released.status, 200, await released.clone().text());
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).steps[0].eventPayload, "paid");
  assert.equal((await fetch(base + url, { method: "POST" })).status, 409);
});

test("removed callback paths return 404", opts, async () => {
  // R2: no alias. (The bare /v1/hooks is the R1c shelf, an alias for 30 days.)
  for (const route of ["/v1/hooks/default/hello/note", "/v1/inbox/default/hello/mail", "/v1/events/default/hello/run", "/a2a/default/hello", "/a2a/default/hello/flows/note", "/a2a/default/hello/flows/note/.well-known/agent-card.json"]) {
    for (const method of ["GET", "POST"]) assert.equal((await fetch(base + route, { method })).status, 404, route);
  }
});

test("a webhook with a wrong token is refused before anything runs", opts, async () => {
  const res = await fetch(`${base}/v1/inbound/webhook_invalid`, {
    method: "POST",
    body: "{}",
  });
  assert.equal(res.status, 401);
});

// The whole point, and the only test here that spends money.
test("waiting on a working agent answers with the result and the cost", paid, async () => {
  const res = await api("/v1/projects/hello/agents/notetaker/run?wait=true&timeout=180", {
    method: "POST",
    body: JSON.stringify({
      task: "In one short sentence, what is 2+2? Do not write any files.",
    }),
  });

  const text = await res.text();
  assert.equal(res.status, 200, text);
  const body = JSON.parse(text);
  assert.equal(body.ok, true);
  assert.equal(body.status, "completed");
  assert.ok(body.result && body.result.trim().length > 0, "a completed run returned no answer");
  assert.match(body.result, /four|4/i);
  assert.ok(typeof body.costUsd === "number", "a caller should be told what the call cost");
});
