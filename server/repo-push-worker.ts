import { repoDeployOutcome } from "./repo-deploy-outcome";
import { gitEnabled } from "@/platform/git-rpc";
import { RUN_WAIT_EXPIRED } from "../shared/repo-push-reasons";
import { interruptedPushResult, pushOperationId } from "./repo-push-receipt";
import { builtinDeploy } from "./builtin-deploy";
import { NextRequest } from "next/server";
import { fetchPublic } from "@/platform/ssrf";
import { admitted } from "@/platform/admission";
import { BRAND_NAMES } from "@/platform/team-brand";
import { getRepoConnection, type RepoConnection } from "@/platform/repo-connections";
import { readRepoLink } from "@/platform/repo-links";
import { applyCurrentPush, newerPush, samePushLink, saveProviderCheck, RUN_WAIT_MS, workPush, retryPushReports, type PushJob } from "@/platform/repo-push";
import { SnapshotLimitRefused, SnapshotRefused, unpackSnapshot } from "@/lib/snapshot-archive";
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

function repositorySizeError(detail: string) {
  return new ApiError(`The whole repository exceeds the archive limit (${detail}). Move the project folder to a smaller repository.`, 422);
}

export function archiveFiles(bytes: Buffer, sha: string, folder: string) {
  let entries;
  try {
    ({ entries } = unpackSnapshot(bytes, limits, sha));
  } catch (err) {
    if (err instanceof SnapshotLimitRefused) throw repositorySizeError(err.message);
    throw err;
  }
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
    if (size > 10 << 20) throw new ApiError("Project source exceeds 10 MiB. Select a smaller project folder.", 422);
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
  let response = await fetchPublic(url, { headers: { authorization: "Bearer " + token }, redirect: "manual", signal }, { bound: true, maxBytes: Infinity }); // The streaming reader below enforces the archive limit.
  if (conn.provider === "github" && response.status === 302) {
    const location = new URL(response.headers.get("location") ?? "", url);
    await response.body?.cancel();
    if (location.origin !== "https://codeload.github.com" || location.username || location.password) throw new Error("Unexpected archive location");
    response = await fetchPublic(location.href, { redirect: "error", signal }, { maxBytes: Infinity });
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Archive unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limits.maxCompressedBytes) {
      await reader.cancel();
      throw repositorySizeError("16 MiB compressed");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function providerReporter(job: PushJob, conn: RepoConnection, req: NextRequest) {
  const dashboard = conn.brand === "cloudagent" ? cloudagentOrigin() : installOrigin();
  const details = dashboard ? `${dashboard}/dashboard/${encodeURIComponent(job.project)}/history` : undefined;
  let check = job.providerCheckId;
  return async (state: "queued" | "in_progress" | "success" | "failure", reason = "") => {
    const name = BRAND_NAMES[conn.brand] + " deploy";
    if (conn.provider === "gitlab") {
      const { app, token } = await gitlabTokenFor(conn, req);
      const response = await fetchPublic(`${app.base}/api/v4/projects/${job.repoId}/statuses/${job.sha}`, {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ state: ({ queued: "pending", in_progress: "running", success: "success", failure: "failed" })[state],
          name: name + " (" + job.project + ")", description: reason.slice(0,255), ...(details && { target_url: details }) }).toString(),
        redirect: "error", signal: AbortSignal.timeout(10000),
      }, { bound: true });
      await response.body?.cancel();
      if (!response.ok) throw new Error("GitLab status update failed");
    } else {
      const token = await githubToken(conn, job.repo, "checks");
      if (!check) {
        // The previous POST may have succeeded even if its response was lost.
        for (let page = 1; ; page++) {
          const list = await call(`${GITHUB_API}/repos/${job.repo}/commits/${job.sha}/check-runs?filter=all&per_page=100&page=${page}`, {
            method: "GET", headers: { authorization: "Bearer " + token },
          });
          const runs = list.body.check_runs;
          if (list.status !== 200 || !Array.isArray(runs)) throw new Error("Could not reconcile GitHub checks");
          const prior = runs.find(r => r.external_id === String(job.id) && r.name === name && String(r.app?.id) === String(githubApp(conn.brand)?.appId));
          if (prior && typeof prior.id === "number") {
            check = String(prior.id);
            await saveProviderCheck(job, prior.id);
            break;
          }
          if (runs.length < 100) break;
        }
      }
      const finished = state === "success" || state === "failure";
      const result = await call(`${GITHUB_API}/repos/${job.repo}/check-runs${check ? "/" + check : ""}`, { method: check ? "PATCH" : "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ name, ...(!check && { head_sha: job.sha }), details_url: details, external_id: String(job.id), status: finished ? "completed" : state,
          ...(finished && { conclusion: state, output: { title: job.project, summary: reason.slice(0,60000) || "Deployed" } }) }) });
      if (result.status < 200 || result.status >= 300) throw new Error("GitHub check update failed");
      if (typeof result.body.id === "number" && !check) {
        check = String(result.body.id);
        await saveProviderCheck(job, result.body.id);
      }
    }
  };
}

