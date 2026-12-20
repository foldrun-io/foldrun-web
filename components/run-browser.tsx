"use client";

// The step's browser, as a small theater: a browser-shaped frame with the
// address the page is on, a stage that shows it live while the step runs
// (with the last minute kept to rewind), and a filmstrip of what the step
// recorded — each call's video and each screenshot — to play in the same
// stage afterwards. One place to watch a browser agent, during and after.

import { $t } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browseStatus, REWIND_FRAMES, frameAge, liveFrameOf, mediaFiles, mediaKind, recordingLabel } from "@/components/run-browser-model";
import { useViewerTime } from "@/components/viewer-time";
import { Slider } from "@foldrun/ui/react/slider";
import { Tooltip } from "@foldrun/ui/react/tooltip";

interface Frame {
  session?: string;
  heartbeatAt?: string;
  src: string;
  url: string;
  at: string;
  ended: boolean;
  engine: string;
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
function useLiveFrames(workspace: string, runId: string, agent: string, active: boolean, attempt?: string) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const kept = useRef<Frame[]>([]);
  useEffect(() => {
    const base = `/v1/projects/${encodeURIComponent(workspace)}/runs/${encodeURIComponent(runId)}/live`;
    const query = new URLSearchParams({ agent, ...(attempt ? { attempt } : {}) });
    let stopped = false;
    const keep = (next: Frame[]) => {
      while (next.length > REWIND_FRAMES) URL.revokeObjectURL(next.shift()!.src);
      kept.current = next;
      setFrames(next);
    };
    const clear = (session?: string) => {
      keep(kept.current.filter(f => {
        if (session !== undefined && f.session !== session) return true;
        URL.revokeObjectURL(f.src);
        return false;
      }));
    };
    if (active && kept.current.at(-1)?.session) clear();
    /** A frame unless it is the one shown already: the same picture, address and state. */
    const add = (f: Omit<Frame, "src">, bytes: Blob) => {
      const last = kept.current[kept.current.length - 1];
      // The same picture: by its bytes on the stream, by its time when the one read follows the stream.
      if (last && last.session === f.session && (last.digest === f.digest || last.at === f.at) && last.url === f.url && last.ended === f.ended) {
        // A static page is still sending frames. Refresh its age without
        // adding duplicate images to the rewind buffer.
        // A one-off fetch only has a timestamp. Keep the stream digest
        // whichever arrives first, so later refresh events match.
        const digest = active ? f.digest : last.digest;
        if (last.at !== f.at || last.digest !== digest) keep([...kept.current.slice(0, -1), { ...last, ...f, digest }]);
        return;
      }
      keep([...kept.current, { ...f, src: URL.createObjectURL(bytes) }]);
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
          add({ url, at, session: r.headers.get("x-live-session") ?? undefined, ended: r.headers.get("x-live-ended") === "1", engine: r.headers.get("x-live-engine") ?? "", digest: `at:${at}` }, blob);
        } catch {
          // nothing to show
        }
      })();
      return () => { stopped = true; };
    }
    const source = new EventSource(`${base}/stream?${query}`);
    source.addEventListener("suspend", (e) => {
      try {
        const { session } = JSON.parse((e as MessageEvent<string>).data);
        if (typeof session === "string") clear(session);
      } catch { /* malformed event */ }
    });
    source.addEventListener("frame", (e) => {
      const f = liveFrameOf((e as MessageEvent<string>).data);
      if (!f) return;
      const { bytes, ...rest } = f;
      add(rest, new Blob([bytes], { type: "image/jpeg" }));
    });
    const updateLast = (e: Event) => {
      try {
        const { at, digest, session, heartbeatAt } = JSON.parse((e as MessageEvent<string>).data);
        const i = kept.current.findLastIndex(f => f.session === session);
        const last = kept.current[i];
        if (!last || last.ended) return;
        const ended = e.type === "end";
        if (typeof at !== "string" || (!ended && digest !== last.digest)) return;
        // A hosted end dates the transition, not a new capture.
        const next = kept.current.slice();
        next[i] = { ...last, ended, at: ended && session ? last.at : at, heartbeatAt };
        keep(next);
      } catch { /* malformed event */ }
    };
    source.addEventListener("refresh", updateLast);
    source.addEventListener("end", updateLast);
    // The run is over (or this page may no longer read it): nothing more comes, and no reconnect.
    source.addEventListener("done", () => source.close());
    return () => { stopped = true; source.close(); };
  }, [workspace, runId, agent, active, attempt]);
  useEffect(() => () => kept.current.forEach((f) => URL.revokeObjectURL(f.src)), []);
  return frames;
}

export function BrowserTheater({
  workspace,
  runId,
  agent,
  active,
  step,
  now,
  files,
  hrefOf,
}: {
  workspace: string;
  runId: string;
  agent: string;
  active: boolean;
  step: Parameters<typeof browseStatus>[0] & { attemptId?: string | null };
  now: number;
  files: File[];
  hrefOf: (f: File) => string;
}) {
  const frames = useLiveFrames(workspace, runId, agent, active, step.attemptId ?? undefined);
  const media = useMemo(() => mediaFiles(files), [files]);
  // Newest recording last: by the time in its name, else as listed.
  const videos = media
    .filter((f) => mediaKind(f.path) === "video")
    .map((f, i) => ({ f, t: recordingLabel(f.path).at?.getTime() ?? -1, i }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.f);
  const [shown, setShown] = useState<Shown | null>(null);
  const [rewind, setRewind] = useState<number | null>(null); // index into frames, null = newest
  if (rewind !== null && !frames[rewind]) setRewind(null);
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
  const live = status.live && !!latest && !latest.ended;
  const stale = status.stale && !latest?.ended;
  const note = status.text && <div className="mb-2 text-sm font-medium tabular-nums">{status.text}</div>;
  // What the stage shows unless someone picked a tile: live while it is
  // live, else the latest recording, else the last frame seen.
  const current: Shown | null = shown ?? (live || stale ? { kind: "live" } : videos[0] ? { kind: "file", file: videos[videos.length - 1] } : latest ? { kind: "live" } : media[0] ? { kind: "file", file: media[0] } : null);
  const pick = useCallback((s: Shown) => { setShown(s); setRewind(null); }, []);
  if (!current) return note ?? null;

  const frame = current.kind === "live" ? (rewind !== null ? frames[rewind] : latest) : null;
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

  const body = (
    <div className={`palette-fixed overflow-hidden border border-gray-800 bg-neutral-900 shadow-sm ${theater ? "flex h-full flex-col rounded-lg" : "mb-3 rounded-lg"}`}>
      {status.text && <div className="px-3 pt-2 text-gray-100">{note}</div>}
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
        {latest?.engine && <span className="hidden rounded bg-neutral-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-gray-300 sm:inline">{latest.engine}</span>}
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
      <div className={theater ? "min-h-0 flex-1" : ""}>{stage}</div>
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
