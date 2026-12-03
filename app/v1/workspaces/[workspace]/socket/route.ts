// GET /v1/workspaces/{workspace}/socket — the run socket (FOL-687): a
// WebSocket where a program starts a run, follows its events, answers its
// questions and approves its gates (server/run-socket.ts, the protocol in
// server/run-socket-spec.ts and /v1/asyncapi.json).
//
// The upgrade itself is taken by the server (serve.mts) before Next sees it.
// This handler answers what reaches it: a plain GET, and the door's own
// check of a handshake's credential. A key or an OAuth access token, Bearer,
// and nothing else — never the session cookie, so a page on another site
// cannot open a socket with a signed-in person's browser. A caller who may
// open it gets 426 Upgrade Required with how to; anyone else the refusal the
// other run routes give.

import fs from "node:fs";
import type { NextRequest } from "next/server";
import { errorResponse, refuse, refuseWith, requireCaller } from "@/server/api";
import { workspaceDir } from "@/lib/store";
import { SOCKET_PROTOCOL, socketHowTo } from "@/server/run-socket-spec";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  try {
    const { workspace } = await ctx.params;
    if (!/^bearer\s+\S/i.test(req.headers.get("authorization") ?? "")) {
      return refuse("the run socket takes a key or an OAuth token (Authorization: Bearer), never a sign-in cookie", 401);
    }
    const { tenant } = await requireCaller(req);
    if (!fs.existsSync(workspaceDir(tenant, workspace))) return refuse("workspace not found", 404);
    return refuseWith(
      `open a WebSocket here with the subprotocol ${SOCKET_PROTOCOL}`,
      426,
      socketHowTo(),
      { headers: { upgrade: "websocket", "cache-control": "no-store" } },
    );
  } catch (err) {
    return errorResponse(err);
  }
}