async function redeliverReport(job: PushJob) {
  const conn = await getRepoConnection(job.tenant, job.connectionId);
  if (!conn || conn.suspendedAt) throw new Error("Repository connection unavailable");
  const req = new NextRequest((conn.brand === "cloudagent" ? cloudagentOrigin() : installOrigin()) ?? "http://localhost");
  await providerReporter(job, conn, req)(job.status === "success" ? "success" : "failure", job.reason ?? "");
}

async function run(job: PushJob) {
  if (job.provider === "foldrun") return gitEnabled() ? builtinDeploy(job) : { status: "failed", reason: "Organization Git is turned off on this install" };
  const conn = await getRepoConnection(job.tenant, job.connectionId);
  if ((!conn || conn.suspendedAt) && job.status === "in_progress") return { ...await interruptedPushResult(job), reportPending: true };
  if (!conn || conn.suspendedAt) return { status: "failed", reason: "Repository connection unavailable", reportPending: true };
  const req = new NextRequest((conn.brand === "cloudagent" ? cloudagentOrigin() : installOrigin()) ?? "http://localhost");
  const report = providerReporter(job, conn, req);
  if (job.status === "in_progress") {
    const result = await interruptedPushResult(job);
    try { await report(result.status === "success" ? "success" : "failure", result.reason); }
    catch { return { ...result, reportPending: true }; }
    return result;
  }
  if (!job.waitingSince) await report("queued").catch(() => {});
  let outcome: { status: string; reason?: string };
  const stale = new Error("A newer push or repository link replaced this job");
  try {
    if (!samePushLink(job, readRepoLink(job.tenant, job.project)) || await newerPush(job)) throw stale;
    if (job.waitingSince && Date.now() - job.waitingSince.getTime() >= RUN_WAIT_MS) {
      throw new ApiError(RUN_WAIT_EXPIRED, 422);
    }
    if (!job.waitingSince) await report("in_progress").catch(() => {});
    outcome = await admitted("deploy", job.tenant, async () => {
      await freshenProject(job.tenant, job.project, true);
      const bytes = await download(job, conn, req).catch(err => {
        if (err instanceof ApiError) throw err;
        throw new ApiError("Could not download the commit archive within the repository limits. Check repository access and size.", 422);
      });
      if (!samePushLink(job, readRepoLink(job.tenant, job.project)) || await newerPush(job)) throw stale;
      const response = await applyProjectDeploy({ tenant: job.tenant, workspace: job.project, files: archiveFiles(bytes, job.sha, job.folder), commit: job.sha,
        actor: { kind: "key", name: "key:git:" + job.provider + ":" + job.pusher, role: "editor" }, git: { operationId: pushOperationId(job), applyCurrent: write => applyCurrentPush(job, stale, write), confirmedRemoved: job.confirmedRemoved,
          source: { source: "git", provider: job.provider, repo: job.repo, branch: job.branch, sha: job.sha, pusher: job.pusher, delivery: job.delivery } } });
      return repoDeployOutcome(response);
    });
  } catch (err) {
    const receipt = await interruptedPushResult(job);
    outcome = receipt.status === "success" ? receipt : err === stale ? { status: "superseded", reason: stale.message } : { status: "failed", reason: err instanceof ApiError || err instanceof SnapshotRefused ? err.message : "Could not validate or deploy the repository commit" };
  }
  if (outcome.status !== "queued") {
    try { await report(outcome.status === "success" ? "success" : "failure", outcome.reason); }
    catch { return { ...outcome, reportPending: true }; }
  }
  return outcome;
}

let activeWorkers = 0;
export async function runRepoPushJobs() {
  if (activeWorkers >= 2) return;
  activeWorkers++;
  try { await workPush(run); await retryPushReports(redeliverReport); } finally { activeWorkers--; }
}
