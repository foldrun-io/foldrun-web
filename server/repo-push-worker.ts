import { NextRequest } from "next/server";
import { admitted } from "@/platform/admission";
import { BRAND_NAMES } from "@/platform/team-brand";
import { getRepoConnection, type RepoConnection } from "@/platform/repo-connections";
import { readRepoLink } from "@/platform/repo-links";
import { applyCurrentPush, newerPush, samePushLink, saveProviderCheck, workPush, type PushJob } from "@/platform/repo-push";
import { SnapshotRefused, unpackSnapshot } from "@/lib/snapshot-archive";
import { deployFile } from "@/lib/deploy-file";
import { isSourcePath } from "@/lib/deploy";
import { keptOnDeploy } from "@/lib/store";
import { installOrigin, cloudagentOrigin } from "./auth-flows";
import { GITHUB_API, githubApp, installationToken, gitlabTokenFor } from "./repo-connect";
import { applyProjectDeploy } from "./project-deploy";
import { freshenProject } from "./fresh";
import { ApiError } from "./api";
import { call } from "./sign-in-providers";

const limits = { maxFiles: 10000, maxFileBytes: 10 << 20, maxTotalBytes: 32 << 20, maxCompressedBytes: 16 << 20 };

export function archiveFiles(bytes: Buffer, sha: string, folder: string) {
  const { entries } = unpackSnapshot(bytes, limits, sha);
  const wrapper = entries[0]?.path.split("/")[0];
  const prefix = folder ? `${wrapper}/${folder}/` : `${wrapper}/`;
  const empty = new Set<string>();
  let size = 0;
  return entries.flatMap(entry => {
    if (!entry.path.startsWith(wrapper + "/")) throw new Error("Unexpected archive root");
    if (!entry.path.startsWith(prefix)) return [];
    const path = entry.path.slice(prefix.length);
    if (!isSourcePath(path) || keptOnDeploy(path.toLowerCase(), empty, false, true)) return [];
    size += entry.content.length;
    if (size > 10 << 20) throw new Error("Project source exceeds 10 MiB");
    return [deployFile(path, entry.content)];
  });
}

async function githubToken(conn: RepoConnection, repo: string, permission: "contents" | "checks") {
  const app = githubApp(conn.brand);
  if (!app || conn.suspendedAt) throw new Error("GitHub installation unavailable");
  return installationToken(app, conn.externalId, { repositories: [repo.split("/").at(-1)!], permissions: { [permission]: permission === "contents" ? "read" : "write" } });
}

async function download(job: PushJob, conn: RepoConnection, req: NextRequest) {
  let url: string;
  let token: string;
  if (conn.provider === "github") {
    token = await githubToken(conn, job.repo, "contents");
    url = `${GITHUB_API}/repos/${job.repo}/tarball/${job.sha}`;
  } else {
    const auth = await gitlabTokenFor(conn, req);
    token = auth.token;
    url = `${auth.app.base}/api/v4/projects/${encodeURIComponent(job.repoId)}/repository/archive.tar.gz?sha=${job.sha}`;
  }
  const signal = AbortSignal.timeout(30000);
  let response = await fetch(url, { headers: { authorization: "Bearer " + token }, redirect: "manual", signal });
  if (conn.provider === "github" && response.status === 302) {
    const location = new URL(response.headers.get("location") ?? "", url);
    if (location.origin !== "https://codeload.github.com" || location.username || location.password) throw new Error("Unexpected archive location");
    response = await fetch(location, { redirect: "error", signal });
  }
  if (!response.ok || !response.body) throw new Error("Archive unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limits.maxCompressedBytes) {
      await reader.cancel();
      throw new Error("Repository archive exceeds 16 MiB");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function run(job: PushJob) {
  const conn = await getRepoConnection(job.tenant, job.connectionId);
  if (!conn || conn.suspendedAt) return { status: "failed", reason: "Repository connection unavailable" };
  const dashboard = conn.brand === "cloudagent" ? cloudagentOrigin() : installOrigin();
  const req = new NextRequest(dashboard ?? "http://localhost");
  const details = dashboard ? `${dashboard}/dashboard/${encodeURIComponent(job.project)}/history` : undefined;
  let check = job.providerCheckId;
  const report = async (state: "queued" | "in_progress" | "success" | "failure", reason = "") => {
    const name = BRAND_NAMES[conn.brand] + " deploy";
    if (conn.provider === "gitlab") {
      const { app, token } = await gitlabTokenFor(conn, req);
      await call(`${app.base}/api/v4/projects/${job.repoId}/statuses/${job.sha}`, { method: "POST", headers: { authorization: "Bearer " + token },
        form: { state: ({ queued: "pending", in_progress: "running", success: "success", failure: "failed" })[state], name: name + " (" + job.project + ")", description: reason.slice(0,255), ...(details && { target_url: details }) } });
    } else {
      const token = await githubToken(conn, job.repo, "checks");
      const finished = state === "success" || state === "failure";
      const result = await call(`${GITHUB_API}/repos/${job.repo}/check-runs${check ? "/" + check : ""}`, { method: check ? "PATCH" : "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ name, ...(!check && { head_sha: job.sha }), details_url: details, external_id: String(job.id), status: finished ? "completed" : state,
          ...(finished && { conclusion: state, output: { title: job.project, summary: reason.slice(0,60000) || "Deployed" } }) }) });
      if (typeof result.body.id === "number" && !check) {
        check = String(result.body.id);
        await saveProviderCheck(job, result.body.id);
      }
    }
  };
  if (job.status === "in_progress") {
    const reason = "Worker interrupted. Check Versions before retrying.";
    await report("failure", reason).catch(() => {});
    return { status: "failed", reason };
  }
  await report("queued").catch(() => {});
  let outcome: { status: string; reason?: string };
  const stale = new Error("A newer push or repository link replaced this job");
  try {
    if (!samePushLink(job, readRepoLink(job.tenant, job.project)) || await newerPush(job)) throw stale;
    await report("in_progress").catch(() => {});
    outcome = await admitted("deploy", job.tenant, async () => {
      await freshenProject(job.tenant, job.project, true);
      const bytes = await download(job, conn, req).catch(() => {
        throw new ApiError("Could not download the commit archive within the repository limits. Check repository access and size.", 422);
      });
      if (!samePushLink(job, readRepoLink(job.tenant, job.project)) || await newerPush(job)) throw stale;
      const response = await applyProjectDeploy({ tenant: job.tenant, workspace: job.project, files: archiveFiles(bytes, job.sha, job.folder), commit: job.sha,
        actor: { kind: "key", name: "key:git:" + job.provider + ":" + job.pusher, role: "editor" }, git: { applyCurrent: write => applyCurrentPush(job, stale, write), confirmedRemoved: job.confirmedRemoved,
          source: { source: "git", provider: job.provider, repo: job.repo, branch: job.branch, sha: job.sha, pusher: job.pusher, delivery: job.delivery } } });
      const result = await response.json();
      return response.ok ? { status: "success", reason: result.warnings?.length ? JSON.stringify(result.warnings) : undefined }
        : { status: "failed", reason: JSON.stringify(result) };
    });
  } catch (err) {
    outcome = err === stale ? { status: "superseded", reason: stale.message } : { status: "failed", reason: err instanceof ApiError || err instanceof SnapshotRefused ? err.message : "Could not validate or deploy the repository commit" };
  }
  await report(outcome.status === "success" ? "success" : "failure", outcome.reason).catch(() => {});
  return outcome;
}

let busy = false;
export async function runRepoPushJobs() {
  if (busy) return;
  busy = true;
  try { await workPush(run); } finally { busy = false; }
}
