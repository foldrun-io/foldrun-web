// The shared session as it happens (FOL-690, session-messaging-plan.md, "The
// contract for slices 1, 4 and 6"): what GET …/shared-agent/stream sends.
//
// One hub per project per web process, however many people watch it, so the
// database is read once per change, not once per viewer (lesson 608):
//
//   - state: read when a write to the project's shared agent is announced
//     (shared-notify.ts, pg_notify at commit, one LISTEN per process), and on
//     a slow safety tick (SAFETY_MS) that also finishes what has ended;
//   - live lines: the running turn's run record, woken by its own writes
//     (run-notify.ts watchRun) where the records are in the database, else a
//     cheap stamp check; read only when its stamp moved, and only the events
//     past the ones already turned into lines are looked at;
//   - finishing: finishShared (idempotent) when the run's record says it is
//     over, and on the safety tick, never on every wake.
//
// A line carries ONLY the agent's words and its tool calls (name, title, and
// for an end whether it succeeded): never a tool's input or output, a platform
// note, an error line, a cost, a file. `liveLinesOf` is that filter, tested on
// its own (tests/shared-live.test.ts).

import { readRunText, runStamp } from "@/lib/store";
import { records } from "@/lib/records";
import { TOOL_TITLES, toolTitle, validDisplay, type DisplayRecord } from "@/lib/tool-titles";
import { runNotifyLive, watchRun } from "@/platform/run-notify";
import { sharedNotifyLive, watchShared } from "@/platform/shared-notify";
import { readSharedAgent, SharedAgentUnavailable, type SharedAgentState } from "@/platform/shared-agent";
import { finishShared, sharedView, type SharedAgentView } from "@/server/shared-agent";
import { opsError } from "@/lib/ops-log";

/** The history a `state` event carries, as the contract says (turns: last 20). */
export const STREAM_HISTORY = 20;
/** The slow look at the state while notifications arrive; it also finishes what has ended. */
const SAFETY_MS = 10_000;
/** The look at the state when notifications do not arrive (the listener is down). */
const UNNOTIFIED_MS = 3_000;
/** A run's stamp is checked this often when its writes are not announced (file records, listener down). */
const RUN_POLL_MS = 1_000;
/** The longest one `text` line is; the whole answer is in the history when the turn ends. */
const TEXT_MAX = 8_000;
/** A step's events are numbered `step × SEQ_STEP + index`: stable across reconnects and processes. */
const SEQ_STEP = 1_000_000;

export interface LiveLine {
  turn: string;
  runId: string;
  seq: number;
  kind: "text" | "tool" | "tool_end";
  text?: string;
  tool?: string;
  title?: string;
  ok?: boolean;
  /** The recorded title form (core tool-titles.ts DisplayRecord), so a screen translates it; additive to the contract. */
  display?: DisplayRecord;
}

type EventLike = {
  type?: unknown;
  text?: unknown;
  call?: unknown;
  ms?: unknown;
  err?: unknown;
  display?: unknown;
  operator?: unknown;
  effect?: unknown;
  hook?: unknown;
  security?: unknown;
  check?: unknown;
};

/**
 * A recorded display, kept only when it passes core's one check against the names the call itself declares: the
 * name in the tool's own name (consult_<name>, delegate_<name>, call_<name>, as core's table reads it), never the
 * name the record carries (Codex r1). A named form whose name the tool's name does not give (a remote, an API
 * owner) is dropped, and the title comes from the tool's name.
 */
function cleanDisplay(v: unknown, tool: string): DisplayRecord | null {
  const declared = toolTitle(tool).params.name;
  const names = declared ? [declared] : [];
  return validDisplay(v, { remotes: names, consults: names, delegates: names, owners: names });
}

/** The English title koder shows for a call (FOL-608): from its recorded display, else from core's table by name. */
export function liveTitle(name: string, display: DisplayRecord | null): string {
  if (!display) return toolTitle(name).title;
  const row = TOOL_TITLES.find((r) => r.id === display.id);
  if (!row) return toolTitle(name).title;
  const n = display.params.name;
  if (display.id === "web") return ({ fetch: "Fetch", browse: "Browse", any: "Web" } as Record<string, string>)[display.variant] ?? row.title;
  if (display.id === "extract" && display.variant === "transcribe") return "Transcribe";
  if (display.id === "a2a_send" && n) return `Message ${n}`;
  return n ? `${row.title} ${n}` : row.title;
}

/**
 * The live lines of a run's steps past `counts` (events already looked at, per step), and the counts after them.
 * `calls` keeps each open call's title so its end is titled the same. Only the agent's own words (`text` events no
 * person, check, hook, test effect or security control wrote) and its tool calls become lines; everything else
 * (info and error lines, a tool's input or output, timings, sizes) is skipped.
 */
