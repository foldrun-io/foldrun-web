import { versionedJson } from "@/server/api-version";
// GET /v1/mcp/connections — the apps connected to this account over OAuth
// (server/mcp-oauth.ts): AI apps signed in to /v1/mcp, and since FOL-682 apps
// signed in to the REST API (`resource: "api"`, with their scopes) — which
// app, whose approval, what it may do, when it was last used. An admin
// (keys:manage) sees every one; anyone else, their own (by their user id).
// ?all=1 adds the revoked ones.

import { NextRequest } from "next/server";
import { errorResponse, requireCaller } from "@/server/api";
import { connectionView, listGrants } from "@/server/mcp-oauth";
import { ownsConnection, personIdOf } from "@/server/connection-owner";
import { can } from "@/platform/permissions";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const every = can(actor.role, "keys:manage");
    const me = await personIdOf(tenant, actor);
    const all = await listGrants(tenant, { all: req.nextUrl.searchParams.get("all") === "1" });
    return versionedJson(req, { connections: all.filter((g) => every || ownsConnection(g, me)).map(connectionView), everyone: every });
  } catch (err) {
    return errorResponse(err);
  }
}
