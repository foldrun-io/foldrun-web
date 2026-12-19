import type { NextRequest } from "next/server";
import { idempotent } from "@/server/idempotency";
import * as shelf from "@/server/team-shelf";

export function GET(req: NextRequest) {
  return shelf.GET(req, "knowledge");
}

export function POST(req: NextRequest) {
  return idempotent(req, () => shelf.POST(req, "knowledge"));
}

export function PUT(req: NextRequest) {
  return shelf.PUT(req, "knowledge");
}

export function DELETE(req: NextRequest) {
  return shelf.DELETE(req, "knowledge");
}

export function PATCH(req: NextRequest) {
  return shelf.PATCH(req, "knowledge");
}
