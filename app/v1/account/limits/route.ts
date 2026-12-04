// The account's plan limits (FOL-713 step 6; owner LOCK 3 Dec 2026): each
// limit's figure on the account's plan, what it holds now, and every plan's
// figures beside, for the dashboard's Plan page, `foldrun account limits`
// and anything else that shows them. Design: foldrun-infra
// docs/plan-limits-plan.md.
//
//   GET → { on, plan, exempt?, problem?, limits: [{ name, kind, per, allowed, used }],
//           plans: { wallet: {…}, starter: {…}, pro: {…}, max: {…} }, forSale }
//
// `on: false`: limits are not enforced for this account (not switched on, a
// figure missing on this server, or the account is exempt) and every
// `allowed` is null. Any member may read the figures; how many projects,
// keys, members and flows the whole account holds is for a caller who sees
// the whole account (one held to some projects gets `used: null`, FOL-649).
// `used` for accounts owned is the signed-in person's own.

import { NextRequest, NextResponse } from "next/server";
import { requireCaller, errorResponse, cliLoginPerson } from "@/server/api";
import { limitsBody } from "@/server/plan-limits-view";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { tenant, actor } = await requireCaller(req);
    // A `foldrun login` key is its person, as team and profile routes read
    // it (its stay in the account checked); any other key names nobody.
    const person = actor.kind === "key" ? await cliLoginPerson(tenant, actor) : null;
    return NextResponse.json(await limitsBody(tenant, person ? { kind: "user", id: person.id, workspaces: actor.workspaces } : actor));
  } catch (err) {
    return errorResponse(err);
  }
}
