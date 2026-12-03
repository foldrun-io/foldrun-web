// What serve.mts (the web's entry point, FOL-687) runs with, kept here so it
// can be tested without starting a server.

/** The timeouts `next start` ran with: it sets none of its own (keepAliveTimeout
 *  only under --keepAliveTimeout, which the images never passed), so Node's
 *  defaults. Written out so a Node upgrade that moves them shows up here. */
export const SERVER_TIMEOUTS = { keepAliveTimeout: 5_000, headersTimeout: 60_000, requestTimeout: 300_000 } as const;

/** The longest a SIGTERM drain may wait: 5 s inside the pod's 30 s grace
 *  (Kubernetes' default; the web pod sets none), so the process leaves before
 *  SIGKILL lands. */
export const MAX_DRAIN_MS = 25_000;

/** The drain window: FOLDRUN_DRAIN_MS may shorten it (tests), never lengthen it
 *  past MAX_DRAIN_MS (Codex, FOL-687); anything else is the default. */
export function drainMs(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= MAX_DRAIN_MS ? n : MAX_DRAIN_MS;
}
