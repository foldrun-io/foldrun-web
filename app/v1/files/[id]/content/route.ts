import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse } from "@/server/api";
import { assertMayReadFile } from "@/server/secret-files";
import { contentDisposition } from "@/server/content-disposition";
import { fileNotFound, projectOfRequest } from "@/server/files-api";
import { openRecord } from "@/lib/storage";
import { findApiFile, isExpired } from "@/lib/api-files";

// A file's bytes (app/v1/files/route.ts). Streamed from here, never sent on
// to a signed store link: a client following that redirect would carry its
// x-api-key to the store (fetch drops Authorization across origins, not a
// custom header). Always an attachment with its type forced (nosniff), as
// every stored file is served: a stored page never renders on this origin.

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { id: file_id } = await ctx.params;
    const { tenant, actor } = await requirePermission(req, "workspace:read");
    const project = await projectOfRequest(req, tenant, actor);
    const found = findApiFile(tenant, project, file_id);
    if (!found || isExpired(found.file)) throw fileNotFound(file_id);
    assertMayReadFile(found.record, actor);
    const opened = await openRecord(tenant, project, found.record);
    if (!opened) throw fileNotFound(file_id);
    return new NextResponse(opened.body, {
      headers: {
        "content-type": found.file.mime_type,
        "content-length": String(opened.size),
        "content-disposition": contentDisposition("attachment", found.file.filename),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
