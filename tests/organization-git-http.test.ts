import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { gzipSync } from "node:zlib";
import { NextRequest } from "next/server";
import { withGit, type PrivateGit } from "@/platform/git-rpc";

const heads = await import("@/platform/organization-repo");
const api = await import("../server/api.ts");
let scoped = false;
let main = "";
let bundle: Buffer;
let published: string[] = [];
const head = () => ({ id: "local-test", tenant: "acme", mainSha: main, bytes: bundle.length, generation: 1, bundleVersion: "v1" });
mock.module("@/platform/organization-repo", { namedExports: { ...heads, publishBundle: async (_base: unknown, sha: string, bytes: Buffer, change: { projects: string[] }) => {
  main = sha; bundle = bytes; published = change.projects;
} } });
mock.module("@/platform/organization-repo-source", { namedExports: {
  pendingSource: async () => false,
  loadOrganizationMain: async (git: PrivateGit) => { await git.restore(bundle, main); return head(); },
} });
mock.module("../server/api-limits.ts", { namedExports: { apiGate: async () => ({}) } });
mock.module("../server/api.ts", { namedExports: { ...api, requirePermission: async (req: NextRequest) => {
  assert.equal(req.headers.get("authorization"), "Bearer fixture-token");
  return { tenant: "acme", actor: { kind: "key", name: "fixture", role: "admin", credential: { key: "fixture" }, workspaces: scoped ? ["site"] : null } };
} } });
const { gitHttp } = await import("../server/organization-git.ts");

