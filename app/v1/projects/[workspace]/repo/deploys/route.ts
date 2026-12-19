import { NextRequest, NextResponse } from "next/server";
import { errorResponse, refuse, requirePermission, requireTenant } from "@/server/api";
import { audit } from "@/server/audit";
import { idempotent } from "@/server/idempotency";
import { jsonObject } from "@/server/body";
import { projectPushes, retryPush, type PushJob } from "@/platform/repo-push";

type Ctx = { params: Promise<{ workspace: string }> };

function publicDeploy({ id, status, sha, repo, branch, pusher, createdAt, reason, provider, delivery }: PushJob) {
  return { id, status, sha, repo, branch, pusher, createdAt, reason, landed: provider === "foldrun" && delivery.startsWith("foldrun-land:") };
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const tenant = await requireTenant(req);
    const { workspace } = await ctx.params;
    return NextResponse.json({ deploys: (await projectPushes(tenant, workspace)).map(publicDeploy) });
  } catch (err) { return errorResponse(err); }
}
async function queue(req: NextRequest, ctx: Ctx) {
  try {
    const { tenant, actor } = await requirePermission(req, "project:write");
    const { workspace } = await ctx.params;
    const { id, confirmDeletes } = await jsonObject(req);
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return refuse("id must identify a recorded push", 400);
    if (confirmDeletes !== undefined && typeof confirmDeletes !== "boolean") return refuse("confirmDeletes must be a boolean", 400);
    const job = await retryPush(tenant, workspace, id, confirmDeletes === true);
    await audit("repo.deploy_requested", { actor: actor.name, tenant, subject: workspace, detail: { job: job.id, sha: job.sha, confirmedRemoved: job.confirmedRemoved } });
    return NextResponse.json({ deploy: publicDeploy(job) }, { status: 202 });
  } catch (err) { return errorResponse(err); }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  return idempotent(req, () => queue(req, ctx));
}
