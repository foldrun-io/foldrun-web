"use client";

// The step's browser, as a small theater: a browser-shaped frame with the
// address the page is on, a stage that shows it live while the step runs
// (with the last minute kept to rewind), and a filmstrip of what the step
// recorded — each call's video and each screenshot — to play in the same
// stage afterwards. One place to watch a browser agent, during and after.

import { $t } from "@/i18n";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Button } from "@foldrun/ui/react/button";
import { Checkbox } from "@foldrun/ui/react/choice";
import { Textarea } from "@foldrun/ui/react/input";
import { LIVE_KEY } from "@/platform/live-control-contract";
import { liveClient, type Change, type Control, type Input, type LivePage } from "./live-control-client";
import { controlState, framePoint, pageOf, releaseKeys, browserLabel, browseStatus, REWIND_FRAMES, frameAge, liveFrameOf, mediaFiles, mediaKind, recordingLabel } from "@/components/run-browser-model";
import { useViewerTime } from "@/components/viewer-time";
import { Slider } from "@foldrun/ui/react/slider";
import { Tooltip } from "@foldrun/ui/react/tooltip";

interface Frame {
  session?: string;
  heartbeatAt?: string;
  page?: LivePage;
  src: string;
  url: string;
  at: string;
  ended: boolean;
  engine: string;
  version?: string;
  fallbackReason?: string;
  digest: string;
}
type File = { agent: string; path: string };
type Shown = { kind: "live" } | { kind: "file"; file: File };

const hostOf = (u: string) => {
  try { return new URL(u).host; } catch { return u; }
};
/** When a recording started, in the zone the viewer chose. */
function RecTime({ at }: { at: Date }) {
  const text = useViewerTime(at.toISOString(), { hour: "numeric", minute: "2-digit", second: "2-digit" });
  return text ? <span className="block text-[9px] tabular-nums text-fg-subtle">{text}</span> : null;
}

/** Frames of the step's browser while it runs: newest last, a minute kept.
 *  While the step runs they are pushed by GET …/live/stream (FOL-659), not
 *  polled: each new frame arrives inline once, an `end` marks the browser
 *  closed, `done` the run over; the browser's EventSource reconnects by itself
 *  with its Last-Event-ID. A step that is not running reads its last frame
 *  once (GET …/live?agent=) and keeps nothing open. */
