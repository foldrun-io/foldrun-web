import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";
import { withGit, type PrivateGit } from "@/platform/git-rpc";
import type { LandRecord, RepoHead } from "@/platform/organization-repo";

process.env.FOLDRUN_GIT_ENABLED = "true";
const heads = await import("@/platform/organization-repo");
const api = await import("../server/api.ts");
const owners = new Map<string, string>();
const submitted = new Map<string, string>();
const receipts = new Map<string, LandRecord["answer"]>();
const jobs: string[] = [];
let current: RepoHead;
let bundle: Buffer;
let competitor: { head: RepoHead; repo: string } | undefined;
let races = 0;
let refuseLandAttempts = 0;
let queue = Promise.resolve();
mock.module("@/platform/organization-repo", { namedExports: {
  ...heads,
  agentOwner: async (_: RepoHead, ref: string) => owners.get(ref),
  submittedRef: async (_: RepoHead, owner: string, sha: string) => submitted.get(owner + sha),
  landReceipt: async (_: RepoHead, owner: string, sha: string) => receipts.get(owner + sha),
  publishBundle: async (base: RepoHead, sha: string, bytes: Buffer, change: { projects: string[]; land?: LandRecord; proposal?: { owner: string; ref: string; sha: string }; push?: boolean }) => {
    if (change.land && refuseLandAttempts > 0) { refuseLandAttempts--; throw new heads.RepoRace(); }
    if (competitor && change.land) {
      // The competing push restores the winning proposal bundle before moving main.
      const competing = competitor;
      competitor = undefined;
      await withGit(null, new AbortController().signal, async rival => {
        await rival.restore(bundle, current.mainSha!);
        await rival.command(["fetch", competing.repo, competing.head.mainSha!]);
        await rival.command(["update-ref", "refs/heads/main", competing.head.mainSha!]);
        bundle = await rival.bundle();
        current = { ...competing.head, generation: current.generation + 1 };
      });
    }
    if (current.generation !== base.generation) { races++; throw new heads.RepoRace(); }
    const generation = base.generation + 1;
    current = { ...base, mainSha: sha, bytes: bytes.length, generation, bundleVersion: String(generation) };
    bundle = bytes;
    if (change.proposal) {
      owners.set(change.proposal.ref, change.proposal.owner);
      submitted.set(change.proposal.owner + change.proposal.sha, change.proposal.ref);
    }
    if (change.land) receipts.set(change.land.owner + change.land.answer.sha, change.land.answer);
    if (change.push) jobs.push(...change.projects.map(folder => sha + ":" + folder));
    return current;
  },
} });
mock.module("@/platform/organization-repo-source", { namedExports: {
  pendingSource: async () => false,
  loadOrganizationMain: async (git: PrivateGit) => { const head = current; await git.restore(bundle, head.mainSha!); return head; },
} });
// Model the shared repository link lock used by both HTTP entry points.
mock.module("../server/gitlab-repo-hooks.ts", { namedExports: { withRepoChanges: (_: string, work: () => Promise<unknown>) => {
  const result = queue.then(work);
  queue = result.then(() => {}, () => {});
  return result;
} } });
mock.module("../server/api-limits.ts", { namedExports: { apiGate: async () => ({}) } });
mock.module("../server/api.ts", { namedExports: { ...api, requirePermission: async (req: Request) => {
  const id = req.headers.get("authorization")!.slice(7);
  return { tenant: "acme", actor: { id, name: id, kind: "key", role: "editor", workspaces: ["site"], credential: { key: id } } };
} } });
const { gitHttp } = await import("../server/organization-git.ts");
const { POST } = await import("../app/v1/organization/repo/land/route.ts");

async function commit(git: PrivateGit, base: string | null, files: Record<string, string | null>) {
  await git.command(base ? ["read-tree", base] : ["read-tree", "--empty"]);
  for (const [file, content] of Object.entries(files)) {
    if (content === null) await git.command(["update-index", "--index-info"], Buffer.from("0 " + "0".repeat(40) + "\t" + file + "\n"));
    else {
      const blob = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from(content))).toString().trim();
      await git.command(["update-index", "--add", "--cacheinfo", "100644", blob, file]);
    }
  }
  const tree = (await git.command(["write-tree"])).toString().trim();
  return (await git.command(["commit-tree", tree, ...(base ? ["-p", base] : []), "-m", "Edit"])).toString().trim();
}

