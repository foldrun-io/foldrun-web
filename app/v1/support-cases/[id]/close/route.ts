// Close a support case: { solved?: true | false }, whether it was solved → { case }. Closing a closed one only says that.

import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/server/api";
import { audit } from "@/server/audit";
import { caseBody, caseCaller, caseRefusal } from "@/server/support-cases";
import { closeCase, solvedInput } from "@/platform/support-cases";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { who, actor } = await caseCaller(req, true);
    const closed = await closeCase(who, (await ctx.params).id, solvedInput(await caseBody(req)));
    await audit("case.closed", { actor: actor.name, tenant: who.tenant, subject: closed.id, detail: { number: closed.number, ...(closed.solved === null ? {} : { solved: closed.solved }) } });
    return NextResponse.json({ case: closed });
  } catch (err) {
    return errorResponse(caseRefusal(err));
  }
}