function useLiveFrames(workspace: string, runId: string, agent: string, active: boolean, attempt?: string, selected?: string) {
  const [all, setFrames] = useState<Frame[]>([]);
  const [rewind, setRewind] = useState<number | null>(null); // index into frames, null = newest
  const [ready, setReady] = useState(() => new Set<string | undefined>());
  const [change, setChange] = useState(0);
  const [binding] = useState(() => globalThis.crypto.randomUUID?.());
  const kept = useRef<Frame[]>([]);
  const preferred = useRef<string | undefined>(undefined);
  const base = `/v1/projects/${encodeURIComponent(workspace)}/runs/${encodeURIComponent(runId)}/live`;
  useEffect(() => {
    const query = new URLSearchParams({ agent, ...(selected ? { sessionId: selected } : {}), ...(attempt ? { attempt } : {}) });
    if (attempt && !selected) query.set("legacy", "1");
    let stopped = false;
    const connection = (session: string | undefined, connected: boolean) => setReady(previous => {
      if (previous.has(session) === connected) return previous;
      const next = new Set(previous);
      if (connected) next.add(session);
      else next.delete(session);
      return next;
    });
    const keep = (next: Frame[]) => {
      // Keep an ended legacy picture as history unless explicitly picked.
      if (next.length && !next[0].session && preferred.current !== "" && next.findLast(f => !f.session)?.ended) {
        const live = next.findIndex(f => f.session && !f.ended);
        if (live > 0) next.push(...next.splice(0, live));
      }
      preferred.current ??= next[0]?.session;
      if (next[0]?.session !== kept.current[0]?.session) setRewind(null);
      kept.current = next;
      setFrames(next);
    };
    const clear = (session?: string) => {
      if (session === undefined) { preferred.current = undefined; setReady(new Set()); }
      else connection(session, false);
      if (session === undefined || kept.current[0]?.session === session) setRewind(null);
      keep(kept.current.filter(f => {
        if (session !== undefined && f.session !== session) return true;
        URL.revokeObjectURL(f.src);
        return false;
      }));
    };
    if (active && (selected || kept.current.some(f => f.session))) clear();
    /** A frame unless it is the one shown already: the same picture, address and state. */
    const add = (f: Omit<Frame, "src">, bytes: Blob) => {
      // Keep each session contiguous. The first group is the selected
      // browser until explicitly switched, suspended or ended.
      const next = kept.current.slice();
      const i = next.findLastIndex(item => item.session === f.session);
      const last = next[i];
      // The same picture: by its bytes on the stream, by its time when the one read follows the stream.
      if (last && (last.digest === f.digest || last.at === f.at) && last.url === f.url && last.ended === f.ended &&
          last.engine === f.engine && last.version === f.version && last.fallbackReason === f.fallbackReason) {
        // A static page is still sending frames. Refresh its age without
        // adding duplicate images to the rewind buffer.
        // A one-off fetch only has a timestamp. Keep the stream digest
        // whichever arrives first, so later refresh events match.
        const digest = active ? f.digest : last.digest;
        next[i] = { ...last, ...f, digest };
        keep(next);
        return;
      }
      // A reconnect suspends each session before replaying it in server order.
      const insert = i >= 0 ? i + 1 : f.session && f.session === preferred.current ? 0 : next.length;
      next.splice(insert, 0, { ...f, src: URL.createObjectURL(bytes) });
      if (i >= REWIND_FRAMES - 1 && next[i + 1 - REWIND_FRAMES].session === f.session)
        URL.revokeObjectURL(next.splice(i + 1 - REWIND_FRAMES, 1)[0].src);
      keep(next);
    };
    if (!active) {
      void (async () => {
        try {
          const r = await fetch(`${base}?${query}`, { cache: "no-store" });
          if (r.status !== 200 || stopped) return;
          const blob = await r.blob();
          if (stopped) return;
          let url = r.headers.get("x-live-url") ?? "";
          try { url = decodeURIComponent(url); } catch { /* as sent */ }
          const at = r.headers.get("x-live-at") ?? "";
          add({ url, at, session: r.headers.get("X-Foldrun-Live-Session") ?? undefined, ended: r.headers.get("x-live-ended") === "1", engine: r.headers.get("x-live-engine") ?? "",
            version: r.headers.get("x-live-version") ?? undefined, fallbackReason: r.headers.get("x-live-fallback-reason") ?? undefined, digest: `at:${at}` }, blob);
        } catch {
          // nothing to show
        }
      })();
      return () => { stopped = true; };
    }
    if (binding) query.set("clientId", binding);
    const source = new EventSource(`${base}/stream?${query}`);
    source.addEventListener("error", () => { setReady(new Set()); setChange(n => n + 1); });
    source.addEventListener("control", e => {
      try {
        const { sessionId } = JSON.parse(e.data);
        if (sessionId === kept.current[0]?.session) setChange(n => n + 1);
      } catch { setReady(new Set()); }
    });
    source.addEventListener("suspend", (e) => {
      try {
        const { sessionId: session } = JSON.parse((e as MessageEvent<string>).data);
        if (typeof session === "string") clear(session);
      } catch { /* malformed event */ }
    });
    source.addEventListener("frame", (e) => {
      const { data } = e as MessageEvent<string>;
      const f = liveFrameOf(data);
      if (!f) {
        try {
          connection(JSON.parse(data).sessionId, false);
        } catch { setReady(new Set()); }
        return;
      }
      connection(f.session, !f.ended);
      const { bytes, ...rest } = f;
      add(rest, new Blob([bytes], { type: "image/jpeg" }));
    });
    const updateLast = (e: Event) => {
      try {
        const meta = JSON.parse((e as MessageEvent<string>).data);
        const { at, digest, sessionId: session, heartbeatAt } = meta;
        if (e.type === "end" && typeof at === "string" && preferred.current === (session ?? "")) preferred.current = undefined;
        const i = kept.current.findLastIndex(f => f.session === session);
        const last = kept.current[i];
        if (!last || last.ended) return;
        const ended = e.type === "end";
        if (typeof at !== "string" || (!ended && digest !== last.digest)) return;
        if (ended && session) return clear(session);
        connection(session, !ended);
        // A hosted end dates the transition, not a new capture.
        const next = kept.current.slice();
        next[i] = { ...last, ended, at: ended && session ? last.at : at, heartbeatAt: heartbeatAt ?? last.heartbeatAt, page: pageOf(meta) };
        keep(next);
      } catch { /* malformed event */ }
    };
    source.addEventListener("refresh", updateLast);
    source.addEventListener("end", updateLast);
    // The run is over (or this page may no longer read it): nothing more comes, and no reconnect.
    source.addEventListener("done", () => { setReady(new Set()); source.close(); });
    return () => { stopped = true; source.close(); };
  }, [base, agent, active, attempt, selected, binding]);
  useEffect(() => () => kept.current.forEach((f) => URL.revokeObjectURL(f.src)), []);
  const select = (session?: string) => {
    preferred.current = session ?? "";
    setRewind(null);
    const next = [...kept.current.filter(f => f.session === session), ...kept.current.filter(f => f.session !== session)];
    kept.current = next;
    setFrames(next);
  };
  const sessions = [...new Set(all.map(f => f.session))];
  const frames = all.filter(f => f.session === sessions[0]);
  const connected = ready.has(sessions[0]);
  return { frames, sessions, select, rewind, setRewind, connected, change, base, binding };
}

