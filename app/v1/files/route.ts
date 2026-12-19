import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { assertStorageFunded } from "@/platform/entitlement";
import { requirePermission, errorResponse, refuse } from "@/server/api";
import { bodyCut } from "@/server/body-limit";
import { idempotent, doorPermit } from "@/server/idempotency";
import { projectOfRequest } from "@/server/files-api";
import { putFile } from "@/lib/storage";
import {
  EXPIRES_MAX_S,
  EXPIRES_MIN_S,
  afterPage,
  apiFileObject,
  apiFilePath,
  fileNameOf,
  listApiFiles,
  newFileId,
  pageAfter,
  sweepExpiredApiFiles,
} from "@/lib/api-files";

// The Files API in Anthropic's shape (plan foldrun-infra
// docs/anthropic-api-plan.md, F1), laid over the project's storage:
//
//   GET   ?limit= &page= | &after_id= | &before_id=,  or  ?ids[]=…
//         { data: [file], next_page, has_more, first_id, last_id }
//   POST  multipart: file, expires_in_seconds?   → the file object
//
// The project is the key's (server/files-api.ts): `anthropic-workspace-id`
// names it for a key that reaches several. A file is kept at
// `api-files/<id>/<name>` in that project's storage, with the store's own
// limits, quota and price; the calls themselves are free.

