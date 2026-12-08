// The ways to sign in on this host besides an emailed code (FOL-539): the
// providers this host's brand has a registration with. `foldrun login
// --with` reads it; the sign-in pages read the same list on the server.
//
//   GET /v1/auth/providers → { providers: [{ id: "github", name: "GitHub" }, …] }

import { NextRequest } from "next/server";
import { versionedJson } from "@/server/api-version";
import { errorResponse } from "@/server/api";
import { hostBrand } from "@/server/brand";
import { offeredProviders, PROVIDER_NAMES } from "@/server/sign-in-providers";

export async function GET(req: NextRequest) {
  try {
    return versionedJson(req, { providers: offeredProviders(hostBrand(req)).map((id) => ({ id, name: PROVIDER_NAMES[id] })) });
  } catch (err) {
    return errorResponse(err);
  }
}