export function BrowserTheater({
  needsYou,
  workspace,
  runId,
  agent,
  active,
  mayControl,
  step,
  now,
  files,
  hrefOf,
}: {
  needsYou?: import("@/lib/store").BrowserAsk & { question: string };
  workspace: string;
  runId: string;
  agent: string;
  active: boolean;
  mayControl?: boolean;
  step: Parameters<typeof browseStatus>[0] & { attemptId?: string | null };
  now: number;
  files: File[];
  hrefOf: (f: File) => string;
}) {
  const { frames, sessions, select, rewind, setRewind, connected, change, base, binding } = useLiveFrames(workspace, runId, agent, active, step.attemptId ?? undefined, needsYou?.sessionId);
  const media = useMemo(() => mediaFiles(files), [files]);
  // Newest recording last: by the time in its name, else as listed.
  const videos = media
    .filter((f) => mediaKind(f.path) === "video")
    .map((f, i) => ({ f, t: recordingLabel(f.path).at?.getTime() ?? -1, i }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.f);
  const [shown, setShown] = useState<Shown | null>(null);
  const [theater, setTheater] = useState(false);
  // The run clock stops on completion, but the last picture keeps aging.
  const [lastNow, setLastNow] = useState(() => Date.now());
  const hasLast = !active && frames.length > 0;
  useEffect(() => {
    if (!hasLast) return;
    const id = setInterval(() => setLastNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasLast]);

  useEffect(() => {
    if (!theater) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setTheater(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [theater]);

  const latest = frames[frames.length - 1] ?? null;
  const status = browseStatus(step, active, now, latest?.at, latest?.heartbeatAt);
  const page = active && !latest?.ended && (!needsYou || (latest?.page?.sessionId === needsYou.sessionId &&
    latest.page.generation === needsYou.generation)) ? latest?.page : undefined;
  const sessionId = page?.sessionId, generation = page?.generation;
  const client = useMemo(() => binding && sessionId && generation != null ? liveClient(workspace, runId, sessionId, generation, binding) : null, [workspace, runId, sessionId, generation, binding]);
  const stale = page ? status.stale || !connected || !(Math.abs(now - Date.parse(latest!.at)) <= 20_000) : status.stale && !latest?.ended;
  const live = !!latest && !latest.ended && (page ? !stale && (status.live || !status.text) : status.live);
  // What the stage shows unless someone picked a tile: live while it is
  // live, else the latest recording, else the last frame seen.
  const current: Shown | null = needsYou && latest ? { kind: "live" } : shown ?? (live || stale ? { kind: "live" } : videos[0] ? { kind: "file", file: videos[videos.length - 1] } : latest ? { kind: "live" } : media[0] ? { kind: "file", file: media[0] } : null);
  const pick = useCallback((s: Shown) => { setShown(s); setRewind(null); }, [setRewind]);
  const frame = current?.kind === "live" ? (rewind !== null ? frames[rewind] : latest) : null;
  const engine = current?.kind === "file" ? "" : browserLabel(step, frame);
  const note = (needsYou || status.text || engine) && <div className="mb-2 text-sm font-medium tabular-nums">
    {needsYou && <p>{$t("workspace.live-run.browserWait")}</p>}{status.text}
    {engine && <div className="text-xs"><bdi>{engine}</bdi></div>}
  </div>;
  if (!current) return note ?? null;

  const address = current.kind === "live" ? frame?.url ?? "" : current.file.path;
  const file = current.kind === "file" ? current.file : null;
  const behind = rewind !== null && latest && frames[rewind] ? Math.round((new Date(latest.at).getTime() - new Date(frames[rewind].at).getTime()) / 1000) : 0;

  const stage = (
    <div className={`palette-fixed relative w-full overflow-hidden bg-neutral-950 ${theater ? "h-full" : "aspect-[16/10]"}`}>
      {frame && (
        // eslint-disable-next-line @next/next/no-img-element -- a blob of a live frame
        <img src={frame.src} alt={$t("components.run-browser.whatSBrowserShows", { agent: String(agent) })} className="absolute inset-0 h-full w-full object-contain" />
      )}
      {file && mediaKind(file.path) === "video" && (
        <video key={file.path} controls autoPlay={!!shown} playsInline preload="metadata" src={hrefOf(file)} className="absolute inset-0 h-full w-full object-contain" />
      )}
      {file && mediaKind(file.path) === "image" && (
        // eslint-disable-next-line @next/next/no-img-element -- an archived screenshot, served as itself
        <img src={hrefOf(file)} alt={file.path} className="absolute inset-0 h-full w-full object-contain" />
      )}
      {current.kind === "live" && frame && (
        <div className="pointer-events-none absolute start-3 top-3 flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider shadow ${live && rewind === null ? "bg-red-600 text-white" : "bg-black/70 text-gray-200"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${live && rewind === null ? "animate-pulse bg-surface" : "bg-gray-400"}`} />
            {rewind !== null ? $t("components.run-browser.sBehind", { behind: String(behind) }) : stale ? $t("components.run-browser.stale") : live ? $t("values.linkState.live") : $t("components.run-browser.lastSeen")}
          </span>
          <span className="rounded-full bg-black/60 px-2 py-0.5 text-[10px] tabular-nums text-gray-200">{frameAge(frame.at, active ? now : Math.max(now, lastNow))}</span>
        </div>
      )}
    </div>
  );

  const tiles = (
    <div className="flex gap-2 overflow-x-auto px-3 py-2.5">
      {latest && (
        <Tooltip label={live ? $t("components.run-browser.watchLive") : $t("components.run-browser.theLastFrameSeen")}>
        <button
          type="button"
          onClick={() => pick({ kind: "live" })}
          className={`group relative h-20 w-36 shrink-0 overflow-hidden rounded-md border ${current.kind === "live" ? "border-red-500 ring-2 ring-red-500/30" : "border-gray-700 hover:border-gray-500"}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- live frame thumbnail */}
          <img src={latest.src} alt="" className="h-full w-full object-cover object-top opacity-80 group-hover:opacity-100" />
          <span className={`absolute bottom-1 start-1 rounded px-1 text-[9px] font-semibold uppercase ${live ? "bg-red-600 text-white" : "bg-black/70 text-gray-200"}`}>{stale ? $t("components.run-browser.stale") : live ? $t("values.linkState.live") : $t("values.linkState.last")}</span>
        </button>
        </Tooltip>
      )}
      {media.map((f) => {
        const isVideo = mediaKind(f.path) === "video";
        const label = isVideo ? recordingLabel(f.path) : null;
        const on = current.kind === "file" && current.file.path === f.path && current.file.agent === f.agent;
        return (
          <Tooltip key={`${f.agent}/${f.path}`} label={f.path}>
          <button
            type="button"
            onClick={() => pick({ kind: "file", file: f })}
            className={`group relative h-20 w-36 shrink-0 overflow-hidden rounded-md border bg-neutral-900 ${on ? "border-sky-400 ring-2 ring-sky-400/30" : "border-gray-700 hover:border-gray-500"}`}
          >
            {isVideo ? (
              <video src={`${hrefOf(f)}#t=0.5`} muted preload="metadata" playsInline className="pointer-events-none h-full w-full object-cover object-top opacity-80 group-hover:opacity-100" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- archived screenshot thumbnail
              <img src={hrefOf(f)} alt="" loading="lazy" className="h-full w-full object-cover object-top opacity-80 group-hover:opacity-100" />
            )}
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-1.5 pb-1 pt-4 text-start leading-tight">
              <span className="block truncate text-[10px] font-medium text-gray-100">{isVideo ? `▶ ${label!.site}` : `▣ ${f.path.split("/").pop()}`}</span>
              {isVideo && label!.at && <RecTime at={label!.at} />}
            </span>
          </button>
          </Tooltip>
        );
      })}
    </div>
  );

  const browsers = sessions.length > 1 && !needsYou && <div className="flex flex-wrap gap-2 px-3 py-2">
    {sessions.map((session, i) => <Button key={session ?? ""} disabled={i === 0}
      onClick={() => { select(session); pick({ kind: "live" }); }}>
      {$t("components.run-browser.session", { id: session ?? agent })}
    </Button>)}
  </div>;

  const body = (
    <div className={`palette-fixed overflow-hidden border border-gray-800 bg-neutral-900 shadow-sm ${theater ? "flex h-full flex-col rounded-lg" : "mb-3 rounded-lg"}`}>
      {note && <div className="px-3 pt-2 text-gray-100">{note}</div>}
      {/* The window: traffic lights, the address, what is known about it. */}
      <div className="flex items-center gap-2 border-b border-gray-800 bg-neutral-800 px-3 py-2">
        <span className="flex gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        </span>
        <Tooltip label={address}>
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md bg-neutral-900 px-2.5 py-1 font-mono text-[11px] text-gray-300">
          <span className="text-fg-muted">{address.startsWith("https://") ? "🔒" : current.kind === "file" ? "▶" : "○"}</span>
          <span className="truncate">{current.kind === "live" ? address : `${agent} · ${address}`}</span>
          {current.kind === "live" && address && <span className="ms-auto hidden shrink-0 text-fg-muted sm:inline">{hostOf(address)}</span>}
        </div>
        </Tooltip>
        {videos.length > 0 && (
          <Tooltip label={$t("components.run-browser.recordingsOfThisStep")}>
            <span className="rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] font-medium text-gray-200">{$t("components.run-browser.rec", { length: String(videos.length) })}</span>
          </Tooltip>
        )}
        <Tooltip label={theater ? $t("components.run-browser.closeEsc") : $t("components.run-browser.watchFullScreen")}>
          <button type="button" onClick={() => setTheater((t) => !t)} className="rounded px-1.5 py-0.5 text-[11px] text-gray-300 hover:bg-neutral-700 hover:text-white">
            {theater ? $t("components.run-browser.close") : $t("components.run-browser.theater")}
          </button>
        </Tooltip>
        {file && (
          <Tooltip label={$t("components.run-browser.openTheFileOnItsOwn")}>
            <a href={hrefOf(file)} target="_blank" rel="noreferrer" aria-label={$t("components.run-browser.openTheFileOnItsOwn")} className="rounded px-1.5 py-0.5 text-[11px] text-gray-300 hover:bg-neutral-700 hover:text-white">↗</a>
          </Tooltip>
        )}
      </div>
      {page && mayControl && client ? (
        <LiveControls browsers={browsers} question={needsYou?.question} key={JSON.stringify([base, sessionId, generation])} {...{ client, page, now, theater, connected, change }}
          url={latest.url} current={live && current.kind === "live" && rewind === null && now - Date.parse(latest.at) <= 3000}>{stage}</LiveControls>
      ) : <>{browsers}<div className={theater ? "min-h-0 flex-1" : ""}>{stage}</div></>}
      {/* Rewind: the minute of frames this page has seen, while live. */}
      {current.kind === "live" && frames.length > 1 && (
        <div className="flex items-center gap-3 border-t border-gray-800 px-3 py-2 text-[11px] text-fg-subtle">
          <span className="shrink-0">{$t("components.run-browser.rewind")}</span>
          <Slider
            min={0}
            max={frames.length - 1}
            value={rewind ?? frames.length - 1}
            onValueChange={(v) => setRewind(v === frames.length - 1 ? null : v)}
            tone="danger"
            className="flex-1"
            aria-label={$t("components.run-browser.rewindTheLiveView")}
          />
          <span className="w-24 shrink-0 text-end tabular-nums">{rewind === null ? $t("components.run-browser.frames", { count: frames.length }) : $t("components.run-browser.sBehind", { behind: String(behind) })}</span>
          {rewind !== null && (
            <button type="button" onClick={() => setRewind(null)} className="shrink-0 rounded bg-red-600 px-2 py-0.5 font-medium text-white hover:bg-red-500">
              {live ? $t("components.run-browser.backToLive") : $t("components.run-browser.latest")}
            </button>
          )}
        </div>
      )}
      {media.length > 0 && <div className="border-t border-gray-800">{tiles}</div>}
    </div>
  );

  if (theater) {
    return (
      <>
        <div className="mb-3 flex aspect-[16/10] items-center justify-center rounded-lg border border-dashed border-line-strong text-xs text-fg-subtle">{$t("components.run-browser.showingInTheaterEscToBring")}</div>
        <div className="fixed inset-0 z-50 bg-black/85 p-4 backdrop-blur-sm md:p-8" onClick={(e) => { if (e.target === e.currentTarget) setTheater(false); }}>
          {body}
        </div>
      </>
    );
  }
  return body;
}

function LiveControls({ browsers, question, client, page, now, connected, change, current, theater, url, children }: {
  browsers: React.ReactNode; question?: string; client: ReturnType<typeof liveClient>; page: LivePage; now: number; connected: boolean; change: number; current: boolean;
  theater: boolean; url: string; children: React.ReactNode;
}) {
  const [status, setStatus] = useState<Control>();
  const [consent, setConsent] = useState("");
  const [answerError, setAnswerError] = useState("");
  const [blocked, setBlocked] = useState("");
  const lastFrame = useRef(page.frameId);
  useEffect(() => { lastFrame.current = page.frameId; }, [page.frameId]);
  const [pending, setPending] = useState(false);
  const reads = useRef<{ id: number; active: boolean; timer?: ReturnType<typeof setTimeout> }>({ id: 0, active: false });
  const read = useCallback(function refresh(operation?: Change, c?: Control, delay = 1000) {
    const request = reads.current;
    if (!request.active) return Promise.resolve();
    clearTimeout(request.timer);
    const id = ++request.id;
    const result = operation && c ? client.change(c, operation).catch(error => {
      if ([400, 401, 403, 404, 413, 429].includes(error?.status)) throw error;
      return client.status();
    }) : client.status();
    return result.then(next => {
      if (id === request.id) setStatus(next);
    }, error => {
      if (id !== request.id) return;
      setStatus(undefined);
      if ([400, 401, 403, 404, 413].includes(error?.status)) return;
      // Only retry status. A failed mutation may already have taken effect.
      request.timer = setTimeout(() => void refresh(undefined, undefined, Math.min(delay * 2, 10000)), Math.max(delay, error?.retryAfterMs || 0));
    });
  }, [client]);
  useEffect(() => {
    const request = reads.current;
    request.active = connected;
    if (connected) void read();
    else setStatus(undefined);
    return () => { request.active = false; request.id++; clearTimeout(request.timer); };
  }, [read, connected, change]);
  // Watching an idle page spends none of its quoted allowance.
  const seconds = !connected || !status ? 0 : status.deadlineAt
    ? Math.min(status.remainingSec, Math.ceil((Date.parse(status.deadlineAt) - now) / 1000)) : status.remainingSec;
  const state = controlState(status, current && blocked !== page.frameId && !pending && (!status?.expiresAt || Date.parse(status.expiresAt) > now), seconds);
  const held = state === "driving" || state === "paused";
  const renewMs = status?.renewMs ?? 5000;
  const renew = useEffectEvent(() => { if (!pending) void read({ action: "renew" }, status); });
  useEffect(() => {
    if (!held || !connected) return;
    const timer = setInterval(renew, renewMs);
    return () => clearInterval(timer);
  }, [connected, held, renewMs]);
  const origin = URL.canParse(url) && /^https?:\/\//i.test(url) ? new URL(url).origin : "";
  const quote = JSON.stringify([origin, page.pageEpoch, status?.epoch, status?.creditsPerSec, status?.maxAdditionalCredits]);
  function act(operation: Change) {
    setConsent(""); setPending(true);
    setAnswerError("");
    if (status && operation.action === "release" && operation.mode === "handback") {
      void client.change(status, operation).then(async next => {
        if (next.state !== "idle" || next.epoch !== status.epoch + 1) throw Error();
        if (question) await client.handback(question);
      }).catch(err => {
        switch (err?.reason) {
          case "busy": return setAnswerError($t("components.run-browser.busy"));
          case "stale": case "expired": case "not_holder": case "disabled":
            return setAnswerError($t("components.run-browser.controlEnded"));
          case "gap": case "outcome_unknown": return setAnswerError($t("components.run-browser.unknown"));
          default: setAnswerError($t("components.run-browser.handbackFailed"));
        }
      })
        .finally(() => { setPending(false); void read(); });
    } else void read(operation, status).finally(() => setPending(false));
  }
  return <>
    {!pending && !status?.mine && browsers}
    {answerError && <p role="alert">{answerError}</p>}
    {status && state !== "off" && (held || origin) && (
      <div className="flex flex-wrap items-center gap-2 bg-surface px-3 py-2 text-xs text-fg">
        <bdi dir="ltr" className="break-all font-mono">{origin}</bdi>
        <span role="status">{held ? $t("components.run-browser.mine") : state === "other" ? $t("components.run-browser.other") : state === "busy" ? $t("components.run-browser.busy") : null}</span>
        {(held || state === "idle") && <span className="tabular-nums">{$t("components.run-browser.cost", { rate: status.creditsPerSec * 3600, seconds, max: status.maxAdditionalCredits })}</span>}
        {held ? <>
          <Button disabled={pending || blocked === page.frameId} onClick={() => act({ action: "release", mode: "handback" })}>{$t("components.run-browser.handBack")}</Button>
          <Button variant="danger-outline" disabled={pending} onClick={() => act({ action: "release", mode: "discard" })}>{$t("components.run-browser.discard")}</Button>
          <span>{blocked === page.frameId ? $t("components.run-browser.unknown") : state === "driving" ? $t("components.run-browser.focus") : $t("components.run-browser.paused")}</span>
        </> : state === "idle" && <>
          <p className="w-full">{$t("components.run-browser.warning")}</p>
          <label className="flex items-center gap-2"><Checkbox checked={consent === quote} onCheckedChange={v => setConsent(v ? quote : "")} />{$t("components.run-browser.ack")}</label>
          <Button variant="primary" disabled={consent !== quote || !status.warning} onClick={() => act({ action: "take" })}>{$t("components.run-browser.take")}</Button>
        </>}
      </div>
    )}
    <div className={theater ? "relative min-h-0 flex-1" : "relative"}>
      {children}
      {status && origin && state === "driving" && <InputSurface key={JSON.stringify([status.epoch, page.pageEpoch, page.viewport, page.contentRect])}
        {...{ client, page, status }} failed={() => { setBlocked(lastFrame.current); setStatus(undefined); void read(); }} />}
    </div>
  </>;
}

// The kit's text surface gives IMEs a real composition target. Only committed text leaves it.
function InputSurface({ client, page, status, failed }: { client: ReturnType<typeof liveClient>; page: LivePage; status: Control; failed: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const enqueue = useEffectEvent((event: Input) => client.enqueue(status, page, event, failed));
  const point = useEffectEvent((img: HTMLImageElement, e: MouseEvent) =>
    framePoint(page, { width: img.naturalWidth, height: img.naturalHeight }, img.getBoundingClientRect(), e.clientX, e.clientY));
  useEffect(() => {
    const el = field.current!, img = el.parentElement!.querySelector("img")!;
    const keys = new Map<string, string>();
    let pressed: Extract<Input, { type: "pointer" }> | undefined;
    const focused = () => document.hasFocus() && document.activeElement === el;
    const ready = () => img.complete && img.naturalWidth > 0;
    const releasePointer = () => {
      if (pressed) enqueue({ ...pressed, action: "up" });
      pressed = undefined;
    };
    const blur = () => {
      releaseKeys(keys).forEach(enqueue);
      releasePointer();
    };
    function pointer(e: PointerEvent) {
      const p = ready() && point(img, e);
      if (e.type === "pointerdown") { e.preventDefault(); if (!p) return; el.focus(); el.setPointerCapture(e.pointerId); }
      if (!focused()) return;
      if (e.type === "pointercancel" || (!p && e.type === "pointerup")) return releasePointer();
      if (!p || (e.type === "pointerup" && !pressed)) return;
      const action = e.type === "pointerdown" ? "down" : e.type === "pointerup" ? "up" : "move";
      const button = (["left", "middle", "right"] as const)[e.button] ?? pressed?.button;
      enqueue({ type: "pointer", action, ...p, button });
      pressed = action === "up" || !e.buttons ? undefined : { type: "pointer", action, ...p, button };
    }
    function wheel(e: WheelEvent) {
      const p = ready() && point(img, e);
      if (!focused() || !p) return;
      e.preventDefault();
      enqueue({ type: "wheel", ...p, deltaX: e.deltaX, deltaY: e.deltaY });
    }
    function key(e: KeyboardEvent) {
      if (!focused() || (e.type === "keydown" && !ready()) || e.isComposing || e.key === "Process" || e.key === "Dead" || e.keyCode === 229) return;
      if (!LIVE_KEY.test(e.key) || !/^[\w.-]{1,128}$/.test(e.code)) return;
      if (e.key === "Escape") { e.stopPropagation(); el.blur(); return; }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !keys.has(e.code)) return;
      e.preventDefault();
      if (e.type === "keydown") keys.set(e.code, e.key);
      else if (!keys.delete(e.code)) return;
      const modifiers = +e.altKey + 2 * +e.ctrlKey + 4 * +e.metaKey + 8 * +e.shiftKey;
      enqueue({ type: "key", action: e.type === "keydown" ? "down" : "up", key: e.key, code: e.code, modifiers });
    }
    const text = (e: Event) => {
      if ((e as InputEvent).isComposing) return;
      if (focused() && ready() && el.value) enqueue({ type: "text", text: el.value });
      el.value = "";
    };
    el.onpointerdown = el.onpointermove = el.onpointerup = el.onpointercancel = pointer;
    el.onwheel = wheel; el.onkeydown = el.onkeyup = key; el.oninput = text; el.onblur = blur;
    el.addEventListener("compositionend", text);
    window.addEventListener("blur", blur);
    return () => { blur(); window.removeEventListener("blur", blur); el.removeEventListener("compositionend", text); };
  }, []);
  return <Textarea ref={field} aria-label={$t("components.run-browser.focus")} autoComplete="off" spellCheck={false}
    onContextMenu={e => e.preventDefault()} onDrop={e => e.preventDefault()} onPaste={e => e.preventDefault()}
    className="absolute inset-0 h-full min-h-0 touch-none resize-none cursor-default rounded-none border-0 bg-transparent text-transparent caret-transparent focus:ring-2 focus:ring-inset focus:ring-sky-400" />;
}
