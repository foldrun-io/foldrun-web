import { disabledGitResponse } from "@/server/organization-git-setting";
import { type NextRequest } from "next/server";
import { agentRef, GitRefusal, withGit } from "@/platform/git-rpc";
import { loadOrganizationMain } from "@/platform/organization-repo-source";
import { can } from "@/platform/permissions";
import { carriesAppToken, cliLoginPerson, errorResponse, refuse, requirePermission } from "@/server/api";
import { jsonObject } from "@/server/body";
import { withRepoChanges } from "@/server/gitlab-repo-hooks";
import { idempotent } from "@/server/idempotency";
import { land } from "@/server/organization-land";

export async function POST(req: NextRequest) {
  const disabled = disabledGitResponse();
  if (disabled) return disabled;
  if (!/^bearer\s/i.test(req.headers.get("authorization") ?? "") || carriesAppToken(req)) return refuse("An Organization API key is required", 401);
  return idempotent(req, async () => {
    try {
      const { tenant, actor: key } = await requirePermission(req, "project:write");
      if (key.kind !== "key" || !key.credential || !("key" in key.credential)) return refuse("An Organization API key is required", 401);
      const { ref, sha } = await jsonObject(req);
      if ((ref !== undefined) === (sha !== undefined) || (ref !== undefined && (typeof ref !== "string" || !agentRef.test(ref))) ||
          (sha !== undefined && (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)))) return refuse("Supply one agent ref or full commit SHA", 400);
      const answer = await withGit(null, req.signal, git => withRepoChanges(tenant, async () => {
        const { tenant: current, actor: refreshed } = await requirePermission(req, "project:write");
        const actor = refreshed.origin === "cli-login" ? await cliLoginPerson(current, refreshed) : refreshed;
        if (current !== tenant || refreshed.id !== key.id || !actor || !can(actor.role, "project:write")) throw new GitRefusal("Write access required", 403);
        return land(git, await loadOrganizationMain(git, tenant), actor, key.id, (ref ?? sha) as string);
      }));
      return Response.json(answer, { status: answer.conflicts ? 409 : 200 });
    } catch (error) {
      return error instanceof GitRefusal ? refuse(error.message, error.status) : errorResponse(error);
    }
  });
}
