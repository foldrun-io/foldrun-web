import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withGit } from "@/platform/git-rpc";
import type { PushJob } from "@/platform/repo-push";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "builtin-deploy-"));
process.env.FOLDRUN_DATA = root;
delete process.env.FOLDRUN_DATABASE_URL;
after(() => fs.rmSync(root, { recursive: true, force: true }));
const heads = await import("@/platform/organization-repo");
const queue = await import("@/platform/repo-push");
const { workspaceDir, accountDir } = await import("@/lib/store");
const { listRevisions } = await import("@/lib/history");
const { stageSourceRevision } = await import("@/platform/organization-repo-source");
let main: string;
let bundle: Buffer;
let pending = false;
let newer = false;
mock.module("@/platform/organization-repo", { namedExports: {
  ...heads, organizationRepo: async () => ({ id: "repo", mainSha: main, generation: 1 }),
  readBundle: async () => bundle,
  withOrganizationMain: async (_base: unknown, apply: () => unknown) => {
    if (pending) throw new heads.RepoRace();
    return apply();
  },
} });
mock.module("@/platform/organization-repo-source", { namedExports: { pendingSource: async () => pending } });
mock.module("@/platform/repo-push", { namedExports: { ...queue, newerPush: async () => newer } });
const { builtinDeploy } = await import("../server/builtin-deploy.ts");

function job(tenant: string, project = "site"): PushJob {
  return { id: 1, tenant, project, provider: "foldrun", folder: "projects/" + project, sha: main,
    repoId: "repo", linkedAt: "repo", connectionId: "repo", repo: tenant, branch: "main",
    pusher: "developer", delivery: "push", status: "queued", confirmedRemoved: null, manual: false,
    reason: null, waitingSince: null, retryAt: null, createdAt: new Date(), providerCheckId: null };
}

async function commit(files: Record<string, string>) {
  await withGit(null, new AbortController().signal, async git => {
    for (const [name, contents] of Object.entries(files)) {
      const oid = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from(contents))).toString().trim();
      await git.command(["update-index", "--add", "--cacheinfo", "100644", oid, name]);
    }
    if (Object.keys(files).some(file => file.startsWith("projects/site/"))) {
      const oid = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from("# Site"))).toString().trim();
      await git.command(["update-index", "--add", "--cacheinfo", "100644", oid, "projects/site/AGENTS.md"]);
    }
    const tree = (await git.command(["write-tree"])).toString().trim();
    main = (await git.command(["commit-tree", tree, "-m", "edit"])).toString().trim();
    await git.command(["update-ref", "refs/heads/main", main]);
    bundle = await git.bundle();
  });
}

function put(dir: string, rel: string, contents: string) {
  const name = path.join(dir, rel);
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, contents);
}

test("a queued push deploys the main tree including a subsequent dashboard edit", async () => {
  await commit({ "projects/site/knowledge/pushed.md": "---\ntype: note\n---\npush" });
  const push = job("current");
  await withGit(null, new AbortController().signal, async git => {
    await git.restore(bundle, main);
    await stageSourceRevision(git, "site", [
      { path: "AGENTS.md", content: "# Site" },
      { path: "knowledge/edited.md", content: "---\ntype: note\n---\nedit" },
      { path: "knowledge/old.md", content: "old" },
    ], false, ["knowledge/edited.md"]);
    const tree = (await git.command(["write-tree"])).toString().trim();
    main = (await git.command(["commit-tree", tree, "-p", main, "-m", "Dashboard edit"])).toString().trim();
    await git.command(["update-ref", "refs/heads/main", main]);
    bundle = await git.bundle();
  });
  const dir = workspaceDir(push.tenant, push.project);
  put(dir, "AGENTS.md", "# Site");
  put(dir, "knowledge/edited.md", "---\ntype: note\n---\nedit");
  put(dir, "knowledge/old.md", "old");
  const result = await builtinDeploy(push);
  assert.equal(result.status, "success", result.reason);
  assert.deepEqual(fs.readdirSync(path.join(dir, "knowledge")).sort(), ["edited.md", "index.md", "pushed.md"]);
  for (const [name, contents] of [["edited", "---\ntype: note\n---\nedit"], ["pushed", "---\ntype: note\n---\npush"]]) {
    assert.equal(fs.readFileSync(path.join(dir, "knowledge", name + ".md"), "utf8"), contents);
  }
  assert.equal((await listRevisions(push.tenant, push.project))[0].commit, main);
});

