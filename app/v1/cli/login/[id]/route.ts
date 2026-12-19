// `foldrun login`, step three: the CLI asks whether the person said yes.
// The id is the secret; the key rides back on the first approved answer and
// never again.

import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { pollCliLogin } from "@/server/cli-login";
import { errorResponse } from "@/server/api";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const answer = await pollCliLogin(id, "device", req.headers.get("x-foldrun-receipt") === "1");
    if (answer.status !== "approved") return versionedJson(req, { status: answer.status });
    const { key, tenant, email, role } = answer.grant;
    return versionedJson(req, { status: "approved", token: key, account: tenant, email, role }, { headers: { "cache-control": "no-store", "x-foldrun-receipt": "1" } });
  } catch (err) {
    return errorResponse(err);
  }
}
