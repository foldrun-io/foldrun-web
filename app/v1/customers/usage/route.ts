// What each end customer's calls on foldrun's models were charged (FOL-168):
//
//   GET ?days=7   { days, customers: [{ customer, chargedUsd, todayUsd, calls }] }
//
// Newest-spending first, at most 500; charged dollars (each call at the
// margin it was held at), open estimates included; today is UTC. Calls that
// named no customer are not here.
//
// The list is the whole account's: every project's customers and what each
// spent. A member or key limited to some projects is refused (FOL-649), as
// it is for the limits these customers are held to.

import { NextRequest, NextResponse } from "next/server";
import { requireAccountWide, errorResponse } from "@/server/api";
import { intParam } from "@/server/query";
import { spendByCustomer } from "@/platform/model-usage";
import { chargeMargin } from "@/platform/model-gateway";

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await requireAccountWide(req, "workspace:read");
    const days = intParam(req.nextUrl.searchParams.get("days"), 7, 1, 90);
    return NextResponse.json({ days, customers: await spendByCustomer(tenant, days, chargeMargin()) });
  } catch (err) {
    return errorResponse(err);
  }
}
