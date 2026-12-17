import type { NextRequest } from "next/server";
import { serveIndex } from "@/server/a2a-service";

export async function GET(req: NextRequest) {
  return serveIndex(req);
}
