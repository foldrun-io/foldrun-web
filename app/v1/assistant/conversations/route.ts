import { projectQueryParam } from "@/server/project-request-names";
import { versionedJson } from "@/server/api-version";
// GET /v1/assistant/conversations?workspace=&q=&limit=
//
// The assistant conversations of whoever asks — a person's own, or a key's
// own — newest first, across the workspaces they can see. `q` searches the
// titles and every message; `workspace` narrows to one. Each is
// { id, workspace, title, updatedAt, messages, unsaved }. Read one whole at
// /v1/assistant/conversations/<id>; carry it on by sending its id as
// `conversation` to POST /v1/projects/<ws>/assistant.

import { NextRequest } from "next/server";
import { ApiError, errorResponse, requireCaller } from "@/server/api";
import { intParam } from "@/server/query";
import { listConversations } from "@/platform/assistant/conversations";
import { ownerOf } from "@/platform/assistant/jobs";
import { scopeAllows } from "@/platform/scope";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const url = req.nextUrl;
    const workspace = projectQueryParam(url.searchParams);
    if (workspace && !scopeAllows(actor.workspaces, workspace)) {
      throw new ApiError(`no project "${workspace}"`, 404);
    }
    const limit = intParam(url.searchParams.get("limit"), 50, 1, 200);
    const list = await listConversations(tenant, ownerOf(actor), { workspace, q: url.searchParams.get("q"), limit });
    // A key or member scoped to some workspaces sees those alone.
    return versionedJson(req, { conversations: list.filter((c) => scopeAllows(actor.workspaces, c.workspace)) });
  } catch (err) {
    return errorResponse(err);
  }
}
