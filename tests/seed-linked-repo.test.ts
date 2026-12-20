// Linking a GitHub/GitLab Project to an empty branch while built-in Git is off
// (git.enabled) seeds the branch from the Project's files as they are now. It
// never reads or creates the Organization repository: with nothing committed
// back while off, that repository holds an old snapshot.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { NextRequest } from "next/server";
import { withGit } from "@/platform/git-rpc";

const source = await import("@/platform/organization-repo-source");
mock.module("@/platform/organization-repo-source", { namedExports: {
  ...source,
  pendingSource: async () => false,
  loadOrganizationMain: async () => { throw new Error("the Organization repository was read while built-in Git is off"); },
} });
const db = await import("@/platform/db");
mock.module("@/platform/db", { namedExports: { ...db, databaseEnabled: () => true } });
const connect = await import("../server/repo-connect.ts");
mock.module("../server/repo-connect.ts", { namedExports: { ...connect, githubApp: () => ({}), installationToken: async () => "fixture" } });
const { seedLinkedRepo } = await import("../server/seed-linked-repo.ts");

test("with built-in Git off, a new linked branch holds the Project's current files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "foldrun-seed-"));
  const before = { data: process.env.FOLDRUN_DATA, git: process.env.FOLDRUN_GIT_ENABLED };
  process.env.FOLDRUN_DATA = root;
  process.env.FOLDRUN_GIT_ENABLED = "false";
  t.after(() => {
    for (const [key, value] of [["FOLDRUN_DATA", before.data], ["FOLDRUN_GIT_ENABLED", before.git]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, "acme/workspaces/site"), { recursive: true });
  fs.writeFileSync(path.join(root, "acme/workspaces/site/AGENTS.md"), "Edited today\n");

  let sent: Buffer | null = null;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent = Buffer.from(init.body as Uint8Array);
    const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line;
    return new Response(pkt("unpack ok\n") + pkt("ok refs/heads/main\n") + "0000");
  });
  const conn = { tenant: "acme", provider: "github", brand: "foldrun", externalId: "1" } as Parameters<typeof seedLinkedRepo>[0];
  await seedLinkedRepo(conn, "site", "acme/site", "main", "", new NextRequest("https://example.test/v1/projects/site/repo"));

  assert.ok(sent, "the branch was pushed");
  const body: Buffer = sent;
  const length = parseInt(body.subarray(0, 4).toString(), 16);
  const sha = body.subarray(4, length).toString().split(" ")[1];
  const pack = body.subarray(length + 4);
  const file = await withGit(null, new AbortController().signal, async git => {
    await git.command(["index-pack", "--stdin", "--fix-thin"], pack);
    return (await git.command(["show", sha + ":AGENTS.md"])).toString();
  });
  assert.equal(file, "Edited today\n");
});
