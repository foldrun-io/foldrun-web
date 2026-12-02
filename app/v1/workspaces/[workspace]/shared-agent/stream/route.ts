// The project's shared session, live (FOL-690; the contract is
// foldrun-infra docs/session-messaging-plan.md, "The contract for slices 1,
// 4 and 6"). Server-sent events, for a person only (signed in, or their own
// `foldrun login`), any member, refused as GET …/shared-agent refuses:
//
//   event: state  — the GET body (revision, snapshot, busy, turns: last 20,
//                   waiting), first and again whenever any of it changes;
//   event: live   — one line of the running turn: its words and its tool
//                   calls only (server/shared-live.ts liveLinesOf), `id:
//                   <turn>:<seq>`; a reconnect with Last-Event-ID resumes;
//   : keepalive   — every 15 s; the stream ends after 30 minutes and the
//                   client reconnects.
//
// One hub per project per process reads the database once per change, not
// once per viewer (server/shared-live.ts).

import { NextRequest } from "next/server";
import { errorResponse, requirePerson } from "@/server/api";
import { projectOf, sharedRefusal } from "@/server/shared-agent";
import { parseLiveId, sharedHub } from "@/server/shared-live";
import { sseFrame } from "@/components/live-run-model";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;
const MAX_MS = 30 * 60_000;

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  let workspace = "";
  let reader = "";
  let hub: ReturnType<typeof sharedHub>;
  try {
    ({ workspace } = await ctx.params);
    const who = await requirePerson(req, "workspace:read", { cliLogin: true });
    tenant = who.tenant;
    reader = who.actor.id;
    projectOf(workspace, tenant);
    // A refusal is JSON, as on GET …/shared-agent; only a 200 is a stream. A hub its last viewer closed while this
    // request waited for it is not joined: a new one is made.
    hub = sharedHub(tenant, workspace);
    await hub.ready;
    for (let i = 0; i < 3 && hub.closed(); i++) {
      hub = sharedHub(tenant, workspace);
      await hub.ready;
    }
  } catch (err) {
    return (await sharedRefusal(tenant, err)) ?? errorResponse(err);
  }
  const resume = parseLiveId(req.headers.get("last-event-id"));
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let stopped = false;
      let lastState = "";
      let leave = () => {};
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(beat);
        clearTimeout(cap);
        leave();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      cleanup = stop;
      const write = (frame: string) => {
        if (stopped) return;
        try {
          controller.enqueue(encoder.encode(frame));
        } catch {
          stop();
        }
      };
      // Declared before anything can call stop (subscribe delivers later, never during the call).
      const beat = setInterval(() => write(": keepalive\n\n"), HEARTBEAT_MS);
      // Past the cap the socket closes: the client reconnects with its Last-Event-ID.
      const cap = setTimeout(() => stop(), MAX_MS);
      leave = hub.subscribe(
        {
          reader,
          state: (view) => {
            const body = JSON.stringify({ ok: true, workspace, ...view });
            if (body === lastState) return;
            lastState = body;
            write(sseFrame("state", body));
          },
          live: (line) => write(sseFrame("live", JSON.stringify(line), `${line.turn}:${line.seq}`)),
        },
        resume,
      );
      if (req.signal.aborted) stop();
      req.signal.addEventListener("abort", stop);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
