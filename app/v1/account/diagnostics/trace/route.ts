// The opt-in trace (FOL-581): for a few minutes the gateway keeps what the
// model asked this account's tools to do — each tool call's name and input,
// secrets masked and cut. Never a prompt, a reply's text or a tool's result.
// Only an admin of the whole account switches it on or reads it; it expires by
// itself and is deleted with the account.
//
//   GET                  { on, until, steps: [{ at, callId, client, tool, input }] }
//   POST { minutes? }    switch it on (1–120, default 30)
//   DELETE ?forget=1     switch it off; forget removes what it kept

import { NextRequest, NextResponse } from "next/server";
import { requirePermission, errorResponse, ApiError } from "@/server/api";
import { jsonObject } from "@/server/body";
import { intParam } from "@/server/query";
import { startTrace, stopTrace, traceView } from "@/platform/gateway-trace";

export const dynamic = "force-dynamic";

async function admin(req: NextRequest) {
  const { tenant, actor } = await requirePermission(req, "workspace:manage");
  if (actor.workspaces !== null) throw new ApiError("the trace needs access to every project", 403);
  return { tenant, actor };
}

export async function GET(req: NextRequest) {
  try {
    const { tenant } = await admin(req);
    return NextResponse.json(await traceView(tenant, intParam(req.nextUrl.searchParams.get("limit"), 200, 1, 500)));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { tenant, actor } = await admin(req);
    const body = (await jsonObject(req, { optional: true })) as Record<string, unknown>;
    const minutes = body.minutes === undefined ? 30 : Number(body.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new ApiError("minutes is a whole number from 1 to 120", 400);
    return NextResponse.json({ ok: true, ...(await startTrace(tenant, minutes, actor.name)) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { tenant } = await admin(req);
    await stopTrace(tenant, req.nextUrl.searchParams.get("forget") === "1");
    return NextResponse.json({ ok: true, on: false });
  } catch (err) {
    return errorResponse(err);
  }
}
