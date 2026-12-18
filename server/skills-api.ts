import { ORGANIZATION_VERSION, pinnedBefore } from "./api-version";
import { NextRequest, NextResponse } from "next/server";
import { apiSkillShelf, getSkill, listSkills, publishSkill, removeSkill, skillObject, skillVersions, type SkillShelf } from "@/lib/api-skills";
import { uploadedSkill, SKILL_IMPORT_LIMITS } from "@/lib/skill-import";
import { mirrorOn } from "@/lib/mirror-base";
import { confirmsRevisionTree, flushRevisions } from "@/lib/workspace-revisions";
import { ApiError, requireAccountWide, requirePermission, errorResponse } from "./api";
import { API_BODY_LIMIT_BYTES } from "./body-limit";
import { freshenProject } from "./fresh";
import { PROJECT_HEADER, projectOfRequest } from "./files-api";
import { doorPermit, idempotent, KEEP_REPLAY_HEADER } from "./idempotency";

async function access(req: NextRequest, write: boolean, formScope?: FormDataEntryValue | null) {
  const { tenant, actor } = await requirePermission(req, write ? "project:write" : "project:read");
  const normalize = (scope: FormDataEntryValue | null | undefined) =>
    scope === "team" && pinnedBefore(req, ORGANIZATION_VERSION) ? "organization" : scope;
  const query = normalize(req.nextUrl.searchParams.get("scope"));
  formScope = normalize(formScope);
  if (formScope != null && query !== null && formScope !== query) throw new ApiError("conflicting scopes", 400);
  const scope = query ?? formScope ?? "project";
  if (scope === "organization") {
    await requireAccountWide(req, write ? "instructions:write" : "project:read");
    await freshenProject(tenant, "@library");
    return { shelf: apiSkillShelf(tenant, { library: true }), by: actor.name };
  }
  if (scope !== "project") throw new ApiError("scope must be project or organization", 400);
  const workspace = await projectOfRequest(req, tenant, actor);
  return { shelf: apiSkillShelf(tenant, { workspace }), by: actor.name };
}

