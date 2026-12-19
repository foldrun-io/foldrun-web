import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PushJob } from "@/platform/repo-push";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "push-worker-"));
process.env.FOLDRUN_SECRET_KEY = "push-worker-test-key";
process.env.FOLDRUN_PUBLIC_URL = "https://dash.example.test";
delete process.env.FOLDRUN_DATABASE_URL;
const { listRevisions } = await import("@/lib/history");
const { workspaceDir } = await import("@/lib/store");
const { packSnapshot } = await import("@/lib/snapshot-archive");
const { bindGithubInstallation, saveGitlabConnection } = await import("@/platform/repo-connections");
const { writeRepoLink } = await import("@/platform/repo-links");
const { hop_ } = await import("@/platform/ssrf");
const queue = await import("@/platform/repo-push");
const connect = await import("../server/repo-connect.ts");
let next: PushJob;
let result: { status: string; reason?: string } | undefined;
let newer = false;
let onTick: (() => Promise<void>) | undefined;
const grants: unknown[] = [];
mock.module("@/platform/repo-push", { namedExports: {
  ...queue, saveProviderCheck: async () => {}, workPush: async (run: (job: PushJob) => Promise<typeof result>) => { if (onTick) await onTick(); else result = await run(next); },
  newerPush: async () => newer, applyCurrentPush: async (_job: PushJob, _stale: Error, write: () => unknown) => write(),
} });
mock.module("../server/repo-connect.ts", { namedExports: {
  ...connect, githubApp: () => ({ appId: "99" }), installationToken: async (_app: unknown, _id: string, grant: unknown) => { grants.push(grant); return "temporary"; },
  gitlabTokenFor: async () => ({ app: { base: "https://gitlab.example.test" }, token: "temporary" }),
} });
const { runRepoPushJobs } = await import("../server/repo-push-worker.ts");

