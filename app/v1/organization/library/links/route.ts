import { NextRequest } from "next/server";
import { errorResponse, refuse, requireAccountWide } from "@/server/api";
import { versionedJson } from "@/server/api-version";
import { librarySourceLinks } from "@/server/source-links";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "project:read");
    const file = req.nextUrl.searchParams.get("path");
    if (!file) return refuse("expected a library path", 400);
    if (file.startsWith("projects/")) return refuse("unknown library document", 404);
    const result = await librarySourceLinks(tenant, file);
    return result ? versionedJson(req, result) : refuse("unknown library document", 404);
  } catch (err) {
    return errorResponse(err);
  }
}