export function liveLinesOf(
  turn: string,
  runId: string,
  steps: { events?: unknown[] }[],
  counts: number[],
  calls: Map<string, { display: DisplayRecord | null }>,
): { lines: LiveLine[]; counts: number[] } {
  const lines: LiveLine[] = [];
  const next = counts.slice();
  steps.forEach((step, i) => {
    const events = Array.isArray(step?.events) ? step.events : [];
    for (let j = next[i] ?? 0; j < events.length; j++) {
      const e = (events[j] ?? {}) as EventLike;
      const seq = i * SEQ_STEP + j;
      if (e.operator || e.effect || e.hook || e.security || e.check) continue;
      if (e.type === "text") {
        const text = typeof e.text === "string" ? e.text : "";
        if (text.trim()) lines.push({ turn, runId, seq, kind: "text", text: text.slice(0, TEXT_MAX) });
      } else if (e.type === "tool") {
        const tool = typeof e.text === "string" ? e.text.slice(0, 200) : "";
        if (!tool) continue;
        const call = typeof e.call === "string" ? e.call : "";
        if (typeof e.ms !== "number") {
          const display = cleanDisplay(e.display, tool);
          if (call) calls.set(call, { display });
          lines.push({ turn, runId, seq, kind: "tool", tool, title: liveTitle(tool, display), ...(display ? { display } : {}) });
        } else {
          const display = (call && calls.get(call)?.display) || null;
          if (call) calls.delete(call);
          lines.push({ turn, runId, seq, kind: "tool_end", tool, title: liveTitle(tool, display), ok: e.err !== true, ...(display ? { display } : {}) });
        }
      }
    }
    next[i] = events.length;
  });
  return { lines, counts: next };
}

/** `<turn>:<seq>` → its parts; null for anything else. */
export function parseLiveId(v: string | null | undefined): { turn: string; seq: number } | null {
  const m = /^(st-[A-Za-z0-9-]{1,80}):(\d{1,15})$/.exec((v ?? "").trim());
  return m ? { turn: m[1]!, seq: Number(m[2]) } : null;
}

/** One viewer of a hub. */
export interface LiveViewer {
  reader: string;
  state(view: SharedAgentView): void;
  live(line: LiveLine): void;
}

interface Hub {
  subscribe(v: LiveViewer, resume: { turn: string; seq: number } | null): () => void;
  ready: Promise<void>;
  /** Closed (its last viewer left while this one waited for it): take a new one from sharedHub. */
  closed(): boolean;
}

const hubs = new Map<string, Hub>();

/** The project's hub, made on first use and dropped when its last viewer goes. */
export function sharedHub(tenant: string, workspace: string): Hub {
  const key = `${tenant}\u0000${workspace}`;
  const found = hubs.get(key);
  if (found) return found;
  const hub = makeHub(tenant, workspace, () => hubs.delete(key));
  hubs.set(key, hub);
  return hub;
}

