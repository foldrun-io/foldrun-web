import type { Control, Input, LivePage, Size } from "./live-control-client";
import type { RunEvent } from "@/lib/store";
import { $t } from "@/i18n";
// What the run page does with a browser's pictures — pure, so tests reach it.

/** How an archived output shows inline: a recording plays, a picture shows,
 *  anything else stays a link. */
export function mediaKind(path: string): "video" | "image" | null {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (ext === "webm" || ext === "mp4") return "video";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  return null;
}

/** Recordings first — they are the reason to open the step — then pictures,
 *  each list in the order the agent wrote them. */
export function mediaFiles<T extends { path: string }>(files: T[]): T[] {
  const kind = (f: T) => mediaKind(f.path);
  return [...files.filter((f) => kind(f) === "video"), ...files.filter((f) => kind(f) === "image")];
}

/** "3s ago", "2 min ago" — how stale the picture on screen is. */
export function frameAge(atIso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(atIso).getTime()) / 1000));
  if (s < 60) return $t("components.run-browser-model.sAgo", { s: String(s) });
  const m = Math.round(s / 60);
  return $t("components.run-browser-model.minAgo", { m: String(m) });
}

/** One `frame` event of GET …/live/stream, read for the page: null when it
 *  is not one (or its picture was too large to ride inline). */
export function liveFrameOf(data: string): { session?: string; heartbeatAt?: string; bytes: Uint8Array<ArrayBuffer>; url: string; at: string; ended: boolean; engine: string; version?: string; fallbackReason?: string; digest: string; page?: LivePage } | null {
  let d: { heartbeatAt?: unknown; jpeg?: unknown; url?: unknown; at?: unknown; ended?: unknown; engine?: unknown; browser?: { version?: unknown; fallbackReason?: unknown }; digest?: unknown } & Partial<LivePage>;
  try {
    d = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof d.jpeg !== "string" || typeof d.at !== "string" || typeof d.digest !== "string") return null;
  let bin: string;
  try {
    bin = atob(d.jpeg);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return {
    bytes, page: pageOf(d),
    ...(typeof d.sessionId === "string" ? { session: d.sessionId, heartbeatAt: typeof d.heartbeatAt === "string" ? d.heartbeatAt : undefined } : {}),
    url: typeof d.url === "string" ? d.url : "", at: d.at, ended: d.ended === true, engine: typeof d.engine === "string" ? d.engine : "",
    version: typeof d.browser?.version === "string" ? d.browser.version : undefined,
    fallbackReason: typeof d.browser?.fallbackReason === "string" ? d.browser.fallbackReason : undefined,
    digest: d.digest,
  };
}

/** A recording's label from the name web's browse action gives it,
 *  `outputs/video/<yyyymmdd>-<hhmmssmmm>-<host>.webm`: the site and the
 *  moment it started. Older and explicit names keep their own name. */
export function recordingLabel(path: string): { site: string; at: Date | null } {
  const base = path.split("/").pop() ?? path;
  const m = base.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(\d{3})-(.+)\.(webm|mp4)$/);
  if (!m) return { site: base.replace(/\.(webm|mp4)$/i, ""), at: null };
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]));
  return { site: m[8], at };
}

/** How many live frames the page keeps to rewind through: about a minute
 *  at the tool's pace, a few megabytes. */
export const REWIND_FRAMES = 90;