for (const provider of ["github","gitlab"] as const) {
  test(provider + " deploys the pinned archive even if reporting fails", async (t) => {
    const tenant = provider + "-test";
    const { connection } = provider === "github"
      ? await bindGithubInstallation({ tenant, brand: "foldrun", installationId: "99", account: "org", accountType: "Organization", createdBy: "previous-member" })
      : await saveGitlabConnection({ tenant, brand: "foldrun", host: "gitlab.example.test", userId: "12", account: null, createdBy: "previous-member", tokens: { access:"a",refresh:"r",expiresAt:Date.now()+86400000 } });
    const project = "site";
    const root = workspaceDir(tenant, project);
    fs.mkdirSync(path.join(root,"memory"), {recursive:true});
    fs.writeFileSync(path.join(root,"memory","who.md"),"keep this");
    fs.writeFileSync(path.join(root,"memory","index.bin"),Buffer.from([0,255]));
    fs.writeFileSync(path.join(root,"AGENTS.md"),"# Previous");
    const link = { connectionId: connection.id, provider, repo: "org/app", repoId: "42", branch: "main", linkedAt: "now", linkedBy: "previous-member" };
    writeRepoLink(tenant, project, link);
    next = { ...link, id: 1, tenant, project, folder: "", sha: "3".repeat(40), pusher: "external-contributor", delivery: "delivery-1",
      manual: false, providerCheckId: null, confirmedRemoved: null, waitingSince: null, retryAt: null, status: "queued", createdAt: new Date(), reason: null };
    const source = "---\nname: site\n---\n\nDeployed from git.\n";
    let archive = packSnapshot([{ path: "prefix/AGENTS.md", mode: 0o644, content: Buffer.from(source) }]).archive;
    let lostCheck = "";
    const recoveredMethods: string[] = [];
    const states: string[] = [];
    const requests: string[] = [];
    const guarded: string[] = [];
    t.mock.method(hop_, "fetch", (url: string, init: RequestInit) => {
      guarded.push(url);
      return globalThis.fetch(url, init);
    });
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      requests.push(url.href);
      const authorization = new Headers(init?.headers).get("authorization");
      if (url.hostname === "codeload.github.com") {
        assert.equal(authorization, null);
        return new Response(new Uint8Array(archive));
      }
      assert.equal(authorization, "Bearer temporary");
      if (url.pathname.includes("/tarball/")) return new Response(null, {status:302, headers:{location:"https://codeload.github.com/org/app/tar.gz/" + next.sha}});
      if (url.pathname.endsWith("/archive.tar.gz")) return new Response(new Uint8Array(archive));
      if (provider === "github") {
        if (init?.method === "GET") return Response.json({ check_runs: lostCheck ? [{ name: lostCheck, id: 123, external_id: String(next.id), app: { id: 99 } }] : [] });
        if (lostCheck) recoveredMethods.push(init?.method ?? "GET");
        const body = JSON.parse(String(init?.body));
        states.push(body.conclusion ?? body.status);
        assert.equal(body.details_url,"https://dash.example.test/dashboard/site/history");
        if (next.id === 2 && body.status === "queued" && init?.method === "POST") {
          lostCheck = body.name;
          throw new Error("lost create-check response");
        }
        if (body.status === "queued") return Response.json({ id: 123 }, { status: 201 });
        assert.equal(init?.method, "PATCH");
      } else {
        states.push(new URLSearchParams(String(init?.body)).get("state")!);
      }
      return Response.json({}, { status: 503 });
    };
    try {
      await runRepoPushJobs();
      assert.equal(result?.status, "failed");
      assert.match(result?.reason ?? "", /instructions:write/);
      assert.equal(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), "# Previous");
      states.length = 0;
      grants.length = 0;
      archive = packSnapshot([
        { path: "prefix/AGENTS.md", mode: 0o644, content: Buffer.from("# Previous") },
        { path: "prefix/agents/worker/agent.md", mode: 0o644, content: Buffer.from("---\nname: worker\ndescription: does work\n---\n\nWork.\n") },
      ]).archive;
      const runs = path.join(root, "runs");
      fs.mkdirSync(runs, { recursive: true });
      const running = path.join(runs, "r1.json");
      fs.writeFileSync(running, JSON.stringify({ id: "r1", flow: "publish", status: "running", startedAt: new Date().toISOString(), steps: [] }));
      const valid = archive;
      archive = packSnapshot([{ path: "prefix/AGENTS.md", mode: 0o644, content: Buffer.from(source) }]).archive;
      await runRepoPushJobs();
      assert.equal(result?.status, "failed");
      assert.match(result?.reason ?? "", /instructions:write/);
      archive = valid;
      states.length = 0;
      await runRepoPushJobs();
      assert.deepEqual(result, { status: "queued", reason: "Waiting for runs" });
      assert.deepEqual(states, provider === "github" ? ["queued", "in_progress"] : ["pending", "running"]);
      assert.ok(!fs.existsSync(path.join(root, "agents/worker/agent.md")));
      next = { ...next, reason: "Waiting for runs", waitingSince: new Date(Date.now() - 30 * 60_000) };
      states.length = 0;
      await runRepoPushJobs();
      assert.equal(result?.status, "failed");
      assert.match(result?.reason ?? "", /waiting for runs.*30 minutes/i);
      assert.deepEqual(states, provider === "github" ? ["failure"] : ["failed"]);
      newer = true;
      try {
        await runRepoPushJobs();
        assert.equal(result?.status, "superseded");
      } finally { newer = false; }
      next = { ...next, waitingSince: new Date() };
      fs.unlinkSync(running);
      states.length = 0;
      await runRepoPushJobs();
      assert.deepEqual(states, ["success"]);
      const revision = (await listRevisions(tenant, project))[0];
      assert.equal(JSON.parse(revision.message).delivery, "delivery-1");
      assert.equal(revision.by, "key:git:" + provider + ":external-contributor");
      next = { ...next, status: "in_progress" };
      await runRepoPushJobs();
      assert.equal(result?.status, "success", "the revision survived the lost job result");
      next = { ...next, status: "queued", id: 2, waitingSince: null, reason: null, sha: "4".repeat(40), delivery: "delivery-2" };
      states.length = 0;
      grants.length = 0;
      await runRepoPushJobs();
      const latest = (await listRevisions(tenant, project))[0];
      assert.equal(latest.commit, next.sha);
      assert.equal(JSON.parse(latest.message).delivery, next.delivery);
    } finally { globalThis.fetch = original; }
    assert.equal(result?.status, "success", result?.reason);
    assert.match(fs.readFileSync(path.join(root,"agents/worker/agent.md"),"utf8"), /does work/);
    assert.equal(fs.readFileSync(path.join(root,"memory","who.md"),"utf8"),"keep this");
    assert.deepEqual(fs.readFileSync(path.join(root,"memory","index.bin")),Buffer.from([0,255]));
    assert.ok(requests.every(url => !url.includes("temporary")));
    if (provider === "github") {
      assert.deepEqual(recoveredMethods, ["PATCH", "PATCH"]);
      assert.ok(requests.includes("https://api.github.com/repos/org/app/tarball/" + next.sha));
      assert.deepEqual(grants.filter(g => JSON.stringify(g).includes("contents")), [{ repositories:["app"], permissions:{contents:"read"} }]);
      assert.deepEqual(states, ["queued","in_progress","success"]);
    } else {
      assert.deepEqual(guarded, requests);
      assert.ok(requests.includes("https://gitlab.example.test/api/v4/projects/42/repository/archive.tar.gz?sha=" + next.sha));
      assert.deepEqual(states, ["pending","running","success"]);
    }
  });
}

test("a second tick can service another project while the first deploy runs", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let ticks = 0;
  onTick = async () => { if (++ticks === 1) await gate; };
  const first = runRepoPushJobs();
  try {
    await runRepoPushJobs();
    assert.equal(ticks, 2);
  } finally {
    release();
    await first;
    onTick = undefined;
  }
});
