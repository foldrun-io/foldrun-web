import { isUtf8 } from "node:buffer";
import { MAX_EDITABLE_FILE } from "@/lib/paths";
import { redactText, scanFiles, SCAN_RULES } from "@/lib/scan";
import { disabledGitResponse } from "@/server/organization-git-setting";
import { checkChange, land, saveProposal } from "./organization-land";
import { NextRequest } from "next/server";
import { can } from "@/platform/permissions";
import { gitLimit, GitRefusal, type PrivateGit, withGit } from "@/platform/git-rpc";
import { publishBundle, RepoRace } from "@/platform/organization-repo";
import { loadOrganizationMain, pendingSource } from "@/platform/organization-repo-source";
import { ApiError, carriesAppToken, cliLoginPerson, requirePermission } from "./api";
import { apiGate } from "./api-limits";
import { withRepoChanges } from "./gitlab-repo-hooks";

const packet = (s: string | Buffer) => Buffer.concat([
  Buffer.from((Buffer.byteLength(s) + 4).toString(16).padStart(4, "0")), Buffer.from(s),
]);

// A Git packet has a four-digit length, even when the JSON conflict list
// spans many packets. The REST endpoint always carries the complete list.
function refusalReport(ref: string, answer: string, sideband: boolean) {
  const data = Buffer.from(answer);
  const reason = data.length < 60000 ? answer : "Merge conflicts. Read the full result with project repo --land " + ref;
  const status = Buffer.concat([packet("unpack ok\n"), packet("ng " + ref + " " + reason + "\n"), Buffer.from("0000")]);
  if (!sideband) return status;
  const packets: Buffer[] = [];
  if (data.length >= 60000) {
    for (let offset = 0; offset < data.length; offset += 60000) {
      packets.push(packet(Buffer.concat([Buffer.from([2]), data.subarray(offset, offset + 60000)])));
    }
    packets.push(packet("\x02\n"));
  }
  packets.push(packet(Buffer.concat([Buffer.from([1]), status])), Buffer.from("0000"));
  return Buffer.concat(packets);
}
const secretRules = SCAN_RULES.map(rule => rule.id).filter(id => id.startsWith("secret/"));

