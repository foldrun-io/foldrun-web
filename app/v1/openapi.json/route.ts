// The OpenAPI 3.1 description of this API — server/openapi.ts. Open, like
// /v1/healthz: a code generator or an API client reads it before it has a
// key, and it says nothing about any account.

import { NextRequest, NextResponse } from "next/server";
import { openapiDocument } from "@/server/openapi";
import { brandAddress, discoveryBrand } from "@/server/brand";
import { gatewayUrl } from "@/server/gateway-keys";
import { apiOrigin, publicOrigin } from "@/server/auth-flows";

export async function GET(req: NextRequest) {
  const brand = discoveryBrand(req);
  const gateway = brandAddress(gatewayUrl(), brand, "gateway") ?? brandAddress(apiOrigin(), brand, "api");
  return NextResponse.json(openapiDocument(publicOrigin(req), gateway), {
    headers: { "cache-control": "public, max-age=300" },
  });
}