function page<T extends { id: string; created_at: string }>(req: NextRequest, items: T[]) {
  const q = req.nextUrl.searchParams;
  const limit = Number(q.get("limit") ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new ApiError("limit must be a whole number from 1 to 1000", 400);
  const cursor = q.get("page");
  if (cursor !== null) {
    try {
      const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (typeof at !== "string" || !Number.isFinite(Date.parse(at)) || typeof id !== "string") throw Error();
      items = items.filter(item => item.created_at < at || (item.created_at === at && item.id > id));
    } catch { throw new ApiError("pass the next_page from this list as page", 400); }
  }
  const data = items.slice(0, limit);
  const last = data.at(-1);
  return { data, next_page: last && items.length > limit ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString("base64url") : null };
}

export async function readSkills(req: NextRequest, id?: string, versions = false, version?: string) {
  try {
    const { shelf } = await access(req, false);
    if (id === undefined) {
      const source = req.nextUrl.searchParams.get("source");
      if (source !== null && source !== "anthropic" && source !== "custom") throw new ApiError("source must be custom or anthropic", 400);
      return NextResponse.json(page(req, source === "anthropic" ? [] : await listSkills(shelf)));
    }
    const s = await getSkill(shelf, id);
    if (!versions) return NextResponse.json(skillObject(s));
    const all = skillVersions(s);
    if (version === undefined) return NextResponse.json(page(req, all));
    const found = all.find(v => v.version === version);
    if (!found) throw new ApiError("skill version not found", 404);
    return NextResponse.json(found);
  } catch (err) { return errorResponse(err, req); }
}

async function change(shelf: SkillShelf, fn: () => ReturnType<typeof publishSkill> | ReturnType<typeof removeSkill>) {
  const { result, receipt } = await fn();
  try {
    if (!mirrorOn() || await confirmsRevisionTree(shelf.tenant, shelf.scope, receipt, true)) return NextResponse.json(result);
  } catch { /* The write is already local. Keep its receipt for a keyed retry. */ }
  return NextResponse.json({ unconfirmed: { result, receipt } }, { status: 503, headers: { [KEEP_REPLAY_HEADER]: "1" } });
}

type PendingWrite = Awaited<ReturnType<typeof publishSkill> | ReturnType<typeof removeSkill>>;
async function confirmReplay(shelf: SkillShelf, body: string) {
  const pending: PendingWrite | undefined = JSON.parse(body).unconfirmed;
  if (pending) {
    try {
      await flushRevisions({ tenant: shelf.tenant, workspace: shelf.scope });
      if (await confirmsRevisionTree(shelf.tenant, shelf.scope, pending.receipt, true)) return NextResponse.json(pending.result);
    } catch { /* Keep the receipt until the shared store answers. */ }
  }
  return null;
}

async function publicAnswer(req: NextRequest, response: Response) {
  if (response.status !== 503 || !(await response.clone().json()).unconfirmed) return response;
  const keyed = req.method === "POST" && !!req.headers.get("idempotency-key")?.trim();
  const retry = keyed ? "retry with the same key" : "read the skill back before retrying";
  const answer = errorResponse(new ApiError(`skill change applied locally and awaiting shared confirmation; ${retry}`, 503), req);
  if (!keyed) answer.headers.set("x-should-retry", "false");
  if (response.headers.has("idempotent-replayed")) answer.headers.set("idempotent-replayed", "true");
  return answer;
}

async function prepareUpload(req: NextRequest, id?: string) {
  if (!/^multipart\/form-data\b/i.test(req.headers.get("content-type") ?? "")) throw new ApiError("send multipart/form-data", 400);
  if (Number(req.headers.get("content-length")) > API_BODY_LIMIT_BYTES) throw new ApiError("skill upload exceeds 10 MB", 413);
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > API_BODY_LIMIT_BYTES) throw new ApiError("skill upload exceeds 10 MB", 413);
  const form = await new Response(bytes, { headers: req.headers }).formData().catch(() => { throw new ApiError("malformed multipart body", 400); });
  const { shelf, by } = await access(req, true, form.get("scope"));
  const title = form.get("display_title");
  if (title !== null && (id !== undefined || typeof title !== "string")) throw new ApiError("display_title must be text on skill creation", 400);
  const parts = [...form.getAll("files[]"), ...form.getAll("files")];
  if (parts.length > SKILL_IMPORT_LIMITS.maxEntries) throw new ApiError("too many skill files", 400);
  const entries = await Promise.all(parts.map(async (f) => {
    if (typeof f === "string") throw new ApiError("each files[] part needs a filename with its directory", 400);
    return { path: f.name, bytes: Buffer.from(await f.arrayBuffer()) };
  }));
  const upload = uploadedSkill(entries, shelf.scope === "@library" ? "library" : "project");
  // Bound the JSON representation, including escaping and room for a pending receipt.
  if (JSON.stringify([title, upload.description]).length > 990_000) throw new ApiError("skill title or description is too large", 413);
  return { shelf, by, title, upload };
}

export async function idempotentSkillUpload(req: NextRequest, id?: string) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:write");
    const project = req.headers.get(PROJECT_HEADER)?.trim() || (actor.workspaces?.length === 1 ? actor.workspaces[0] : undefined);
    let prepared: ReturnType<typeof prepareUpload> | undefined;
    const prepare = () => prepared ??= prepareUpload(req, id);
    const response = await idempotent(req, async () => {
      let permit;
      try {
        permit = await doorPermit(req, "upload", tenant);
        const { shelf, by, upload, title } = await prepare();
        return await change(shelf, () => publishSkill(shelf, id, upload, title, by));
      } catch (err) { return errorResponse(err, req); }
      finally { await permit?.release(); }
    }, {
      door: { at: "upload", needs: "project:write" },
      scope: { resolve: async () => (await prepare()).shelf.scope, candidates: project ? ["@library", project] : ["@library"] },
      fingerprint: async () => {
        const { shelf, title, upload } = await prepare();
        return new TextEncoder().encode(JSON.stringify([shelf.scope, title, upload]));
      },
      confirmReplay: async body => confirmReplay((await prepare()).shelf, body),
      // Multipart scope is part of authorization even for an internal caller.
      useRouteFingerprint: true,
    });
    return await publicAnswer(req, response);
  } catch (err) { return errorResponse(err, req); }
}

export async function deleteSkill(req: NextRequest, id: string, version?: string) {
  try {
    const { shelf, by } = await access(req, true);
    return await publicAnswer(req, await change(shelf, () => removeSkill(shelf, id, version, by)));
  } catch (err) { return errorResponse(err, req); }
}