function makeHub(tenant: string, workspace: string, dispose: () => void): Hub {
  const viewers = new Set<LiveViewer>();
  /** Names of the project's people, kept for the hub's life: read once, not per viewer per change. */
  const names = new Map<string, string>();
  let state: SharedAgentState | null = null;
  let stateKey = "";
  let views = new Map<string, SharedAgentView>();
  // The running turn's lines.
  let turn: string | null = null;
  let runId: string | null = null;
  let lines: LiveLine[] = [];
  let counts: number[] = [];
  let calls = new Map<string, { display: DisplayRecord | null }>();
  let runSeen = "";
  let finishedRun: string | null = null;
  let unwatchRun: (() => void) | undefined;
  let runTimer: ReturnType<typeof setTimeout> | undefined;
  let safety: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  /** The last read's failure, so the first one reaches the route as it was (SharedAgentUnavailable → 503). */
  let lastError: unknown = null;

  const viewOf = async (reader: string): Promise<SharedAgentView> => {
    let v = views.get(reader);
    if (!v) {
      v = await sharedView(tenant, state!, reader, names);
      views.set(reader, v);
    }
    return v;
  };

  const broadcastState = async () => {
    for (const v of [...viewers]) {
      try {
        v.state(await viewOf(v.reader));
      } catch {
        /* a viewer that went away is dropped by its own stream */
      }
    }
  };

  // One read of the state at a time; a request during it runs once more after.
  let reading: Promise<void> | null = null;
  let again = false;
  const refresh = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        try {
          const next = await readSharedAgent(tenant, workspace, STREAM_HISTORY);
          lastError = null;
          // Closed while it was read (its last viewer left): nothing is followed or sent (Codex r1).
          if (closed) return;
          const k = JSON.stringify(next);
          if (k !== stateKey) {
            state = next;
            stateKey = k;
            views = new Map();
            follow(next.busy ? { turn: next.busy.turn, runId: next.busy.runId } : null);
            await broadcastState();
          }
        } catch (err) {
          lastError = err;
          opsError("shared_agent.stream_read_failed", err, { tenant, workspace });
        }
      } while (again && !closed);
    })().finally(() => {
      reading = null;
    });
    return reading;
  };

  // The running turn's run: its lines from the start, its writes watched.
  const follow = (busy: { turn: string; runId: string } | null) => {
    if (closed) return;
    if (busy?.runId === runId && busy?.turn === turn) return;
    unwatchRun?.();
    unwatchRun = undefined;
    clearTimeout(runTimer);
    turn = busy?.turn ?? null;
    runId = busy?.runId ?? null;
    lines = [];
    counts = [];
    calls = new Map();
    runSeen = "";
    if (!busy) return;
    if (records(tenant, workspace) !== null) unwatchRun = watchRun(tenant, workspace, busy.runId, () => readRunLines());
    readRunLines();
  };

  const scheduleRun = () => {
    clearTimeout(runTimer);
    if (closed || !runId) return;
    const notified = records(tenant, workspace) !== null && runNotifyLive();
    runTimer = setTimeout(readRunLines, notified ? SAFETY_MS : RUN_POLL_MS);
  };

  const readRunLines = () => {
    if (closed || !runId || !turn) return;
    const id = runId;
    const t = turn;
    try {
      const stamp = runStamp(tenant, workspace, id) ?? "";
      if (stamp && stamp === runSeen) return;
      const raw = readRunText(tenant, workspace, id);
      if (raw === null) return;
      runSeen = stamp;
      const run = JSON.parse(raw) as { status?: string; steps?: { events?: unknown[] }[] };
      const out = liveLinesOf(t, id, Array.isArray(run.steps) ? run.steps : [], counts, calls);
      counts = out.counts;
      for (const line of out.lines) {
        lines.push(line);
        for (const v of [...viewers]) {
          try {
            v.live(line);
          } catch {
            /* dropped by its own stream */
          }
        }
      }
      // Over: finish it now (once per run here; the safety tick is the net), which announces the next state.
      if ((run.status === "completed" || run.status === "failed") && finishedRun !== id) {
        finishedRun = id;
        void finishShared(tenant, workspace)
          .catch((err) => opsError("shared_agent.finish_failed", err, { tenant, workspace }))
          .then(() => (closed ? undefined : refresh()));
      }
    } catch {
      // A record half-written this moment: the next look reads it again.
      runSeen = "";
    } finally {
      if (runId === id) scheduleRun();
    }
  };

  const tick = async () => {
    if (closed) return;
    try {
      await finishShared(tenant, workspace);
    } catch (err) {
      opsError("shared_agent.finish_failed", err, { tenant, workspace });
    }
    if (closed) return;
    await refresh();
    if (!closed) safety = setTimeout(tick, sharedNotifyLive() ? SAFETY_MS : UNNOTIFIED_MS);
  };

  const unwatchShared = watchShared(tenant, workspace, () => void refresh());
  // Reading the stream finishes what has ended, as every read does.
  const ready = (async () => {
    try {
      await finishShared(tenant, workspace);
    } catch (err) {
      // No platform database: the route answers 503, as GET does.
      if (err instanceof SharedAgentUnavailable) throw err;
      opsError("shared_agent.finish_failed", err, { tenant, workspace });
    }
    await refresh();
    if (!state) throw lastError ?? new Error("the shared agent could not be read");
    if (closed) return;
    safety = setTimeout(tick, sharedNotifyLive() ? SAFETY_MS : UNNOTIFIED_MS);
    // Made for a request that went away before it watched: not kept for nobody.
    const idle = setTimeout(() => {
      if (viewers.size === 0) close();
    }, 60_000);
    idle.unref?.();
  })();
  ready.catch(() => close());

  function close() {
    if (closed) return;
    closed = true;
    unwatchShared();
    unwatchRun?.();
    clearTimeout(runTimer);
    clearTimeout(safety);
    dispose();
  }

  return {
    ready,
    closed: () => closed,
    subscribe(v, resume) {
      // Until what it missed is sent, what happens meanwhile is held, then sent in order; a line already sent (by
      // turn and seq) is never sent twice.
      let primed = false;
      let heldState: SharedAgentView | null = null;
      const held: LiveLine[] = [];
      let last: { turn: string; seq: number } | null = resume;
      const deliver = (line: LiveLine) => {
        if (last && last.turn === line.turn && line.seq <= last.seq) return;
        last = { turn: line.turn, seq: line.seq };
        v.live(line);
      };
      const w: LiveViewer = {
        reader: v.reader,
        state: (view) => (primed ? v.state(view) : void (heldState = view)),
        live: (line) => (primed ? deliver(line) : void held.push(line)),
      };
      viewers.add(w);
      void (async () => {
        try {
          const first = await viewOf(v.reader);
          // A state that came while it was read is newer: that one goes.
          v.state(heldState ?? first);
          heldState = null;
          // The running turn's lines (past its Last-Event-ID, for that turn), then what came meanwhile.
          for (const line of lines) deliver(line);
          for (const line of held.splice(0)) deliver(line);
          primed = true;
          if (heldState) v.state(heldState);
        } catch {
          /* dropped by its own stream */
        }
      })();
      return () => {
        viewers.delete(w);
        if (viewers.size === 0) close();
      };
    },
  };
}
