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
process.env.FOLDRUN_GIT_ENABLED = "1";

test("Smart HTTP advertises v2, accepts a gzip stream, and queues only an authorized Project", async t => {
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
  const push = async (file: string) => withGit(null, signal, async git => {
    await git.restore(bundle, main);
    await git.command(["read-tree", main]);
    const blob = (await git.command(["hash-object", "-w", "--stdin"], Buffer.from("Instructions\n"))).toString().trim();
    await git.command(["update-index", "--add", "--cacheinfo", "100644", blob, file]);
    const tree = (await git.command(["write-tree"])).toString().trim();
    const sha = (await git.command(["commit-tree", tree, "-p", main, "-m", "Edit"])).toString().trim();
    const pack = await git.command(["pack-objects", "--stdout", "--revs"], Buffer.from(sha + "\n^" + main + "\n"));
    const command = main + " " + sha + " refs/heads/main\0report-status\n";
    const bytes = gzipSync(Buffer.concat([Buffer.from((4 + command.length).toString(16).padStart(4, "0") + command + "0000"), pack]));
    const body = new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(0, 8)); controller.enqueue(bytes.subarray(8)); controller.close(); } });
    return gitHttp(new NextRequest(url + "git-receive-pack", { method: "POST", duplex: "half", body, headers: {
      authorization, "content-encoding": "gzip", "content-type": "application/x-git-receive-pack-request",
    } }), "acme.git", "git-receive-pack");
  });
  const original = main;
  assert.equal((await push("AGENTS.md")).status, 403);
  assert.equal(main, original);
  const accepted = await push("projects/site/AGENTS.md");
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.match(await accepted.text(), /ok refs\/heads\/main/);
  assert.deepEqual(published, ["site"]);
});

test("with git.enabled off every Smart HTTP door answers 404 and nothing is published", async () => {
  delete process.env.FOLDRUN_GIT_ENABLED;
  try {
    const url = "https://example.test/v1/git/acme.git/";
    const authorization = "Basic " + Buffer.from("any:fixture-token").toString("base64");
    const before = main;
    published = [];
    for (const service of ["git-upload-pack", "git-receive-pack"]) {
      const refs = await gitHttp(new NextRequest(url + "info/refs?service=" + service, { headers: { authorization } }), "acme.git", "info/refs");
      assert.equal(refs.status, 404);
      assert.match(await refs.text(), /turned off/);
      const rpc = await gitHttp(new NextRequest(url + service, { method: "POST", body: "0000", headers: {
        authorization, "content-type": "application/x-" + service + "-request",
      } }), "acme.git", service);
      assert.equal(rpc.status, 404);
    }
    assert.equal(main, before);
    assert.deepEqual(published, []);
  } finally {
    process.env.FOLDRUN_GIT_ENABLED = "1";
  }
});
