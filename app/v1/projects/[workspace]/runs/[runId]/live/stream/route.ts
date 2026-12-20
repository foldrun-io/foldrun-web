// The live view, streamed (FOL-659): each new frame of a step's browser as it
// arrives, so an integrator shows the browser live without polling
// GET …/live?agent=. Server-sent events; what each event carries, and why the
// frame rides inline, is in server/live-stream.ts.
//
//   GET …/live/stream             every agent of the run that streams a browser
//   GET …/live/stream?agent=<a>   one agent's
//
//   event: control — state changes and, for the bound holder, input acknowledgements
//   event: frame  — a new frame (the JPEG inline, base64), with the page's address
//   event: end    — that agent's browser closed (another call may open it again)
//   event: done   — the stream is over, do not reconnect: { status } when the
//                   run ended, { reason: "access" } when the caller may no
//                   longer read it, { reason: "gone" } when the run was deleted
//   : keepalive   — every 15 s; after 30 minutes the stream closes and a
//                   client reconnects with its Last-Event-ID
//
// The same caller, scope and shared-turn rule as GET …/live; the rate limit is
// the proxy's, one read per connection. While open, the caller is asked again
// every 15 s (a revoked key, a removed member or a narrowed scope ends it). A
// run that is over with nothing held answers 204, as GET …/live?agent= does.
// The store is read once per look (an index of agents and times), the frame
// only when that agent's time moved; a reader that is not keeping up is sent
// the newest frame when it is, never a queue of old ones, and one look sends
// at most one frame.

import { NextRequest, NextResponse } from "next/server";
import { sharedRunRefusal } from "@/server/shared-agent";
import { cliLoginPerson, callerStill, errorResponse, refuseWith, requireCaller } from "@/server/api";
import { readRun, runFilePath, runStamp } from "@/lib/store";
import { isRunTerminal, sseFrame } from "@/components/live-run-model";
import { liveId, clientId, liveControls, takeoverEnabled } from "@/platform/live-control";
import { controlSessions } from "@/platform/live-control-door";
import { LIVE_AGENT, LiveFollower, liveAccessMs, liveHeld, parseLiveEventId } from "@/server/live-stream";

export const dynamic = "force-dynamic";

/** The look after a change; it doubles while nothing moves, up to IDLE_MS. The tool sends at most three frames a second. */
const FAST_MS = 250;
const IDLE_MS = 1_000;
/** How often the run's own record is looked at (its stamp first) for its end. */
const RUN_CHECK_MS = 5_000;
const RUN_READ_MS = 30_000;
const HEARTBEAT_MS = 15_000;
const MAX_MS = 30 * 60_000;

