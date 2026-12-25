// Open a closed support case again, without a message → { case }. One that is not closed stays as it is.

import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { caseCaller, caseRefused, limited, tellSupport } from "@/server/support-cases";
import { reopenCase } from "@/platform/support-cases";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { who, actor } = await caseCaller(req, true);
    const slow = await limited(req, who);
    if (slow) return slow;
    const { case: opened, changed } = await reopenCase(who, (await ctx.params).id);
    if (changed) {
      await audit("case.reopened", { actor: actor.name, tenant: who.tenant, subject: opened.id, detail: { number: opened.number } });
      await tellSupport(who, opened, "(opened again, with no message)");
    }
    return NextResponse.json({ case: opened });
  } catch (err) {
    return caseRefused(req, err);
  }
}
