// Read one webhook's URL without changing it. The settings page has always
// shown it to whoever may manage the workspace; this is the same answer for a
// script or the CLI, which until now could only learn it by rotating — and so
// breaking — the URL it wanted to read.

import { assertActorConfirmed } from "@/server/email-confirmed";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse } from "@/server/api";
import { requireWebhookFlow, doorPath } from "@/server/webhook-flow";
import { webhookPath, publicUrl } from "@/lib/webhook";
import { brandApiOrigin, hostBrand } from "@/server/brand";
import { apiOrigin } from "@/server/auth-flows";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string; flow: string }> }) {
  try {
    // workspace:manage, as for rotate and the settings page: the path carries the token.
    const { tenant, actor } = await requirePermission(req, "workspace:manage");
    // The path carries the token, which outlives a password reset (FOL-317).
    await assertActorConfirmed(tenant, actor);
    const { workspace, flow } = await ctx.params;
    const door = requireWebhookFlow(tenant, workspace, flow);
    const path = doorPath(door, webhookPath(tenant, workspace, flow));
    const origin = publicUrl();
    // The origin first, then the whole path: on CloudAgent its own API address,
    // as Flow endpoints shows it. A CloudAgent install with no CloudAgent address
    // set keeps foldrun's, as every link does (owner LOCK 4 Dec 2026). The API's
    // address before the dashboard's, as Flow endpoints and ways-in name it.
    const base = (hostBrand(req) === "cloudagent" ? brandApiOrigin("cloudagent") : null) ?? apiOrigin() ?? origin;
    return NextResponse.json({ ok: true, flow, path, url: base ? `${base}${path}` : null });
  } catch (err) {
    return errorResponse(err);
  }
}
