import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "repo-push-"));
delete process.env.FOLDRUN_DATABASE_URL;
const { archiveFiles } = await import("../server/repo-push-worker.ts");
const { packSnapshot } = await import("@/lib/snapshot-archive");
const { workspaceDir } = await import("@/lib/store");
const { applyProjectDeploy } = await import("../server/project-deploy.ts");

test("the selected repository folder supplies source and cannot supply running project data", () => {
  const paths = ["repo/desk/AGENTS.md","repo/desk/agents/a/agent.md","repo/desk/agents/a/memory/note.md","repo/desk/storage/blob","repo/desk/state/x",
    "repo/desk/secrets.json","repo/desk/.repo.json","repo/desk/library/skills/a.md","repo/side/flows/outside.md","repo/another/flows/f.md","repo/desk-old/flows/f.md"];
  const { archive } = packSnapshot(paths.map(path => ({ path, mode: 0o644, content: Buffer.from(path) })));
  assert.deepEqual(archiveFiles(archive, "a".repeat(40), "desk").map(f => f.path).sort(), ["AGENTS.md","agents/a/agent.md"]);
});

test("deleting all definitions or a majority requires confirmation of each removed file", async () => {
  const tenant = "push-safety";
  const workspace = "desk";
  const root = workspaceDir(tenant, workspace);
  fs.mkdirSync(path.join(root, "agents", "a"), { recursive: true });
  fs.mkdirSync(path.join(root, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(root, "agents/a/agent.md"), "# A");
  const paths = ["AGENTS.md","knowledge/one.md","knowledge/two.md","agents/a/agent.md"];
  for (const p of paths.slice(0,3)) fs.writeFileSync(path.join(root,p), "text");
  const run = (keep: string[], confirmedRemoved: string[] | null) => applyProjectDeploy({ tenant, workspace, actor: { kind: "key", role: "editor", name: "key:git" },
    files: keep.map(path => ({ path, content: "text" })), commit: "abc", git: { source: {}, confirmedRemoved, applyCurrent: async write => write() } });
  let result = await run(paths.slice(0,3), null);
  assert.equal(result.status, 409);
  assert.deepEqual((await result.json()).removed, ["agents/a/agent.md"]);
  result = await run(paths.slice(-1), null);
  assert.equal(result.status, 409);
  assert.deepEqual((await result.json()).removed, paths.slice(0,3));
  result = await run(paths.slice(-1), ["knowledge/one.md"]);
  assert.equal(result.status, 409);
  assert.ok(paths.every(p => fs.existsSync(path.join(root,p))));
});

test("the entry limit explains that files outside the linked folder count", () => {
  const entries = Array.from({ length: 10001 }, (_, i) => ({
    path: `repo/other/${i}.txt`, mode: 0o644, content: Buffer.alloc(0),
  }));
  const { archive } = packSnapshot(entries);
  assert.throws(() => archiveFiles(archive, "a".repeat(40), "desk"), /whole repository.*10000 entries.*smaller repository/i);
});
