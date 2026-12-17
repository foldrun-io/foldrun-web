import type { NextRequest } from "next/server";
import * as shelf from "@/server/team-shelf-history";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return shelf.GET(req, "knowledge");
}
