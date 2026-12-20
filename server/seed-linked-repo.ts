// Send only commits whose trees contain this Project's files. A zero old
// object id asks the provider to create the branch and cannot replace it.
import type { NextRequest } from "next/server";
import { withGit } from "@/platform/git-rpc";
import { currentProjectCommit, loadOrganizationMain, pendingSource } from "@/platform/organization-repo-source";
import { setting } from "@/platform/settings";
import { type RepoConnection } from "@/platform/repo-connections";
import { databaseEnabled } from "@/platform/db";
import { ApiError } from "./api";
import { githubApp, gitlabTokenFor, installationToken } from "./repo-connect";

export async function seedLinkedRepo(conn: RepoConnection, project: string, name: string, branch: string, folder: string, req: NextRequest) {
  if (!databaseEnabled()) throw new ApiError("Seeding a new branch requires Organization Git history in Postgres", 409);
  if (await pendingSource(conn.tenant)) throw new ApiError("Project source is being committed. Retry the link shortly.", 409);
  await withGit(null, req.signal, async git => {
    // Built-in Git off: its history is not kept up to date, so the branch
    // starts from the Project's files as they are now, and none is created.
    const main = setting("git.enabled") ? (await loadOrganizationMain(git, conn.tenant)).mainSha! : await currentProjectCommit(git, conn.tenant, project);
    const commits = (await git.command(["rev-list", "--first-parent", "--reverse", main, "--", "projects/" + project])).toString().trim().split("\n").filter(Boolean);
    let parent: string | null = null;
    let previous = "";
    for (const commit of commits) {
      const entry = (await git.command(["ls-tree", commit, "--", "projects/" + project])).toString();
      const hit = /^040000 tree ([a-f0-9]{40})\t/.exec(entry);
      let tree = hit?.[1] ?? (await git.command(["mktree"], Buffer.alloc(0))).toString().trim();
      if (tree === previous) continue;
      previous = tree;
      for (const segment of folder.split("/").filter(Boolean).reverse()) {
        tree = (await git.command(["mktree", "-z"], Buffer.from("040000 tree " + tree + "\t" + segment + "\0"))).toString().trim();
      }
      const name = (await git.command(["show", "-s", "--format=%an", commit])).toString().trim();
      const email = (await git.command(["show", "-s", "--format=%ae", commit])).toString().trim();
      parent = (await git.command(["-c", "user.name=" + name, "-c", "user.email=" + email, "commit-tree", tree,
        ...(parent ? ["-p", parent] : []), "-m", "Update Project " + project])).toString().trim();
    }
    if (!parent) throw new ApiError("Project source has no commits yet", 409);
    const pack = await git.command(["pack-objects", "--stdout", "--revs"], Buffer.from(parent + "\n"));
    let token: string;
    let origin: string;
    let login: string;
    if (conn.provider === "github") {
      const app = githubApp(conn.brand);
      if (!app || conn.suspendedAt) throw new ApiError("GitHub connection unavailable", 409);
      token = await installationToken(app, conn.externalId, { repositories: [name.split("/")[1]], permissions: { contents: "write" } });
      origin = "https://github.com";
      login = "x-access-token";
    } else {
      const auth = await gitlabTokenFor(conn, req);
      token = auth.token; origin = auth.app.base; login = "oauth2";
    }
    const ref = "refs/heads/" + branch;
    const command = "0".repeat(40) + " " + parent + " " + ref + "\0report-status\n";
    const data = Buffer.concat([Buffer.from((Buffer.byteLength(command) + 4).toString(16).padStart(4, "0") + command + "0000"), pack]);
    const repo = origin + "/" + name.split("/").map(encodeURIComponent).join("/") + ".git";
    const headers = { authorization: "Basic " + Buffer.from(login + ":" + token).toString("base64"), "content-type": "application/x-git-receive-pack-request" };
    const result = await fetch(repo + "/git-receive-pack", { method: "POST", headers, body: new Uint8Array(data), redirect: "error", signal: git.signal });
    if (!result.ok) throw new ApiError("The provider refused branch creation. Check repository write access.", 409);
    const reader = result.body?.getReader();
    if (!reader) throw new ApiError("Missing Git receive report", 502);
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 65536) { await reader.cancel(); throw new ApiError("Oversize Git receive report", 502); }
      parts.push(part.value);
    }
    const pkt = (line: string) => (Buffer.byteLength(line) + 4).toString(16).padStart(4, "0") + line;
    if (Buffer.concat(parts).toString() !== pkt("unpack ok\n") + pkt("ok " + ref + "\n") + "0000") throw new ApiError("The provider did not confirm creating the empty branch. Check the branch, then retry.", 409);
  });
}
