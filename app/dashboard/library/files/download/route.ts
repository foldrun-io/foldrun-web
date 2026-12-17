import path from "node:path";
import type { NextRequest } from "next/server";
import { listAccountFiles } from "@/lib/store";
import { errorResponse, requireAccountWide } from "@/server/api";
import { readRetiredLibraryScript } from "@/server/retired-library-script";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "project:read");
    const rel = req.nextUrl.searchParams.get("path");
    if (!rel || !listAccountFiles(tenant).includes("library/scripts/" + rel)) return new Response(null, { status: 404 });
    const script = readRetiredLibraryScript(tenant, rel);
    if (script?.text === undefined) return new Response(null, { status: 404 });
    return new Response(script.text, { headers: {
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(rel)).replace(/'/g, "%27")}`,
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch (err) {
    return errorResponse(err);
  }
}
