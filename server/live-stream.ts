// The live view as a stream (FOL-659): what GET …/runs/<id>/live/stream sends.
//
// GET …/live?agent= hands out the newest JPEG a step's browser posted, so an
// integrator that wanted it live had to poll. The stream sends each new frame
// once, inline: the store keeps only the newest frame per agent
// (platform/live-view.ts), so a "frame changed, fetch it" event would race the
// next frame and could never name the one it announced. A frame is at most
// LIVE_MAX_FRAME (the egress refuses larger), so inline costs no more than the
// fetch it saves, and the client needs one connection, no second credential
// use and no second rate-limit hit.
//
// The digest covers the JPEG and the browser that captured it, so a reconnect
// can distinguish launches with identical pixels. Closing a call changes only
// its timestamp and ended flag, leaving the digest intact.
//
//   event: frame  id: f~<sessionId-or-agent>~<digest>~<at>
//                 { agent, at, url, engine, browser?, ended, digest, size, jpeg }
//                 jpeg: the frame, base64 (null past LIVE_MAX_FRAME: GET …/live by sessionId, or agent for unbound frames)
//   event: refresh  same id format as frame   { agent, at, digest } — a new capture of the same picture
//   event: end    id: e~<sessionId-or-agent>~<digest>~<at>   { agent, at, url } — that browser closed
//
// A reconnect's Last-Event-ID names one source. Session cursors cannot
// prove generation continuity, so reset their rewind history. There is no history
// to replay — the store holds only the newest frame — so a client that missed
// frames gets the newest one, which is what a live view shows anyway.

import crypto from "node:crypto";
import { getLiveFrame, liveSources, liveMeta, LIVE_MAX_FRAME, type LiveFilter } from "@/platform/live-view";
import type { LiveControlEvent } from "@/platform/live-control-contract";
import { liveAcknowledgement, liveTimes, type LiveRecord } from "@/platform/live-control";

/** An agent's name as the egress writes it (egress-proxy.ts strips anything else). */
export const LIVE_AGENT = /^[A-Za-z0-9._-]{1,64}$/;

/** How often an open stream asks again whether its caller may still read (15 s). */
let accessMs = 15_000;
export const liveAccessMs = () => accessMs;
/** For tests: ask more often (null: the real 15 s). */
export function setLiveAccessMsForTests(ms: number | null): void {
  accessMs = ms ?? 15_000;
}

export type LiveEvent = { event: "frame" | "refresh" | "end" | "suspend"; id: string; data: Record<string, unknown> };

type Kind = "f" | "e";
export interface LiveEventId {
  kind: Kind;
  agent: string;
  digest: string;
  at: string;
}

export const liveEventId = (kind: Kind, agent: string, digest: string, at: string) => `${kind}~${agent}~${digest}~${at}`;

/** A Last-Event-ID this stream wrote; anything else is no resume (the whole current state is sent). */
export function parseLiveEventId(raw: string | null | undefined): LiveEventId | null {
  if (!raw || raw.length > 160) return null;
  const m = raw.match(/^([fe])~([A-Za-z0-9._-]{1,64})~([0-9a-f]{16})~([0-9A-Za-z:.+-]{1,40})$/);
  if (!m) return null;
  return { kind: m[1] as Kind, agent: m[2]!, digest: m[3]!, at: m[4]! };
}

// A controller's frameId and a separately fetched JPEG identify pixels alone.
// The stream cursor also identifies the launch, even with identical pixels.
function digestsOf(jpeg: Buffer, browser: string) {
  const hash = crypto.createHash("sha256").update(jpeg);
  const jpegDigest = hash.copy().digest("hex").slice(0, 16);
  const digest = hash.update(browser).digest("hex").slice(0, 16);
  return { digest, jpegDigest };
}

/** At most this many agents are read in one look; the next look starts where this one stopped. */
export const LIVE_AGENTS_PER_LOOK = 64;

function namesOf(index: Record<string, string>): string[] {
  return Object.keys(index)
    .filter((n) => LIVE_AGENT.test(n) && typeof index[n] === "string")
    .sort();
}

/** Whether the store holds a frame to show for this run (one agent, or any): the frame itself, not only the index,
 *  which outlives an agent's frame while another agent keeps posting. */
export async function liveHeld(tenant: string, runId: string, filter: LiveFilter): Promise<boolean> {
  for (const [name, source] of Object.entries(await liveSources(tenant, runId, filter)))
    if (await getLiveFrame(tenant, source.key, name)) return true;
  return false;
}

