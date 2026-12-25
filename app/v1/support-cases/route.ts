// Support cases: a question or a problem for the people who run the platform, answered in the dashboard and by mail.
//
//   GET  ?status=open|pending|closed&limit=1..100&before=<id> → { cases, more }, the last changed first. An owner or admin of
//        the whole organization reads every case in it; anyone else the ones they opened.
//   POST { subject, category, severity?, body, files? } → 201 { case }. files: at most three of 2 MB, base64.
//
// Any signed-in caller of any role. Hosted only: elsewhere nobody would answer (404).

import { NextRequest, NextResponse } from "next/server";
import { ApiError, errorResponse } from "@/server/api";
import { audit } from "@/server/audit";
import { idempotent } from "@/server/idempotency";
import { caseBody, caseCaller, caseRefusal, limited, tellSupport } from "@/server/support-cases";
import { CASE_LIMITS, CASE_STATUSES, listCases, newCaseInput, oneOfCase, openCase } from "@/platform/support-cases";

export async function GET(req: NextRequest) {
  try {
    const { who } = await caseCaller(req);
    const q = req.nextUrl.searchParams, limit = Number(q.get("limit") || 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > CASE_LIMITS.list) throw new ApiError(`limit is a whole number from 1 to ${CASE_LIMITS.list}`, 400);
    const status = q.get("status");
    return NextResponse.json(await listCases(who, { limit, ...(status ? { status: oneOfCase(status, "status", CASE_STATUSES) } : {}), ...(q.get("before") ? { before: q.get("before")! } : {}) }));
  } catch (err) {
    return errorResponse(caseRefusal(err));
  }
}

export async function POST(req: NextRequest) {
  return idempotent(req, async () => {
    try {
      const { who, actor } = await caseCaller(req, true);
      const input = newCaseInput(await caseBody(req));
      const slow = await limited(who);
      if (slow) return slow;
      const opened = await openCase(who, input);
      await audit("case.opened", { actor: actor.name, tenant: who.tenant, subject: opened.id, detail: { number: opened.number, severity: opened.severity } });
      await tellSupport(who, opened, input.body);
      return NextResponse.json({ case: opened }, { status: 201 });
    } catch (err) {
      return errorResponse(caseRefusal(err));
    }
  });
}
