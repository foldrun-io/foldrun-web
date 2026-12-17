import { publicBody } from "@/server/public-names";
// The hooks a workspace's agents can turn on, and what they did lately.
//
// Static beside hooks/[flow]/ (a flow's webhook URL, and a hook's Test):
// the list is hooks/ in the workspace and in the account library, the
// workspace's shadowing the library's by name; `recent` is every deny,
// rewrite and failure a hook wrote into this workspace's runs, newest first.

import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { requireCaller, errorResponse, ApiError } from "@/server/api";
import fs from "node:fs";
import { listRuns, workspaceDir } from "@/lib/store";
import { listWorkspaceHooks } from "@/server/hooks";
import { hookActivity } from "@/components/hooks-model";
import { intParam } from "@/server/query";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    if (!fs.existsSync(workspaceDir(tenant, workspace))) throw new ApiError(`no workspace "${workspace}"`, 404);
    // How many runs to read back through, newest first: 1..500, 50 unasked.
    const runs = intParam(req.nextUrl.searchParams.get("runs"), 50, 1, 500);
    const all = req.nextUrl.searchParams.get("all") === "1";
    return versionedJson(req, publicBody(req, {
      // The account library's hooks are every workspace's: a caller scoped to
      // some workspaces sees the ones this workspace's runs use (turned on
      // here), not the rest of the library (FOL-237).
      hooks: listWorkspaceHooks(tenant, workspace)
        .filter((h) => actor.workspaces === null || h.scope === "workspace" || h.onFor.length > 0 || h.onFlows.length > 0)
        .map((h) => {
          // A scoped caller still gets the existing collision diagnostic.
          if (actor.workspaces === null || !h.shadowed) return h;
          const { owner: _owner, metadata: _metadata, ...diagnostic } = h;
          return diagnostic;
        }),
      recent: hookActivity(listRuns(tenant, workspace).slice(0, runs), { limit: 200, loud: !all }),
    }));
  } catch (err) {
    return errorResponse(err);
  }
}
