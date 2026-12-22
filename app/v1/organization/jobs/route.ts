// The four jobs — governance, guardrail, observability, evaluation — as this
// account (and, with ?workspace=, one workspace) has them set in AGENTS.md.
//
//   GET [?workspace=<ws>]   { jobs: [{ name, title, what, fields: [{ key, organization, workspace?, effective }] }] }
//
// A caller limited to some workspaces gets the account's notify: and
// telemetry: as `{ hidden: true, … }` — set, never the URL, headers or token.

import { projectQueryParam } from "@/server/project-request-names";
import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import fs from "node:fs";
import { requireCaller, assertWorkspaceScope, errorResponse, ApiError } from "@/server/api";
import { workspaceDir } from "@/lib/store";
import { jobsView } from "@/server/jobs";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    const workspace = projectQueryParam(req.nextUrl.searchParams);
    if (workspace) {
      assertWorkspaceScope(actor, workspace);
      if (!fs.existsSync(workspaceDir(tenant, workspace))) throw new ApiError("project not found", 404);
    }
    return versionedJson(req, { ...(workspace ? { workspace } : {}), jobs: jobsView(tenant, workspace, actor.workspaces) });
  } catch (err) {
    return errorResponse(err);
  }
}
