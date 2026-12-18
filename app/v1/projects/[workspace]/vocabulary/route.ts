// Everything an editor could suggest for this workspace. Names only — secrets
// are listed by name and never by value, same as the settings page.

import { NextRequest } from "next/server";
import { requireCaller, errorResponse } from "@/server/api";
import { AGENT_LOCAL_VERSION, pinnedBefore, versionedJson } from "@/server/api-version";
import { workspaceDir } from "@/lib/store";
import { listStorage, requireWorkspace } from "@/lib/storage";
import { libraryDir } from "@/lib/library";
import { listSecrets } from "@/lib/secrets";
import { projectVocabulary } from "@/lib/project-vocabulary";
import { platform } from "@/lib/platform";
import { readAgentsMdKeys } from "@/lib/agents-md";
import { accountDir } from "@/lib/store";
import { listMembers } from "@/server/users";
import { scopeAllows } from "@/platform/scope";
import { editorModelCompletions } from "@/server/model-completions";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    // A name with no workspace is a 404 as on its siblings (30 Oct 2026),
    // not an empty answer that reads as "nothing here".
    requireWorkspace(tenant, workspace);
    const dir = workspaceDir(tenant, workspace);
    // The account library is shared by every workspace: a caller scoped to
    // some of them is not listed its tools, skills or types — the
    // library routes need every workspace (requireAccountWide), and so does
    // this (FOL-237), as for the account's secrets below.
    const wide = actor.workspaces === null;
    const files = (() => {
      try {
        return listStorage(tenant, workspace);
      } catch {
        return undefined; // A local install can have a plain storage directory.
      }
    })();
    const vocab = projectVocabulary(dir, {
      tenant,
      storageFiles: files,
      libraryDir: wide ? libraryDir(tenant) : undefined,
      galleryDir: platform.galleryDir(),
      includeHumanOnlySkills: pinnedBefore(req, AGENT_LOCAL_VERSION),
      members: actor.oauthApp || actor.mcp
        ? []
        : (await listMembers(tenant)).filter(m => scopeAllows(m.workspaces, workspace)).map(m => m.email),
      secrets: listSecrets(tenant, workspace).filter((s) => wide || s.scope === "workspace").map((s) => s.name),
    });

    const writtenProvider = readAgentsMdKeys(dir).provider ?? readAgentsMdKeys(accountDir(tenant)).provider;
    vocab.models = await editorModelCompletions(tenant, writtenProvider) ?? [];
    return versionedJson(req, vocab);
  } catch (err) {
    return errorResponse(err);
  }
}