/** What was last sent for one agent: a new frame goes out when any of it differs (unknown parts compare as equal). */
type Sent = { jpegDigest?: string; frameId?: string; sessionId?: string; generation?: number; at: string; digest: string; url?: string; ended?: boolean };

/**
 * One viewer's place in a run's live view: `look()` answers what to send
 * since the last look — at most ONE frame per look, so a viewer never holds
 * more than one frame's bytes; the next look (a quarter second later) starts
 * after the agent this one stopped at, so no agent waits behind busier ones.
 * The store is read only for an agent whose time moved (its meta alone for a
 * one-agent stream, the run's index otherwise); a frame is sent when its
 * bytes, its address or its open/closed state differ from the last one sent;
 * an end once per end. An agent whose read fails or whose frame changed under
 * the read is looked at again next time, never marked seen, and `pending`
 * says so: the stream does not call the run's view drained while it is set.
 */
export class LiveFollower {
  private readonly seenAt = new Map<string, string>();
  private readonly sent = new Map<string, Sent>();
  private readonly endedAt = new Map<string, string>();
  private readonly tenant: string;
  private readonly runId: string;
  private readonly agent: string | null;
  private readonly sessionId: string | null;
  private readonly resuming: boolean;
  private next = 0;
  private readonly filter: LiveFilter;
  /** The last look left an agent to read again (a failed read, a frame that changed under it, the per-look limit). */
  pending = false;

  constructor(tenant: string, runId: string, agent: string | null, resume: LiveEventId | null, filter: LiveFilter = { project: "" }) {
    this.tenant = tenant;
    this.runId = runId;
    this.agent = agent;
    this.filter = filter;
    this.sessionId = filter.session ?? null;
    this.resuming = !!resume;
    if (resume && (agent === null || resume.agent === agent || /^[0-9a-f-]{36}$/.test(resume.agent))) {
      // The id identifies the picture and browser. The address is unknown.
      this.sent.set(resume.agent, { digest: resume.digest, at: resume.at, ended: resume.kind === "e" });
      if (resume.kind === "e") {
        this.endedAt.set(resume.agent, resume.at);
        this.seenAt.set(resume.agent, resume.at);
      }
    }
  }

  /** A controller's geometry can arrive after the corresponding JPEG. Emit
   * a metadata-only refresh then, even when the page has stopped moving.
   * Retain no picture bytes, credential or controlId in this follower. */
  bindControl(events: LiveEvent[], r: LiveRecord, actor: string, client: string | null): LiveControlEvent | null {
    const { agent, sessionId, generation, epoch, state, pageEpoch, frameId, viewport, contentRect, holder } = r;
    if ((this.filter.attempt && this.filter.attempt !== r.attempt) || (this.agent && this.agent !== agent) || (this.sessionId && this.sessionId !== sessionId)) return null;
    const last = this.sent.get(sessionId) ?? this.sent.get(agent);
    if (last && !last.ended && last.sessionId === sessionId && last.generation === generation &&
        last.jpegDigest === frameId.split(".")[0] && state !== "closed" && last.frameId !== frameId &&
        (!last.frameId || Number(frameId.split(".")[1]) > Number(last.frameId.split(".")[1]))) {
      let frame = events.find(e => (e.event === "frame" || e.event === "refresh") && e.data.sessionId === sessionId);
      if (!frame) {
        const { at, digest } = last;
        frame = { event: "refresh", id: liveEventId("f", sessionId, digest, at), data: { agent, sessionId, generation, at, digest } };
        events.push(frame);
      }
      Object.assign(frame.data, { pageEpoch, frameId, viewport, contentRect });
      last.frameId = frameId;
    }
    return { agent, sessionId, generation, epoch, state, ...liveTimes(holder), ...liveAcknowledgement(r, actor, client) };
  }

