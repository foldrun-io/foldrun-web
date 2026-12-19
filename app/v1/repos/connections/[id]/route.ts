// Disconnect one of the team's connections (FOL-767): an owner's or admin's.
//
//   DELETE → { ok, unlinked: [project…] }
//
// The row goes, every project linked through it is unlinked, and a GitLab
// connection's tokens are given back to GitLab. A GitHub App stays installed
// on the account (its owner removes it in their GitHub settings, and that
// webhook would unbind it anyway); foldrun simply stops using it.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePerson } from "@/server/api";
import { audit } from "@/server/audit";
import { removeGitlabHooks, withRepoChanges } from "@/server/gitlab-repo-hooks";
import { deleteRepoConnection, getRepoConnection } from "@/platform/repo-connections";
import { clearLinksOfConnection } from "@/platform/repo-links";
import { gitlabApp, gitlabRevoke, teamWide } from "@/server/repo-connect";

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requirePerson(req, "secrets:write", { cliLogin: true });
    teamWide(actor);
    const { gone, unlinked } = await withRepoChanges(tenant, async () => {
      await removeGitlabHooks(tenant, id, req, true);
      if (!await getRepoConnection(tenant, id)) return { gone: null, unlinked: [] };
      const unlinked = await clearLinksOfConnection(tenant, id, actor.name);
      return { gone: await deleteRepoConnection(tenant, id), unlinked };
    });
    if (!gone) return refuse("no such connection", 404);
    const app = gone.tokens ? gitlabApp(gone.connection.brand) : null;
    if (app && gone.tokens) await Promise.all([gitlabRevoke(app, gone.tokens.access), gitlabRevoke(app, gone.tokens.refresh)]);
    await audit("repo.disconnected", { actor: actor.name, tenant, subject: id, detail: { provider: gone.connection.provider, account: gone.connection.account, unlinked } });
    return NextResponse.json({ ok: true, unlinked });
  } catch (err) {
    return errorResponse(err);
  }
}