/** Use phase pairs, never picture traffic, to decide whether a call is running. */
export function browseStatus(step: { events: readonly Pick<RunEvent, "t" | "browser">[]; tryEventsFrom?: number }, active: boolean, now: number, frameAt?: string, heartbeatAt?: string) {
  const firstPhase = new Map<string, number>();
  const open = new Map<string, { phase: string; at: number; started: number }>();
  let oom: string | undefined;
  // Retries append to the step. A prior attempt can leave an open phase or an OOM.
  for (let i = step.tryEventsFrom ?? 0; i < step.events.length; i++) {
    const { t, browser: b } = step.events[i];
    if (!b || b.kind === "browser.memory" || b.kind === "browser.launch") continue;
    if (b.kind === "browser.oom") {
      if (open.size) oom = b.limitBytes
        ? $t("components.run-browser.oomLimit", { gib: b.limitBytes / 2 ** 30 })
        : $t("components.run-browser.oom");
      open.clear();
    } else if (b.kind === "browse.phase" && b.edge === "start") {
      oom = undefined;
      const at = Date.parse(t);
      const started = firstPhase.get(b.callId) ?? at;
      firstPhase.set(b.callId, started);
      open.set(b.callId, { phase: b.phase, at, started });
    } else open.delete(b.callId);
  }
  const current = active && [...open.values()].at(-1);
  if (active && !oom && heartbeatAt && !current) {
    const fresh = !!frameAt && now - Math.min(Date.parse(frameAt), Date.parse(heartbeatAt)) <= 20_000;
    return { text: undefined, live: fresh, stale: !fresh };
  }
  // Only legacy steps without browser telemetry infer liveness from the step.
  if (!current) return { text: oom, live: active && !step.events.some(e => e.browser), stale: false };
  // Keep the previous call's last picture as history until this call sends one.
  const frame = frameAt ? Date.parse(frameAt) : undefined;
  const historical = frame !== undefined && frame < current.started;
  const stale = !historical && frame !== undefined && now - Math.min(frame, heartbeatAt ? Date.parse(heartbeatAt) : frame) > 20_000;
  const phases: Record<string, string> = {
    setup: $t("components.run-browser.setup"),
    service: $t("components.run-browser.service"),
    launch: $t("components.run-browser.launch"),
    attach: $t("components.run-browser.attach"),
    live: $t("components.run-browser.startView"),
    navigate: $t("components.run-browser.navigate"),
    actions: $t("components.run-browser.actions"),
    output: $t("components.run-browser.output"),
    cleanup: $t("components.run-browser.cleanup"),
  };
  const seconds = Math.max(0, Math.floor((now - current.at) / 1000));
  return { text: $t("components.run-browser.elapsed", { phase: phases[current.phase], seconds }), live: !historical && !stale, stale };
}

/** Prefer the displayed frame when rewinding. Without a picture, use this attempt's trail. */
export function browserLabel(step: Parameters<typeof browseStatus>[0], frame?: { engine: string; version?: string; fallbackReason?: string } | null) {
  const launch = !frame?.engine && step.events.findLast((e, i) =>
    i >= (step.tryEventsFrom ?? 0) && e.browser?.kind === "browser.launch")?.browser;
  const info = launch && launch.kind === "browser.launch" ? launch : frame;
  if (!info?.engine) return "";
  return $t("components.run-browser.engine", {
    engine: info.engine, version: info.version === "unknown" ? "" : info.version ?? "", reason: info.fallbackReason ?? "",
  }).trim();
}

/** Undo object-contain. B accepts original JPEG coordinates and alone converts contentRect to CSS pixels. */
export function framePoint(page: LivePage, image: Size, box: Size & { left: number; top: number }, clientX: number, clientY: number) {
  const r = page.contentRect;
  const scale = Math.min(box.width / image.width, box.height / image.height);
  const x = (clientX - box.left - (box.width - image.width * scale) / 2) / scale;
  const y = (clientY - box.top - (box.height - image.height * scale) / 2) / scale;
  return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height ? { x, y } : null;
}

export function controlState(status: Control | undefined, current: boolean, seconds: number) {
  if (!status || status.state === "closed" || !(seconds > 0)) return "off";
  if (status.state === "held") return !status.mine || !status.controlId ? "other" : current ? "driving" : "paused";
  return current ? status.state === "idle" ? "idle" : "busy" : "off";
}

export function releaseKeys(keys: Map<string, string>): Input[] {
  const events = Array.from(keys, ([code, key]) => ({ type: "key", action: "up", key, code } as const));
  keys.clear();
  return events;
}

export function pageOf({ sessionId, generation, pageEpoch, frameId, viewport, contentRect }: Partial<LivePage>) {
  if (!sessionId || !frameId || generation == null || pageEpoch == null || !viewport || !contentRect ||
    !(viewport.width > 0 && viewport.height > 0 && contentRect.width > 0 && contentRect.height > 0)) return;
  return { sessionId, generation, pageEpoch, frameId, viewport, contentRect };
}