  async look(): Promise<LiveEvent[]> {
    this.pending = false;
    const sources = await liveSources(this.tenant, this.runId, { ...this.filter, agent: this.agent });
    const index = Object.fromEntries(Object.entries(sources).map(([name, s]) => [name, s.at]));
    const names = namesOf(index);
    if (!names.length) return [];
    const start = this.next % names.length;
    const order = [...names.slice(start), ...names.slice(0, start)];
    let read = 0;
    for (let i = 0; i < order.length; i++) {
      const name = order[i]!;
      const at = index[name]!;
      const { key, agent } = sources[name]!;
      if (this.seenAt.get(name) === at) continue;
      if (read++ >= LIVE_AGENTS_PER_LOOK) {
        this.pending = true;
        this.next = names.indexOf(name);
        return [];
      }
      let got: Awaited<ReturnType<typeof getLiveFrame>>;
      let again: Awaited<ReturnType<typeof liveMeta>>;
      try {
        got = await getLiveFrame(this.tenant, key, name);
        again = await liveMeta(this.tenant, key, name);
      } catch {
        this.pending = true;
        continue;
      }
      const scope = again?.session ? { sessionId: again.session, step: again.step, attempt: again.attempt, generation: again.generation, heartbeatAt: again.heartbeatAt } : {};
      const out: LiveEvent[] = [];
      const previous = this.sent.get(name);
      // A sign-in can start and finish between looks. Clear the old rewind
      // history even if the new generation has no picture yet. A reconnect
      // cursor names only the pixels, so its generation is unknown.
      // Last-Event-ID names just one source on a multi-session stream.
      const unknown = this.resuming && !this.seenAt.has(name);
      if (again?.session && (again.suspended || unknown || (previous && previous.generation !== again.generation))) {
        this.sent.delete(name);
        // Resume after this event must still read the current picture.
        const cursor = again.suspended ? again.at : new Date(Date.parse(again.at) - 1).toISOString();
        out.push({ event: "suspend", id: liveEventId("e", name, "0000000000000000", cursor), data: { agent, at: again.at, ...scope } });
      }
      if (again?.session && (again.suspended || again.ended)) {
        this.seenAt.set(name, again.at);
        this.sent.delete(name);
        this.next = names.indexOf(name) + 1;
        if (again.ended) out.push({ event: "end", id: liveEventId("e", name, "0000000000000000", again.at), data: { agent, at: again.at, url: again.url, ...scope } });
        return out;
      }
      if (!got) {
        // Expired: nothing to show until its time moves again.
        this.seenAt.set(name, at);
        if (out.length) return out;
        continue;
      }
      if (!again || again.generation !== got.meta.generation || again.at !== got.meta.at || again.ended !== got.meta.ended || again.url !== got.meta.url) {
        this.pending = true;
        if (out.length) return out;
        continue;
      }
      this.seenAt.set(name, at);
      const sessionId = got.meta.session ?? (this.filter.legacy ? undefined : got.meta.sessionId), generation = got.meta.generation;
      const { frameId, pageEpoch, viewport, contentRect } = got.meta;
      const identity = sessionId ? { sessionId, generation, ...(frameId && { frameId, pageEpoch, viewport, contentRect }) } : {};
      const { digest, jpegDigest } = digestsOf(got.jpeg, JSON.stringify(got.meta.browser ?? got.meta.engine));
      const last = this.sent.get(name);
      const fresh =
        !last ||
        last.digest !== digest ||
        (last.url !== undefined && (last.sessionId !== sessionId || last.generation !== generation)) ||
        // Resume ids omit the URL. A later capture may show the same pixels at a new address.
        (last.url === undefined && last.at !== got.meta.at && !got.meta.ended) ||
        (last.url !== undefined && last.url !== got.meta.url) ||
        (last.ended !== undefined && last.ended && !got.meta.ended);
      this.sent.set(name, { ...identity, digest, jpegDigest, at: got.meta.at, url: got.meta.url, ended: got.meta.ended,
        ...(!fresh && last.at === got.meta.at && { frameId: last.frameId }) });
      if (fresh) {
        const inline = got.jpeg.length <= LIVE_MAX_FRAME;
        out.push({
          event: "frame",
          id: liveEventId("f", name, digest, got.meta.at),
          data: {
            agent, ...scope, ...identity,
            at: got.meta.at,
            url: got.meta.url,
            engine: got.meta.engine,
            ...(got.meta.browser ? { browser: got.meta.browser } : {}),
            ended: got.meta.ended,
            digest,
            ...(!inline && { jpegDigest }),
            size: got.jpeg.length,
            jpeg: inline ? got.jpeg.toString("base64") : null,
          },
        });
      } else if (!got.meta.ended && got.meta.at !== last.at) {
        out.push({ event: "refresh", id: liveEventId("f", name, digest, got.meta.at), data: { agent, ...scope, ...identity, at: got.meta.at, digest } });
      }
      if (got.meta.ended && this.endedAt.get(name) !== got.meta.at) {
        this.endedAt.set(name, got.meta.at);
        out.push({ event: "end", id: liveEventId("e", name, digest, got.meta.at), data: { ...identity, agent, at: got.meta.at, url: got.meta.url } });
      }
      if (out.length) {
        this.next = names.indexOf(name) + 1;
        // Others may still be waiting: the stream looks again at once rather than calling the view drained.
        this.pending = this.pending || i < order.length - 1;
        return out;
      }
    }
    return [];
  }
}
