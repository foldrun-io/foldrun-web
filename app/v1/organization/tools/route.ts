import type { NextRequest } from "next/server";
import { idempotent } from "@/server/idempotency";
import * as shelf from "@/server/team-shelf";

export function GET(req: NextRequest) {
  return shelf.GET(req, "tools");
}

export function POST(req: NextRequest) {
  return idempotent(req, () => shelf.POST(req, "tools"));
}

export function PUT(req: NextRequest) {
  return shelf.PUT(req, "tools");
}

export function DELETE(req: NextRequest) {
  return shelf.DELETE(req, "tools");
}

export function PATCH(req: NextRequest) {
  return shelf.PATCH(req, "tools");
}