export async function GET(req: NextRequest, ctx: { params: Promise<{ workspace: string; runId: string }> }) {
  let tenant: string;
  let actorId: string;
  let workspace: string;
  let runId: string;
  let status: string;
  /** Whether the run is a shared-agent turn: all the recheck needs of the opening read, not the whole record. */
  let shared0: { context?: { shared?: true } };
  /** When the caller was last confirmed: the first check is the request's own. */
  let authAt = 0;
  try {
    ({ workspace, runId } = await ctx.params);
    let actor;
    ({ tenant, actor } = await requireCaller(req));
    actorId = actor.kind === "user" ? actor.id :
      req.nextUrl.searchParams.has("clientId") ? (await cliLoginPerson(tenant, actor))?.id ?? "" : "";
    authAt = Date.now();
    try {
      runFilePath(tenant, workspace, runId);
    } catch {
      return refuseWith("Run not found. Check the Project and runId.", 404);
    }
    const run0 = readRun(tenant, workspace, runId);
    if (!run0) return refuseWith("Run not found. Check the Project and runId.", 404);
    const shared = await sharedRunRefusal(req, run0, { actor });
    if (shared) return shared;
    status = run0.status;
    shared0 = run0.context?.shared === true ? { context: { shared: true } } : {};
  } catch (err) {
    return errorResponse(err);
  }
  const q = req.nextUrl.searchParams;
  const agent = q.get("agent"), sessionId = q.get("sessionId"), client = q.get("clientId");
  if (q.has("session") || (sessionId !== null && !liveId(sessionId)) || (client !== null && !clientId(client)))
    return refuseWith("Use a valid sessionId and a 16–128 character clientId.", 400);
  if (agent !== null && !LIVE_AGENT.test(agent)) return refuseWith("agent: a name of letters, digits, '.', '_' or '-' (at most 64)", 400);
  const filter = { project: workspace, agent, session: sessionId, attempt: q.get("attempt"), legacy: q.get("legacy") === "1" };
  // Nothing live and nothing held: as GET …/live?agent= answers.
  try {
    if (isRunTerminal(status as never) && !(await liveHeld(tenant, runId, filter))) {
      return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
  } catch (err) {
    return errorResponse(err);
  }

  const follower = new LiveFollower(tenant, runId, agent, parseLiveEventId(req.headers.get("last-event-id")), filter);
  const states = new Map<string, string>();
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        clearInterval(beat);
        clearInterval(recheck);
        clearTimeout(cap);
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
      const done = (data: Record<string, unknown>) => {
        write(sseFrame("done", JSON.stringify(data)));
        stop();
      };

      const lapsed = () => Date.now() - accessOkAt > 2 * liveAccessMs();
      let wait = FAST_MS;
      // The run's end: its stamp is checked every RUN_CHECK_MS and the record read when it moved, and at least every
      // RUN_READ_MS whatever the stamp says (a stamp read before the first look must not hide an end already written).
      let lastRunCheck = 0;
      let lastRunRead = 0;
      let lastStamp = "";
      let ending = isRunTerminal(status as never);
      const runOver = (): string | null => {
        if (Date.now() - lastRunCheck < RUN_CHECK_MS) return null;
        lastRunCheck = Date.now();
        const stamp = runStamp(tenant, workspace, runId) ?? "";
        if (stamp && stamp === lastStamp && Date.now() - lastRunRead < RUN_READ_MS) return null;
        const run = readRun(tenant, workspace, runId);
        if (!run) return null; // gone for a moment (a rename in flight), or deleted: the access check ends that
        lastStamp = stamp;
        lastRunRead = Date.now();
        return isRunTerminal(run.status) ? run.status : null;
      };

      const loop = async () => {
        if (stopped) return;
        try {
          if (lapsed()) return stop();
          if (!ending) {
            const over = runOver();
            if (over) {
              ending = true;
              status = over;
            }
          }
          // A reader that has not taken the last frame yet: look again soon, and send the newest then. The same
          // holds while ending: what is held goes out one frame per look, then `done`.
          const room = controller.desiredSize === null || controller.desiredSize > 0;
          if (room) {
            const events = await follower.look();
            if (stopped) return;
            // Checked again here, after the read and before any picture goes out: a slow read does not outlive access.
            if (events.length && lapsed()) return stop();
            if (takeoverEnabled()) {
              const base = { tenant, project: workspace, runId };
              for (const id of sessionId ? [sessionId] : await controlSessions(base).catch(() => [])) {
                const r = await liveControls.read({ ...base, sessionId: id }).catch(() => null);
                if (!r || lapsed() || stopped) continue;
                const event = follower.bindControl(events, r, actorId, client);
                if (!event) continue;
                const data = JSON.stringify(event);
                if (states.get(id) !== data) {
                  states.set(id, data);
                  write(sseFrame("control", data));
                }
              }
            }
            if (lapsed()) return stop();
            for (const e of events) write(sseFrame(e.event, JSON.stringify(e.data), e.id));
            if (ending && !events.length && !follower.pending) return done({ status });
            wait = events.length ? FAST_MS : Math.min(wait * 2, IDLE_MS);
          } else wait = FAST_MS;
        } catch {
          // The store did not answer this look: the next one asks again.
          wait = IDLE_MS;
        }
        if (!stopped) timer = setTimeout(() => void loop(), wait);
      };

      const beat = setInterval(() => write(": keepalive\n\n"), HEARTBEAT_MS);
      // Past the cap the socket closes without `done`, whatever the store is doing: the client reconnects with its
      // Last-Event-ID.
      const cap = setTimeout(stop, MAX_MS);
      // The caller as it is now: its credential, its scope, and for a shared turn its role; one check at a time.
      // Access not confirmed within two periods of its last yes (the check is slow or failing): nothing more is sent.
      let accessOkAt = authAt;
      let checking = false;
      let missing = 0;
      const recheck = setInterval(() => {
        if (checking) return;
        checking = true;
        const asked = Date.now();
        void (async () => {
          try {
            const actor = await callerStill(req, tenant);
            if (!actor) return done({ reason: "access" });
            // Twice missing in a row is a deleted run (once may be a rename in flight); its shared-ness is the opening read's.
            missing = runStamp(tenant, workspace, runId) === null ? missing + 1 : 0;
            if (missing >= 2) return done({ reason: "gone" });
            if ((await sharedRunRefusal(req, shared0, { actor })) !== null) return done({ reason: "access" });
            accessOkAt = asked;
          } catch {
            // Could not ask (the store is down): end without `done`, and the reconnect is asked afresh.
            stop();
          } finally {
            checking = false;
          }
        })();
      }, liveAccessMs());
      if (req.signal.aborted) stop();
      req.signal.addEventListener("abort", stop);
      void loop();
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
