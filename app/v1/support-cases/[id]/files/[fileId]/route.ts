// A file of a support case, always a download with its type forced: what somebody sent never opens as a page here.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/server/api";
import { contentDisposition } from "@/server/content-disposition";
import { caseCaller, caseRefusal } from "@/server/support-cases";
import { caseFile } from "@/platform/support-cases";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  try {
    const { who } = await caseCaller(req), { id, fileId } = await ctx.params;
    const f = await caseFile(who, id, fileId);
    return new NextResponse(new Uint8Array(f.data), {
      headers: {
        "content-type": f.type,
        "content-length": String(f.data.length),
        "content-disposition": contentDisposition("attachment", f.name),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(caseRefusal(err));
  }
}
