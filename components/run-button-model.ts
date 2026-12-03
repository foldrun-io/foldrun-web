// What the Run button sends and where a started run is opened. Kept apart
// from the component so a test can hold it.

/** The body of a run start: the task when there is one, test only when
 *  asked, and (FOL-703) the hosts the run is held to when a list is given —
 *  `hosts` as typed, split on commas and spaces; "" is [] (no host). */
export function runBodyOf(task: string, test: boolean, hosts?: string): { task?: string; test?: true; allowedHosts?: string[] } {
  const t = task.trim();
  return { ...(t ? { task: t } : {}), ...(test ? { test: true as const } : {}), ...(hosts !== undefined ? { allowedHosts: hosts.split(/[\s,]+/).filter(Boolean) } : {}) };
}

/** The page of a run just started, from the endpoint the button posted to
 *  (/v1/workspaces/<workspace>/…/run). Null when the endpoint is not that
 *  shape or the answer carried no run id. */
export function runPageOf(endpoint: string, runId: unknown, tenant: string): string | null {
  const m = /^\/v1\/workspaces\/([^/]+)\//.exec(endpoint);
  if (!m || typeof runId !== "string" || !runId) return null;
  return `/dashboard/${m[1]}/runs/${encodeURIComponent(runId)}${tenant !== "default" ? `?tenant=${encodeURIComponent(tenant)}` : ""}`;
}

/** FOL-703: does a start's answer hold the run to the hosts asked for,
 *  compared as the platform keeps them (lowercase, no trailing dot, each
 *  once)? Anything but a list is no. */
export function sameHosts(answered: unknown, asked: string[]): boolean {
  if (!Array.isArray(answered)) return false;
  const norm = (l: unknown[]) => JSON.stringify([...new Set(l.map((h) => String(h).trim().toLowerCase().replace(/\.$/, "")))].sort());
  return norm(answered) === norm(asked);
}
