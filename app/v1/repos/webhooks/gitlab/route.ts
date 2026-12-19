import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse } from "@/server/api";
import { verifyGitlabHook } from "@/server/gitlab-repo-hooks";
import { bounded } from "@/server/repo-webhook-body";
import { getRepoConnection } from "@/platform/repo-connections";
import { receivePush } from "@/platform/repo-push";

export async function POST(req: NextRequest) {
  try {
    const hook = await verifyGitlabHook(req.nextUrl.searchParams.get("hook") ?? "", req.headers.get("x-gitlab-token") ?? "");
    if (!hook) return refuse("Webhook token does not verify", 401);
    if (req.headers.get("x-gitlab-event") !== "Push Hook") return NextResponse.json({ ok: true, queued: 0 });
    const id = req.headers.get("idempotency-key") ?? req.headers.get("x-gitlab-event-uuid") ?? "";
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return refuse("Missing GitLab delivery ID", 400);
    const bytes = await bounded(req, 2 << 20);
    if (!bytes) return refuse("Too large", 413);
    let body;
    try { body = JSON.parse(bytes.toString("utf8")); } catch { return refuse("Invalid JSON", 400); }
    if (body?.object_kind !== "push" || String(body.project_id) !== hook.repoId || typeof body.ref !== "string" || typeof body.after !== "string" ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.after)) return refuse("Invalid repository push", 400);
    const conn = await getRepoConnection(hook.tenant, hook.connectionId);
    if (!conn) return refuse("Connection removed", 404);
    const result = await receivePush(conn, { fingerprint: createHash("sha256").update(bytes).digest("hex"), repoId: hook.repoId, repo: String(body.project?.path_with_namespace ?? ""), ref: body.ref, sha: body.after,
      delivery: `gitlab:${conn.id}:${id}`, pusher: typeof body.user_username === "string" ? body.user_username : "gitlab" });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) { return errorResponse(err); }
}
