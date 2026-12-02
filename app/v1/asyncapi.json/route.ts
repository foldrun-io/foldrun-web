// The AsyncAPI 3.0 description of every webhook foldrun sends —
// server/asyncapi.ts (FOL-683). Open, like /v1/openapi.json: a receiver's
// code generator reads it before it has a key, and it says nothing about any
// account.

import { NextRequest, NextResponse } from "next/server";
import { asyncapiDocument } from "@/server/asyncapi";
import { publicOrigin } from "@/server/auth-flows";

export async function GET(req: NextRequest) {
  return NextResponse.json(asyncapiDocument(publicOrigin(req)), {
    headers: { "cache-control": "public, max-age=300" },
  });
}
