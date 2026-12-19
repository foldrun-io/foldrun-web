import { isUtf8 } from "node:buffer";
import { NextRequest } from "next/server";
import { assertSafeName, listWorkspaceNames } from "@/lib/store";
import { can } from "@/platform/permissions";
import { gitLimit, GitRefusal, withGit } from "@/platform/git-rpc";
import { publishBundle, RepoRace } from "@/platform/organization-repo";
import { loadOrganizationMain, pendingSource } from "@/platform/organization-repo-source";
import { assertProjectMoveAccess } from "@/platform/project-move-fence";
import { readRepoLink } from "@/platform/repo-links";
import { ApiError, carriesAppToken, cliLoginPerson, requirePermission } from "./api";
import { apiGate } from "./api-limits";
import { withRepoChanges } from "./gitlab-repo-hooks";

const packet = (s: string) => Buffer.from((Buffer.byteLength(s) + 4).toString(16).padStart(4, "0") + s);
async function bodyBytes(req: NextRequest, signal: AbortSignal) {
  const encoding = req.headers.get("content-encoding")?.toLowerCase() ?? "identity";
  if (!req.body || !["gzip", "identity"].includes(encoding)) throw new GitRefusal("Expected a Git request body", 415);
  const stream = encoding === "gzip" ? req.body.pipeThrough(new DecompressionStream("gzip")) : req.body;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      readSignal.throwIfAborted();
      const cancel = () => { void reader.cancel().catch(() => {}); };
      readSignal.addEventListener("abort", cancel, { once: true });
      try {
        const part = await reader.read();
        readSignal.throwIfAborted();
        if (part.done) break;
        size += part.value.length;
        if (size > gitLimit("push_bytes")) throw new GitRefusal("Decoded Git request exceeds size limit", 413);
        chunks.push(part.value);
      } finally { readSignal.removeEventListener("abort", cancel); }
    }
    return Buffer.concat(chunks);
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

async function caller(req: NextRequest, write: boolean, gateRequest = false) {
  const b64 = /^Basic ([a-z0-9+/]+=*)$/i.exec(req.headers.get("authorization") ?? "");
  const pair = b64 && Buffer.from(b64[1], "base64").toString("utf8");
  const colon = pair?.indexOf(":") ?? -1;
  if (!pair || colon < 0 || !pair.slice(colon + 1) || /[\s\x00-\x1f]/.test(pair.slice(colon + 1))) throw new GitRefusal("Supply an API key as the Git password", 401);
  const headers = new Headers(req.headers);
  headers.delete("cookie");
  headers.delete("x-api-key");
  headers.set("authorization", "Bearer " + pair.slice(colon + 1));
  const keyed = new NextRequest(req.url, { method: req.method, headers });
  if (carriesAppToken(keyed)) throw new GitRefusal("An Organization API key is required", 401);
  if (gateRequest) {
    const gate = await apiGate(keyed);
    if (gate.refuse) throw gate.refuse;
  }
  const { actor: key, tenant } = await requirePermission(keyed, write ? "project:write" : "project:read");
  const actor = key.origin === "cli-login" ? await cliLoginPerson(tenant, key) : key;
  if (!actor || key.kind !== "key" || !key.credential || !("key" in key.credential)) throw new GitRefusal("Sign in again", 401);
  if (!can(actor.role, write ? "project:write" : "project:read")) throw new GitRefusal("Your current role does not permit this Git operation", 403);
  if (!write && actor.workspaces !== null) throw new GitRefusal("Clone needs access to every Project. Use foldrun deploy for your Project.", 403);
  return { tenant, actor };
}