test("twenty agent pushes preserve both sides of the CAS race and deploy each clean merge once", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-land-"));
  const env = { FOLDRUN_DATA: root, FOLDRUN_GIT_CONCURRENCY: "24", FOLDRUN_GIT_REQUEST_MS: "300000" };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["site", "other"]) fs.mkdirSync(path.join(root, "acme/workspaces", name), { recursive: true });
  await withGit(null, new AbortController().signal, async client => {
    const shared = "projects/site/shared.md";
    const moved = "projects/site/move.md";
    const destination = "projects/other/move.md";
    const definition = "projects/site/agents/helper/agent.md";
    const base = await commit(client, null, { [shared]: "start", [moved]: "old location", [definition]: "helper" });
    await client.command(["update-ref", "refs/heads/main", base]);
    bundle = await client.bundle();
    current = { id: "acme-repo", tenant: "acme", mainSha: base, generation: 1, bundleVersion: "1", bytes: bundle.length } as RepoHead;
    const competing = await commit(client, base, { [shared]: "on main", [moved]: null, [destination]: "old location" });
    await client.command(["update-ref", "refs/heads/main", competing]);
    competitor = { head: { ...current, mainSha: competing, generation: 2 }, repo: client.repo };
    const push = async (i: number, sha: string, old = "0".repeat(40), owner = i) => {
      const ref = "refs/agents/session-" + i;
      const pack = await client.command(["pack-objects", "--stdout", "--revs"], Buffer.from(sha + "\n^" + base + "\n"));
      const line = old + " " + sha + " " + ref + "\0report-status\n";
      const body = Buffer.concat([Buffer.from((4 + line.length).toString(16).padStart(4, "0") + line + "0000"), pack]);
      const req = new NextRequest("https://example.test/git", { method: "POST", body, headers: {
        authorization: "Basic " + Buffer.from("git:agent-" + owner).toString("base64"), "content-type": "application/x-git-receive-pack-request",
      } });
      return gitHttp(req, "acme.git", "git-receive-pack");
    };
    const commits: string[] = [];
    for (let i = 0; i < 20; i++) commits.push(await commit(client, base, { [i < 10 ? "projects/site/file-" + i : shared]: "agent " + i }));
    const results = await Promise.all(commits.map((sha, i) => push(i, sha)));
    for (const [i, res] of results.entries()) {
      const status = await res.text();
      assert.equal(res.status, 200, status);
      if (i < 10) assert.match(status, /ok refs\/agents/);
      else {
        assert.match(status, /ng refs\/agents/);
        const detail = receipts.get("agent-" + i + commits[i])!.conflicts!;
        assert.deepEqual(detail.map(x => x.path), [shared]);
        for (const [side, revision] of [["base", base], ["ours", competing], ["theirs", commits[i]]] as const)
          assert.equal(detail[0][side], (await client.command(["rev-parse", revision + ":" + shared])).toString().trim());
      }
    }
    assert.ok(races > 0);
    await client.restore(bundle, current.mainSha!);
    for (let i = 0; i < 10; i++) {
      await client.command(["merge-base", "--is-ancestor", commits[i], current.mainSha!]);
      assert.equal((await client.command(["show", current.mainSha + ":projects/site/file-" + i])).toString(), "agent " + i);
    }
    assert.equal((await client.command(["show", current.mainSha + ":" + shared])).toString(), "on main");
    assert.equal(jobs.length, 10);
    assert.equal(new Set(jobs).size, 10);
    assert.ok(jobs.every(job => job.endsWith(":site")));
    const repeat = async (i: number, body: object) => POST(new NextRequest("https://example.test/v1/organization/repo/land", {
      method: "POST", headers: { authorization: "Bearer agent-" + i }, body: JSON.stringify(body),
    }));
    for (const i of [0, 10]) {
      for (const target of [{ ref: "refs/agents/session-" + i }, { sha: commits[i] }]) {
        const reply = await repeat(i, target);
        assert.equal(reply.status, i ? 409 : 200);
        assert.deepEqual(await reply.json(), receipts.get("agent-" + i + commits[i]));
      }
    }
    assert.equal((await repeat(12, { ref: "refs/agents/session-0" })).status, 404);
    assert.equal((await push(21, await commit(client, base, { [moved]: "edit moves outside scope" }))).status, 403);
    assert.equal((await push(22, await commit(client, base, { [definition]: null }))).status, 409);
    assert.equal(jobs.length, 10);
    const bulk = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["projects/site/file-" + i, null]));
    assert.equal((await push(23, await commit(client, current.mainSha, bulk))).status, 409);
    const retry = await commit(client, current.mainSha, { "projects/site/retry": "resume" });
    const prior = current.mainSha;
    refuseLandAttempts = 5;
    assert.equal((await push(24, retry)).status, 409);
    assert.equal(current.mainSha, prior);
    assert.equal(jobs.length, 10);
    const resumed = await repeat(24, { sha: retry });
    assert.equal(resumed.status, 200, await resumed.clone().text());
    assert.equal((await resumed.json()).main, current.mainSha);
    assert.equal(jobs.length, 11);
    // Resolve on the agent branch with main as the other parent. The agent
    // inherits the other Project's rename from main without writing there.
    await client.restore(bundle, current.mainSha!);
    const resolved = await commit(client, current.mainSha, { [shared]: "resolved" });
    const tree = (await client.command(["rev-parse", resolved + "^{tree}"])).toString().trim();
    const fix = (await client.command(["commit-tree", tree, "-p", commits[10], "-p", current.mainSha!, "-m", "Resolve"])).toString().trim();
    const accepted = await push(10, fix, commits[10]);
    assert.match(await accepted.text(), /ok refs\/agents/);
    assert.equal(jobs.length, 12);
  });
});