test("pending source keeps the job queued without changing live files", async () => {
  await commit({ "projects/site/knowledge/pushed.md": "---\ntype: note\n---\npush" });
  const push = job("race");
  put(workspaceDir(push.tenant, push.project), "AGENTS.md", "# Site");
  pending = true;
  try {
    const result = await builtinDeploy(push);
    assert.equal(result.status, "queued", result.reason);
    assert.ok(!fs.existsSync(path.join(workspaceDir(push.tenant, push.project), "knowledge/pushed.md")));
  } finally { pending = false; }
});

test("built-in pushes wait only for runs and resume or expire after 30 minutes", async () => {
  await commit({ "projects/site/knowledge/pushed.md": "---\ntype: note\n---\npush" });
  const push = job("runs");
  const dir = workspaceDir(push.tenant, push.project);
  put(dir, "AGENTS.md", "# Site");
  put(dir, "runs/r1.json", JSON.stringify({ id: "r1", flow: "publish", status: "running", startedAt: new Date().toISOString(), steps: [] }));
  assert.deepEqual(await builtinDeploy(push), { status: "queued", reason: "Waiting for runs" });
  assert.ok(!fs.existsSync(path.join(dir, "knowledge/pushed.md")));
  push.reason = "Waiting for runs";
  push.waitingSince = new Date(Date.now() - 30 * 60_000);
  assert.match((await builtinDeploy(push)).reason ?? "", /timed out after 30 minutes/);
  push.waitingSince = new Date();
  fs.unlinkSync(path.join(dir, "runs/r1.json"));
  assert.equal((await builtinDeploy(push)).status, "success");
});

test("organization deletions compare the live shelf with main and confirm large changes", async () => {
  await commit({ "library/knowledge/keep.md": "kept" });
  const push = job("shelf", "@library");
  const dir = accountDir(push.tenant);
  const removed = ["AGENTS.md", "library/skills/example/assets/photo.bin"];
  for (const rel of [...removed, "library/knowledge/keep.md", "library/retired/keep.txt"]) put(dir, rel, "old");
  const result = await builtinDeploy(push);
  assert.equal(result.status, "failed");
  assert.deepEqual(JSON.parse(result.reason!).removed.sort(), removed);
  assert.equal(fs.readFileSync(path.join(dir, removed[0]), "utf8"), "old");
  push.confirmedRemoved = [removed[0]];
  assert.equal((await builtinDeploy(push)).status, "failed");
  push.confirmedRemoved = removed;
  assert.equal((await builtinDeploy(push)).status, "success");
  for (const rel of removed) assert.ok(!fs.existsSync(path.join(dir, rel)));
  assert.equal(fs.readFileSync(path.join(dir, "library/retired/keep.txt"), "utf8"), "old");
  assert.equal(fs.readFileSync(path.join(dir, "library/knowledge/keep.md"), "utf8"), "kept");
  put(dir, "library/knowledge/obsolete.md", "obsolete");
  push.confirmedRemoved = null;
  assert.equal((await builtinDeploy(push)).status, "success");
  assert.ok(!fs.existsSync(path.join(dir, "library/knowledge/obsolete.md")));
});

test("a newer push supersedes a built-in job, including one waiting for runs", async () => {
  await commit({ "library/knowledge/keep.md": "keep" });
  const push = job("newer", "@library");
  push.reason = "Waiting for runs";
  push.waitingSince = new Date(0);
  newer = true;
  try { assert.equal((await builtinDeploy(push)).status, "superseded"); }
  finally { newer = false; }
});

test("invalid organization content reports the validation error on the job", async () => {
  await commit({ "library/unknown/file.md": "invalid" });
  const result = await builtinDeploy(job("invalid", "@library"));
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /unknown organization library folder/i);
});
