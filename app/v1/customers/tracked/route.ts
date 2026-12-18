// End customers the plan counts (plan limits slice 1b, FOL-713 step 6; owner
// decisions 5 Dec 2026): the ids the account has named on runs and gateway
// calls, or an admin added, and not forgotten.
//
//   GET  ?limit=&cursor=   { customers: [{ customer, firstSeenAt, via, addedBy }], count, allowed,
//                            phase, recordingFrom, enforcedFrom, next }
//   POST { customers: [id, …] }   add by hand (1–1000): { results: [{ customer, result: added | already | refused, planLimit? }] }
//
// While the record-only period lasts every id is added (an existing customer
// that has not called lately is registered so); once it is over, an add is
// held to the plan like any new id: 200 when any was added or was already
// there, 402 plan_limit when every new one was refused.
//
// An admin's over every project alone (Codex s1b d2 #9): the list names the
// account's customers in every project and who added them.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse, ApiError } from "@/server/api";
import { jsonObject } from "@/server/body";
import { intParam } from "@/server/query";
import { trackedIds } from "@/server/tracked-customers-body";
import { addTrackedCustomers, customerTrackingStatus, listTrackedCustomers, trackedCount } from "@/platform/tracked-customers";
import { allowedOf, enforcedLimits } from "@/platform/plan-limits";

async function admin(req: NextRequest) {
  const got = await requirePermission(req, "project:manage");
  if (got.actor.workspaces !== null) throw new ApiError("the end customers the plan counts are the whole organization's — they need an admin with access to every project", 403);
  return got;
}

export async function GET(req: NextRequest) {
  try {
    const authorizedAt = Date.now();
    const { tenant } = await admin(req);
    const limit = intParam(req.nextUrl.searchParams.get("limit"), 100, 1, 500);
    const page = await listTrackedCustomers(tenant, { limit, cursor: req.nextUrl.searchParams.get("cursor"), authorizedAt });
    const limits = await enforcedLimits(tenant);
    return NextResponse.json({ ...page, count: await trackedCount(tenant), allowed: limits ? allowedOf(limits, "end_customers") : null, ...(await customerTrackingStatus(tenant)) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    // When this request was let in: an account deleted (and its name given
    // again) after it is never written into (Codex s1b d5 #4).
    const authorizedAt = Date.now();
    const { tenant, actor } = await admin(req);
    const ids = trackedIds(await jsonObject(req));
    // Each add is committed with its audit entry (tracked-customers.ts).
    const results = await addTrackedCustomers(tenant, ids, actor.name, authorizedAt);
    const allRefused = results.every((r) => r.result === "refused");
    const first = results.find((r) => r.result === "refused");
    if (allRefused && first && first.result === "refused") {
      // True only now (a forget or an upgrade lifts it): never replayed for an Idempotency-Key.
      return NextResponse.json({ error: { type: "billing_error", message: first.error, code: "plan_limit", planLimit: first.planLimit }, results }, { status: 402, headers: { "x-foldrun-no-replay": "1" } });
    }
    return NextResponse.json({ results });
  } catch (err) {
    return errorResponse(err);
  }
}
