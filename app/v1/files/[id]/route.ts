import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse } from "@/server/api";
import { fileNotFound, projectOfRequest } from "@/server/files-api";
import { deleteFile, listStorage } from "@/lib/storage";
import { findApiFile, sweepExpiredApiFiles } from "@/lib/api-files";

// One file of the Files API (app/v1/files/route.ts): its metadata, and its
// delete. An expired file's metadata stays readable for 30 days, as
// Anthropic's does, and a delete removes it at once.

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { id: file_id } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "workspace:read");
    const project = await projectOfRequest(req, tenant, actor);
    const found = findApiFile(tenant, project, file_id);
    if (!found) throw fileNotFound(file_id);
    return NextResponse.json(found.file);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const { id: file_id } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "workspace:write");
    const project = await projectOfRequest(req, tenant, actor);
    // An expired one is already gone; its bytes go now (they still counted).
    await sweepExpiredApiFiles(tenant, project);
    const found = findApiFile(tenant, project, file_id);
    if (!found) throw fileNotFound(file_id);
    // Every record under the id's folder goes: the file is the folder.
    const folder = `${found.record.path.slice(0, found.record.path.lastIndexOf("/"))}/`;
    for (const r of listStorage(tenant, project)) if (r.path.startsWith(folder)) await deleteFile(tenant, project, r.path);
    return NextResponse.json({ id: found.file.id, type: "file_deleted" });
  } catch (err) {
    return errorResponse(err);
  }
}