const LIMIT_DEFAULT = 20;
const LIMIT_MAX = 1000;
const IDS_MAX = 100;

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:read");
    const project = await projectOfRequest(req, tenant, actor);
    const q = req.nextUrl.searchParams;
    // Files scoped to a session (Anthropic's scope_id) are not kept here:
    // refused, never answered with the whole project as if they matched.
    if (q.has("scope_id")) return refuse("scope_id is not taken: files here belong to a project, not to a session", 400);
    const ids = [...new Set([...q.getAll("ids[]"), ...q.getAll("ids")])];
    // Expired files are deleted as they are met, so their bytes stop counting.
    await sweepExpiredApiFiles(tenant, project);
    const all = listApiFiles(tenant, project);
    if (ids.length) {
      if (q.has("page") || q.has("limit") || q.has("after_id") || q.has("before_id")) return refuse("ids[] cannot be combined with page or limit", 400);
      if (ids.length > IDS_MAX) return refuse(`ids[] takes at most ${IDS_MAX} ids`, 400);
      const wanted = new Set(ids);
      const data = all.filter((x) => wanted.has(x.file.id)).map((x) => x.file);
      return NextResponse.json({ data, next_page: null, has_more: false, first_id: data[0]?.id ?? null, last_id: data[data.length - 1]?.id ?? null });
    }
    const rawLimit = q.get("limit");
    const limit = rawLimit === null ? LIMIT_DEFAULT : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) return refuse(`limit is a whole number from 1 to ${LIMIT_MAX}`, 400);
    // Two ways to page, both Anthropic's: the cursor `page` (next_page), and
    // the beta SDK's after_id / before_id (has_more, first_id, last_id).
    const page = q.get("page");
    const afterId = q.get("after_id");
    const beforeId = q.get("before_id");
    if ([page, afterId, beforeId].filter((x) => x !== null).length > 1) return refuse("page every way at once is not taken: page, after_id or before_id, one of them", 400);
    let shown: typeof all;
    let more: boolean;
    if (beforeId !== null) {
      // The files newer than it, the `limit` nearest it.
      const at = all.findIndex((x) => x.file.id === beforeId);
      if (at < 0) return refuse("before_id is not a file of this project", 400);
      const newer = all.slice(0, at);
      shown = newer.slice(Math.max(0, newer.length - limit));
      more = newer.length > limit;
    } else {
      let rest: typeof all | null = all;
      if (afterId !== null) {
        const at = all.findIndex((x) => x.file.id === afterId);
        if (at < 0) return refuse("after_id is not a file of this project", 400);
        rest = all.slice(at + 1);
      } else if (page !== null) rest = afterPage(all, page);
      if (rest === null) return refuse("page is not a cursor this list gave: pass next_page back as it came", 400);
      shown = rest.slice(0, limit);
      more = rest.length > limit;
    }
    const data = shown.map((x) => x.file);
    return NextResponse.json({
      data,
      next_page: more && beforeId === null ? pageAfter(data[data.length - 1]) : null,
      has_more: more,
      first_id: data[0]?.id ?? null,
      last_id: data[data.length - 1]?.id ?? null,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Who uploaded it, as the Storage page shows it: the caller the
 *  permission check let in, never a session cookie sent beside its key. */
function uploader(actor: { name: string }): string {
  return actor.name.includes("@") ? `user:${actor.name}` : actor.name;
}

/** The one part named file, or a sentence saying what is wrong. A part
 *  sent with no filename arrives as text (the multipart rules), its bytes
 *  no longer whole: refused, saying how to name it. */
function filePart(form: FormData): File | string {
  const parts = form.getAll("file");
  if (parts.length !== 1) return "send exactly one file, in a part named file";
  if (typeof parts[0] === "string") return 'the file part needs a file name: Content-Disposition: form-data; name="file"; filename="…"';
  return parts[0] as File;
}

async function postOnce(req: NextRequest, project: string): Promise<Response> {
  let permit: Awaited<ReturnType<typeof doorPermit>> | undefined;
  try {
    const { tenant, actor } = await requirePermission(req, "project:write");
    permit = await doorPermit(req, "upload", tenant);
    if (!/^multipart\/form-data/i.test(req.headers.get("content-type") ?? "")) {
      return refuse("send the file as multipart/form-data, in a part named file", 400);
    }
    const form = await req.formData().catch(() => null);
    if (!form) return refuse("the multipart body could not be read", 400);
    const file = filePart(form);
    if (typeof file === "string") return refuse(file, 400);
    let expiresAt: number | undefined;
    const rawExpiry = form.get("expires_in_seconds");
    if (rawExpiry !== null) {
      const s = typeof rawExpiry === "string" ? Number(rawExpiry.trim()) : NaN;
      if (!Number.isInteger(s) || s < EXPIRES_MIN_S || s > EXPIRES_MAX_S) {
        return refuse(`expires_in_seconds is a whole number of seconds from ${EXPIRES_MIN_S} (one hour) to ${EXPIRES_MAX_S} (ninety days)`, 400);
      }
      expiresAt = Math.floor(Date.now() / 1000) + s;
    }
    const name = fileNameOf(file.name, file.type);
    const bytes = Buffer.from(await file.arrayBuffer());
    const cut = bodyCut(req.headers.get("content-length"), bytes.length);
    if (cut && cut.status === 413) return refuse(cut.error, 413);
    await sweepExpiredApiFiles(tenant, project);
    const id = newFileId(expiresAt);
    // Storage past the plan is the top-ups' (FOL-784), as every upload's.
    // The declared type is kept only where the name's extension says none.
    const record = await putFile(tenant, project, apiFilePath(id, name), bytes, uploader(actor), {
      admit: (n) => assertStorageFunded(tenant, n),
      ...(file.type ? { mime: file.type } : {}),
      filesApi: true,
    });
    return NextResponse.json(apiFileObject(record));
  } catch (err) {
    return errorResponse(err);
  } finally {
    await permit?.release();
  }
}

/** The upload as the same upload, whatever multipart boundary carried it:
 *  every part in order, a file by its name, type and bytes. A retry rebuilds
 *  the form, and with it the boundary (Codex review); a form refused for its
 *  parts is the same refused form again. */
async function uploadFingerprint(req: NextRequest): Promise<Uint8Array> {
  const form = await req.clone().formData().catch(() => null);
  if (!form) return new Uint8Array(await req.clone().arrayBuffer());
  const parts: unknown[] = [];
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") parts.push([name, "text", value]);
    else parts.push([name, "file", value.name, value.type, crypto.createHash("sha256").update(new Uint8Array(await value.arrayBuffer())).digest("hex")]);
  }
  return new TextEncoder().encode(JSON.stringify(parts));
}

/** At most once per Idempotency-Key, behind the upload door
 *  (server/idempotency.ts). The project is settled first, from the key or
 *  the header, and is part of the key's identity: the same key sent again
 *  for another project is another request, and a caller who can no longer
 *  reach the project is refused before any answer is replayed. */
export async function POST(req: NextRequest) {
  let project: string;
  try {
    const { tenant, actor } = await requirePermission(req, "project:write");
    project = await projectOfRequest(req, tenant, actor);
  } catch (err) {
    return errorResponse(err);
  }
  return idempotent(req, () => postOnce(req, project), { door: { at: "upload", needs: "project:write" }, project, scope: `project:${project}`, fingerprint: uploadFingerprint });
}
