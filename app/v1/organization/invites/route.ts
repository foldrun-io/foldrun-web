import { versionedJson } from "@/server/api-version";
// The account's invites (29 Oct 2026): GET lists them — pending ones unless
// ?all=1 — so a person can see which links are still out and revoke one
// (DELETE /v1/organization/invites/<id>). Never the link itself: that exists only
// in the answer of the POST /v1/organization that made it.
//
// organization:manage, a key included: seeing what is out and taking it back only
// narrows access. A caller scoped to some workspaces sees the invites
// inside its own scope only.

import { NextRequest } from "next/server";
import { requirePermission, errorResponse } from "@/server/api";
import { listInvites } from "@/server/users";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requirePermission(req, "organization:manage");
    const all = ["1", "true"].includes(req.nextUrl.searchParams.get("all") ?? "");
    return versionedJson(req, { invites: await listInvites(tenant, { all, scope: actor.workspaces }) });
  } catch (err) {
    return errorResponse(err);
  }
}
