import { versionedBody } from "@/server/api-version";
// The project's shared session, live (FOL-690; the contract is
// foldrun-infra docs/session-messaging-plan.md, "The contract for slices 1,
// 4 and 6"). Server-sent events, for a person only (signed in, or their own
// `foldrun login`; never a support view or another audience's session),
// any member, refused as GET …/shared-agent refuses:
//
//   event: state  — the GET body (revision, snapshot, busy, turns: last 20,
//                   waiting), first and again whenever any of it changes;
//   event: live   — one line of the running turn: its words and its tool
//                   calls only (server/shared-live.ts liveLinesOf), `id:
//                   <turn>:<seq>`; a reconnect with Last-Event-ID resumes;
//   event: end    — {reason: "access"}: the viewer is no longer a member
//                   who may read the project (or their key was revoked);
//                   the stream closes after it, and a reconnect is refused;
//   : keepalive   — every 15 s; the stream ends after 30 minutes and the
//                   client reconnects.
//
// Nothing reaches a viewer whose access was last read more than
// streamCheckMs ago, the first state included: the frame waits for the check
// (server/shared-access.ts: membership, scope, stay, and the browser session
// or key itself). The project's gate reads all its viewers in one query per
// period, not one per viewer (Codex r3).
//
// One hub per project per process reads the database once per change, not
// once per viewer (server/shared-live.ts).

import { NextRequest } from "next/server";
import { errorResponse } from "@/server/api";
import type { Actor } from "@/server/auth";
import { joinAccess, requireStreamReader, streamCheckMs } from "@/server/shared-access";
import { projectOf, sharedRefusal } from "@/server/shared-agent";
import { parseLiveId, sharedHub } from "@/server/shared-live";
import { SharedAgentUnavailable } from "@/platform/shared-agent";
import { sseFrame } from "@/components/live-run-model";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;
const MAX_MS = 30 * 60_000;

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string }> }) {
  let tenant = "";
  let workspace = "";
  let actor: Actor;
  let hub: ReturnType<typeof sharedHub>;
  try {
    ({ workspace } = await ctx.params);
    const who = await requireStreamReader(req);
    tenant = who.tenant;
    actor = who.actor;
    projectOf(workspace, tenant);
    // A refusal is JSON, as on GET …/shared-agent; only a 200 is a stream. A hub its last viewer closed while this
    // request waited for it is not joined: a new one is made.
    hub = sharedHub(tenant, workspace);
    await hub.ready;
    for (let i = 0; i < 3 && hub.closed(); i++) {
      hub = sharedHub(tenant, workspace);
      await hub.ready;
    }
    // Never joined closed: a 503, and the client reconnects (review r3).
    if (hub.closed()) throw new SharedAgentUnavailable();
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
      // This stream's place at the project's access gate: one batched read for all its viewers per period.
      const access = joinAccess(tenant, workspace, actor);
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(beat);
        clearInterval(recheck);
        clearTimeout(cap);
        leave();
        access.leave();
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
      // Access: every frame waits for an answer read less than streamCheckMs ago, counted from when it was READ
      // (Codex r2), in order (one chain per viewer). The first frame — the first state, after the hub is ready — waits
      // for one read now. A viewer who may no longer read gets `end` and nothing after it.
      let checkedAt = Number.NEGATIVE_INFINITY;
      let chain: Promise<void> = Promise.resolve();
      const confirm = async (): Promise<boolean> => {
        if (Date.now() - checkedAt < streamCheckMs()) return true;
        const first = checkedAt === Number.NEGATIVE_INFINITY;
        const answer = await access.check(first).catch(() => ({ ok: false, at: 0 }));
        if (!answer.ok) {
          write(sseFrame("end", JSON.stringify({ reason: "access" })));
          stop();
          return false;
        }
        checkedAt = answer.at;
        return true;
      };
      const send = (frame: () => string | null) => {
        chain = chain.then(async () => {
          if (stopped || !(await confirm()) || stopped) return;
          const f = frame();
          if (f) write(f);
        });
      };
      // Declared before anything can call stop (subscribe delivers later, never during the call).
      const beat = setInterval(() => send(() => ": keepalive\n\n"), HEARTBEAT_MS);
      // Checked even when nothing is sent, so a removed viewer's stream ends within a period.
      const recheck = setInterval(() => send(() => null), streamCheckMs());
      // Past the cap the socket closes: the client reconnects with its Last-Event-ID.
      const cap = setTimeout(() => stop(), MAX_MS);
      leave = hub.subscribe(
        {
          reader: actor.id,
          state: (view) =>
            send(() => {
              const body = JSON.stringify(versionedBody(req, { ok: true, workspace, ...view }));
              if (body === lastState) return null;
              lastState = body;
              return sseFrame("state", body);
            }),
          live: (line) => send(() => sseFrame("live", JSON.stringify(line), `${line.turn}:${line.seq}`)),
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
