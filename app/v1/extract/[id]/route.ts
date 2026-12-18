import { versionedJson } from "@/server/api-version";
import { NextRequest } from "next/server";
import { errorResponse, refuse, requireCaller } from "@/server/api";
import { needsCredits } from "@/platform/entitlement";
import { CREDIT_ERROR_VERSION, pinnedBefore } from "@/server/api-version";
import { answerFor, jobView, mayRead } from "@/server/extract";
import { getJob, isExtractJobId } from "@/platform/extract";

// One extraction, polled (12 Nov 2026): what POST /v1/extract or
// …/storage/extract answered 202 for.
//
//   GET /v1/extract/<id>
//   → { id, status: running | done | failed, result?, error?, wrote?, createdAt, finishedAt }
//
// The account's own jobs only. A member or key held to some workspaces reads
// the jobs of those workspaces, and the account-level jobs it started itself;
// anything else is the same 404 as an id that does not exist. Jobs are kept
// for a day.

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const { tenant, actor } = await requireCaller(req);
    if (!isExtractJobId(id)) return refuse("no such extraction", 404);
    const job = await getJob(tenant, id);
    if (!job || !mayRead(actor, job)) return refuse("no such extraction", 404);
    // A detached request learns of a failed hold here (owner, 16 Dec 2026).
    if (job.error?.status === 402 && needsCredits(job.error.code) && !pinnedBefore(req, CREDIT_ERROR_VERSION)) {
      return await answerFor(job);
    }
    return versionedJson(req, jobView(job));
  } catch (err) {
    return errorResponse(err, req);
  }
}
