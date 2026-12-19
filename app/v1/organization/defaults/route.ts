import { NextRequest, NextResponse } from "next/server";
import { requireCaller, errorResponse, requireAccountWide, refuse } from "@/server/api";
import fs from "node:fs";
import path from "node:path";
import { withSourceLock } from "@/lib/source-lock";
import { accountDir, writeSourceFiles } from "@/lib/store";
import { agentsMdName, patchFrontmatter, readAgentsMdKeys } from "@/lib/agents-md";
import { defaultsOf, accountDefaultsFor } from "@/components/defaults-model";
import { defaultsPatch } from "@/server/defaults-patch";
import { jsonObject } from "@/server/body";

// The account's defaults — what its AGENTS.md frontmatter sets for every
// workspace: a timezone for schedules, where to notify, a monthly cap.
//
//   GET            the current values — to a caller limited to some
//                  workspaces, notify:'s URL and telemetry: as `hidden: true`
//                  (accountDefaultsFor)
//   PATCH { … }    set some; null clears one. Edits the keys in place and
//                  leaves the rest of the file — comments included — alone.

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    return NextResponse.json({ defaults: accountDefaultsFor(defaultsOf(readAgentsMdKeys(accountDir(tenant))), actor.workspaces) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { tenant, actor } = await requireAccountWide(req, "project:manage");
    const body = (await jsonObject(req)) as Record<string, unknown>;
    // telemetry: sends every workspace's runs, with header secrets filled
    // from the vault, to the URL it names: only a caller who holds every
    // workspace may point it anywhere (Codex review).
    if ("telemetry" in body && actor.workspaces !== null) {
      return refuse("the organization's telemetry needs access to every project — set telemetry: in a project's own AGENTS.md instead", 403);
    }
    return await withSourceLock(tenant, "@library", async () => {
      const dir = accountDir(tenant);
      const patch = defaultsPatch(body, readAgentsMdKeys(dir));
      if ("error" in patch) return refuse(patch.error, 400);
      const active = path.join(dir, agentsMdName(dir));
      const before = fs.existsSync(active) ? fs.readFileSync(active, "utf8") : null;
      const after = patchFrontmatter(before ?? "", patch.keys);
      writeSourceFiles(tenant, "@library", dir, [{ path: "AGENTS.md", before, after }], { by: actor.name, message: "Edit Organization defaults" });
      return NextResponse.json({ ok: true, defaults: defaultsOf(readAgentsMdKeys(dir)) });
    });
  } catch (err) {
    return errorResponse(err);
  }
}