export async function gitHttp(req: NextRequest, repo: string, tail: string) {
  const headers = new Headers({ "cache-control": "no-store" });
  try {
    const discover = req.method === "GET" && tail === "info/refs";
    const service = discover ? req.nextUrl.searchParams.get("service") : tail;
    if ((!discover && req.method !== "POST") || (service !== "git-receive-pack" && service !== "git-upload-pack")) throw new GitRefusal("Unknown Git operation", 404);
    const write = service === "git-receive-pack";
    const { tenant } = await caller(req, write, true);
    if (!discover && req.headers.get("content-type") !== "application/x-" + service + "-request") throw new GitRefusal("Expected a Git RPC", 415);
    if (repo !== tenant + ".git") throw new GitRefusal("Unknown Organization repository", 404);
    const bytes = await withGit(req.headers.get("git-protocol"), req.signal, async git => {
      if (!write && await pendingSource(tenant)) throw new GitRefusal("Organization source is being committed. Retry shortly.", 503);
      const base = await loadOrganizationMain(git, tenant);
      const command = write ? "receive-pack" : "upload-pack";
      if (discover) {
        const adv = await git.command([command, "--stateless-rpc", "--advertise-refs", "."]);
        return !write && git.v2 ? adv : Buffer.concat([packet("# service=" + service + "\n"), Buffer.from("0000"), adv]);
      }
      const body = await bodyBytes(req, git.signal);
      if (!write) return git.command([command, "--stateless-rpc", "."], body);
      const { sha, report } = await git.receive(body, base.mainSha!);
      return withRepoChanges(tenant, async () => {
        const current = await caller(req, true);
        if (current.tenant !== tenant) throw new GitRefusal("Organization changed", 403);
        const { actor } = current;
        if (await pendingSource(tenant)) throw new GitRefusal("Platform source is being committed. Pull first, then retry.", 409);
        const names = await git.command(["log", "-m", "--root", "--format=", "--no-renames", "--name-only", "-z", base.mainSha + ".." + sha]);
        const diff = await git.command(["diff", "--no-renames", "--name-only", "-z", base.mainSha!, sha]);
        const paths = diff.toString().split("\0").filter(Boolean);
        if (!isUtf8(diff) || !isUtf8(names)) throw new GitRefusal("Repository paths must be UTF-8");
        const known = new Set(listWorkspaceNames(tenant));
        for (const p of new Set([...paths, ...names.toString().split("\0").filter(Boolean)])) {
          const match = /^projects\/([^/]+)\//.exec(p);
          if (!match) {
            if (actor.workspaces !== null || !can(actor.role, "project:manage")) throw new GitRefusal("Organization files need an owner or admin", 403);
            continue;
          }
          const project = match[1];
          assertSafeName(project, "Project");
          if (actor.workspaces && !actor.workspaces.includes(project)) throw new GitRefusal("Project outside key scope", 403);
          if (!known.has(project) && (actor.workspaces || !can(actor.role, "project:manage"))) throw new GitRefusal("Creating a Project needs an Organization admin", 403);
          await assertProjectMoveAccess(tenant, project, true, !known.has(project));
          const link = readRepoLink(tenant, project, true);
          if (link) throw new GitRefusal("projects/" + project + " now follows " + link.provider + "/" + link.repo, 403);
        }
        const projects = new Set<string>();
        const removed: string[] = [];
        for (const p of paths) {
          const project = /^projects\/([^/]+)\//.exec(p)?.[1];
          if (project) projects.add(project);
          else if (p === "AGENTS.md" || p.startsWith("library/")) projects.add("@library");
        }
        for (const project of projects) {
          if (project !== "@library" && !(await git.command(["ls-tree", "-d", sha, "--", "projects/" + project])).length) {
            removed.push(project); projects.delete(project);
          }
        }
        await publishBundle(base, sha, await git.bundle(), { actor: actor.name, push: true, projects: [...projects] }, git.signal);
        if (removed.length && body.subarray(0, body.indexOf(10)).includes("side-band-64k") && report.subarray(-4).toString() === "0000") {
          return Buffer.concat([report.subarray(0, -4), packet("\x02Removed folders. Projects kept: " + removed.join(", ") + "\n"), Buffer.from("0000")]);
        }
        return report;
      });
    });
    headers.set("content-type", "application/x-" + service + (discover ? "-advertisement" : "-result"));
    return new Response(new Uint8Array(bytes), { headers });
  } catch (error) {
    if (error instanceof Response) return error;
    const status = error instanceof GitRefusal || error instanceof ApiError ? error.status : error instanceof RepoRace ? 409 : 503;
    if (status === 401) headers.set("www-authenticate", 'Basic realm="Organization Git"');
    if (status === 503) headers.set("retry-after", "5");
    return new Response(status === 503 ? "Git temporarily unavailable. Retry shortly." : (error as Error).message, { status, headers });
  }
}
