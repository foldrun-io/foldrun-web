// Forget tracked end customers (plan limits slice 1b): each frees its slot
// in the plan's count; nothing else of the customer is deleted (its usage,
// runs and blocks are their own records). Named again later, it is a new id.
//
//   POST { customers: [id, …] }   1–1000: { results: [{ customer, result: forgotten | not_tracked }] }
//
// An admin's over every project. Audited customer.forgotten, one entry per id.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse, ApiError } from "@/server/api";
import { jsonObject } from "@/server/body";
import { trackedIds } from "@/server/tracked-customers-body";
import { forgetTrackedCustomers } from "@/platform/tracked-customers";

export async function POST(req: NextRequest) {
  try {
    const authorizedAt = Date.now();
    const { tenant, actor } = await requirePermission(req, "project:manage");
    if (actor.workspaces !== null) throw new ApiError("forgetting an end customer frees a slot of the whole organization — it needs an admin with access to every project", 403);
    const ids = trackedIds(await jsonObject(req));
    // Each forget is committed with its audit entry (tracked-customers.ts).
    const results = await forgetTrackedCustomers(tenant, ids, actor.name, authorizedAt);
    return NextResponse.json({ results });
  } catch (err) {
    return errorResponse(err);
  }
}