test("Smart HTTP advertises v2, accepts a gzip stream, and queues only an authorized Project", async t => {
  process.env.FOLDRUN_GIT_ENABLED = "true";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-git-http-"));
  const before = process.env.FOLDRUN_DATA;
  process.env.FOLDRUN_DATA = root;
  t.after(() => { if (before === undefined) delete process.env.FOLDRUN_DATA; else process.env.FOLDRUN_DATA = before; fs.rmSync(root, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(root, "acme/workspaces/site"), { recursive: true });
  const signal = new AbortController().signal;
  await withGit(null, signal, async git => {
    const tree = (await git.command(["mktree"], Buffer.alloc(0))).toString().trim();
    main = (await git.command(["commit-tree", tree, "-m", "Initial"])).toString().trim();
    await git.command(["update-ref", "refs/heads/main", main]);
    bundle = await git.bundle();
  });
  const url = "https://example.test/v1/git/acme.git/";
  const authorization = "Basic " + Buffer.from("any:fixture-token").toString("base64");
  const discovery = () => gitHttp(new NextRequest(url + "info/refs?service=git-upload-pack", { headers: { authorization, "git-protocol": "version=2" } }), "acme.git", "info/refs");
  const adv = await discovery();
  assert.equal(adv.status, 200);
  assert.match(await adv.text(), /version 2/);
  scoped = true;
  assert.match(await (await discovery()).text(), /foldrun deploy/);
  const push = async (file: string, content: string | Buffer = "Instructions\n", ref = "refs/heads/main", message = "Edit") => withGit(null, signal, async git => {
    await git.restore(bundle, main);
    await git.command(["read-tree", main]);
    const blob = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from(content))).toString().trim();
    await git.command(["update-index", "--add", "--cacheinfo", "100644", blob, file]);
    const tree = (await git.command(["write-tree"])).toString().trim();
    const sha = (await git.command(["commit-tree", tree, "-p", main, "-m", message])).toString().trim();
    const pack = await git.command(["pack-objects", "--stdout", "--revs"], Buffer.from(sha + "\n^" + main + "\n"));
    const old = ref === "refs/heads/main" ? main : "0".repeat(40);
    const command = old + " " + sha + " " + ref + "\0report-status side-band-64k\n";
    const bytes = gzipSync(Buffer.concat([Buffer.from((4 + command.length).toString(16).padStart(4, "0") + command + "0000"), pack]));
    const body = new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(0, 8)); controller.enqueue(bytes.subarray(8)); controller.close(); } });
    return gitHttp(new NextRequest(url + "git-receive-pack", { method: "POST", duplex: "half", body, headers: {
      authorization, "content-encoding": "gzip", "content-type": "application/x-git-receive-pack-request",
    } }), "acme.git", "git-receive-pack");
  });
  const original = main;
  assert.equal((await push("AGENTS.md")).status, 403);
  assert.equal(main, original);
  const key = "ghp_" + "aB19Xz83LK".repeat(4);
  const refused = await push("projects/site/note.txt", key);
  assert.equal(refused.status, 200);
  const status = await refused.text();
  assert.match(status, /ng refs\/heads\/main secret found: projects\/site\/note.txt:1 \(secret\/hardcoded\)/);
  assert.ok(!status.includes(key));
  assert.equal(main, original);
  assert.deepEqual(published, []);
  const proposal = await push("projects/site/note.txt", key, "refs/agents/example");
  assert.match(await proposal.text(), /ng refs\/agents\/example secret found:/);
  assert.equal(main, original);
  assert.deepEqual(published, []);
  const reserved = await push("projects/site/agents/helper/agent.md", "---\nsecrets: [LD_PRELOAD]\n---\n");
  assert.match(await reserved.text(), /secret\/reserved-env-name/);
  const many = await push("projects/site/dist/notes.txt", Array(12).fill(key).join("\n"));
  assert.equal((await many.text()).split("(secret/hardcoded)").length - 1, 10);
  assert.equal(main, original);
  const ignored = await push("projects/site/note.txt", "<!-- foldrun-ignore secret/hardcoded: revoked fixture -->\n" + key);
  assert.match(await ignored.text(), /ok refs\/heads\/main/);
  const kept = main;
  const history = await withGit(null, signal, async git => {
    await git.restore(bundle, main);
    // Commit 1 adds a key, commit 2 restores main's tree: the tip diff is empty.
    await git.command(["read-tree", main]);
    const blob = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from(key))).toString().trim();
    await git.command(["update-index", "--add", "--cacheinfo", "100644", blob, "projects/site/later.txt"]);
    const tree = (await git.command(["write-tree"])).toString().trim();
    const added = (await git.command(["commit-tree", tree, "-p", main, "-m", "Add"])).toString().trim();
    const sha = (await git.command(["commit-tree", main + "^{tree}", "-p", added, "-m", "Remove"])).toString().trim();
    const pack = await git.command(["pack-objects", "--stdout", "--revs"], Buffer.from(sha + "\n^" + main + "\n"));
    const command = main + " " + sha + " refs/heads/main\0report-status\n";
    const body = Buffer.concat([Buffer.from((4 + command.length).toString(16).padStart(4, "0") + command + "0000"), pack]);
    return gitHttp(new NextRequest(url + "git-receive-pack", { method: "POST", duplex: "half", body, headers: {
      authorization, "content-type": "application/x-git-receive-pack-request",
    } }), "acme.git", "git-receive-pack");
  });
  assert.match(await history.text(), /ng refs\/heads\/main secret found: projects\/site\/later.txt:1 \(secret\/hardcoded\)/);
  assert.equal(main, kept);
  // A commit message is history too; what the scan cannot read is named.
  const told = await push("projects/site/told.txt", "fine\n", "refs/heads/main", "Use " + key);
  assert.match(await told.text(), /ng refs\/heads\/main secret found: commit [a-f0-9]{12}:1 \(secret\/hardcoded\)/);
  assert.equal(main, kept);
  const big = await push("projects/site/big.txt", key + "\n" + "x".repeat(600 * 1024));
  const bigReport = await big.text();
  assert.match(bigReport, /ok refs\/heads\/main/);
  assert.match(bigReport, /Not scanned for secrets: projects\/site\/big.txt \(over 512 KiB\)/);
  const binary = await push("projects/site/key.bin", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(key)]));
  assert.match(await binary.text(), /Not scanned for secrets: projects\/site\/key.bin \(binary\)/);
  const accepted = await push("projects/site/AGENTS.md");
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.match(await accepted.text(), /ok refs\/heads\/main/);
  assert.deepEqual(published, ["site"]);
});

test("disabled installation refuses discovery, fetch, push, metadata and land", async () => {
  process.env.FOLDRUN_GIT_ENABLED = "false";
  const root = "https://example.test/v1/";
  for (const tail of ["info/refs", "git-upload-pack", "git-receive-pack"]) {
    const req = new NextRequest(root + "git/acme.git/" + tail, { headers: { "user-agent": "git/2" }, method: tail === "info/refs" ? "GET" : "POST" });
    const res = await gitHttp(req, "acme.git", tail);
    assert.equal(res.status, 404);
    assert.equal(await res.text(), "Built-in git is not enabled here");
  }
  const { GET } = await import("../app/v1/organization/repo/route.ts");
  const { POST } = await import("../app/v1/organization/repo/land/route.ts");
  const { withErrorShape } = await import("../server/error-shape.ts");
  for (const handler of [GET, POST]) {
    const res = await withErrorShape("anthropic", () => handler(new NextRequest(root + "organization/repo")));
    assert.equal(res.status, 404);
    assert.deepEqual((await res.json()).error, { type: "not_found_error", message: "Built-in git is not enabled here" });
  }
});