// Every blob the push adds, from every commit: a key added in one commit and
// removed in the next is gone from the tip but stays readable in history.
async function pushSecrets(git: PrivateGit, main: string, sha: string) {
  const commits = await git.command(["rev-list", sha, "--not", main]);
  if (!commits.length) return { problems: [], skipped: [] };
  const fresh = new Set((await git.command(["rev-list", "--objects", "--no-object-names", sha, "--not", main])).toString().split("\n"));
  const raw = await git.command(["diff-tree", "--stdin", "--no-commit-id", "-r", "-m", "--root", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=AMT", "-z"], commits);
  if (!isUtf8(raw)) throw new GitRefusal("Repository paths must be UTF-8");
  const fields = raw.toString().split("\0");
  const blobs: { oid: string; path: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, , oid] = fields[i].split(" ");
    if (mode !== "160000" && fresh.delete(oid)) blobs.push({ oid, path: fields[i + 1] });
  }
  const printable = (path: string) => redactText(path).replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 1024);
  const skipped: string[] = [];
  const problems: string[] = [];
  const scan = (path: string, content: string, shown: string) => {
    for (const finding of scanFiles([{ path, content }], { only: secretRules, allText: true })) {
      if (!finding.rule.startsWith("secret/")) continue;
      problems.push(shown + ":" + (finding.line ?? 1) + " (" + finding.rule + ")");
      if (problems.length === 10) return true;
    }
    return false;
  };
  // Commit messages are history too.
  const log = await git.command(["log", "-z", "--format=%H%n%B", sha, "--not", main]);
  for (const entry of log.toString().split("\0").filter(Boolean)) {
    const split = entry.indexOf("\n");
    if (scan("COMMIT_MSG", entry.slice(split + 1), "commit " + entry.slice(0, 12))) return { problems, skipped };
  }
  if (!blobs.length) return { problems, skipped };
  const input = (items: typeof blobs) => Buffer.from(items.map(item => item.oid).join("\n") + "\n");
  const sizes = (await git.command(["cat-file", "--batch-check=%(objectsize)"], input(blobs))).toString().trim().split("\n");
  const eligible = blobs.filter((blob, i) => Number(sizes[i]) <= MAX_EDITABLE_FILE || !skipped.push(printable(blob.path) + " (over 512 KiB)"));
  // Amortize process startup across small files, with at most 8 MiB of blob
  // content in memory. Batch framing is byte-counted, including binary blobs.
  for (let i = 0; i < eligible.length; i += 16) {
    const group = eligible.slice(i, i + 16);
    const batch = await git.command(["cat-file", "--batch"], input(group), group.length * (MAX_EDITABLE_FILE + 80));
    let offset = 0;
    for (const { oid, path } of group) {
      const end = batch.indexOf(10, offset);
      const [id, type, size] = batch.toString("ascii", offset, end).split(" ");
      if (id !== oid || type !== "blob") throw new GitRefusal("Could not read pushed blob");
      const bytes = batch.subarray(end + 1, end + 1 + Number(size));
      offset = end + bytes.length + 2;
      if (!isUtf8(bytes) || bytes.includes(0)) { skipped.push(printable(path) + " (binary)"); continue; }
      if (scan(path.replace(/^projects\/[^/]+\//, ""), bytes.toString(), printable(path))) return { problems, skipped };
    }
  }
  return { problems, skipped };
}

// The pusher is told which files the secret scan could not read.
function withSkipped(out: Buffer, skipped: string[], sideband: boolean) {
  if (!skipped.length || !sideband || out.subarray(-4).toString() !== "0000") return out;
  const list = skipped.slice(0, 10).join(", ") + (skipped.length > 10 ? " and " + (skipped.length - 10) + " more" : "");
  return Buffer.concat([out.subarray(0, -4), packet("\x02Not scanned for secrets: " + list + "\n"), Buffer.from("0000")]);
}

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
  return { tenant, actor, owner: key.id };
}

export async function gitHttp(req: NextRequest, repo: string, tail: string) {
  const disabled = disabledGitResponse(req);
  if (disabled) return disabled;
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
      const update = await git.receive(body, base.mainSha!);
      const { sha, report } = update;
      const { problems, skipped } = await pushSecrets(git, base.mainSha!, sha);
      const sideband = body.subarray(0, body.indexOf(10)).includes("side-band-64k");
      if (problems.length) return withSkipped(refusalReport(update.ref, "secret found: " + problems.join(", "), sideband), skipped, sideband);
      return withSkipped(await withRepoChanges(tenant, async () => {
        const current = await caller(req, true);
        if (current.tenant !== tenant) throw new GitRefusal("Organization changed", 403);
        const { actor } = current;
        if (update.ref !== "refs/heads/main") {
          const pinned = await saveProposal(git, base, actor, current.owner, update);
          const answer = await land(git, pinned, actor, current.owner, sha);
          if (answer.conflicts) {
            return refusalReport(update.ref, JSON.stringify(answer), body.subarray(0, body.indexOf(10)).includes("side-band-64k"));
          }
          return report;
        }
        if (await pendingSource(tenant)) throw new GitRefusal("Platform source is being committed. Pull first, then retry.", 409);
        const { projects, removed } = await checkChange(git, tenant, actor, base.mainSha!, sha);
        await publishBundle(base, sha, await git.bundle(), { actor: actor.name, push: true, projects: [...projects] }, git.signal);
        if (removed.length && body.subarray(0, body.indexOf(10)).includes("side-band-64k") && report.subarray(-4).toString() === "0000") {
          return Buffer.concat([report.subarray(0, -4), packet("\x02Removed folders. Projects kept: " + removed.join(", ") + "\n"), Buffer.from("0000")]);
        }
        return report;
      }), skipped, sideband);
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
