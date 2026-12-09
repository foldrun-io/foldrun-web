// "Busy, retrying" (FOL-477): what the dashboard does when the door turns a
// request away. A 429 or 503 from the admission door says `code` busy_account
// or busy_install and that NOTHING was started, so the very same request can
// be sent again, a write included. The wait is the answer's Retry-After.

/** The most waits one request makes, and the most seconds it will wait in all. */
export const BUSY_MAX_TRIES = 8;
export const BUSY_MAX_TOTAL_SECONDS = 90;

/** Is this answer the door's "come back later"? */
export async function busyAnswer(res: Response): Promise<{ seconds: number } | null> {
  if (res.status !== 429 && res.status !== 503) return null;
  let code: unknown;
  try {
    const body = await res.clone().json();
    code = body?.code ?? body?.error?.code;
  } catch {
    return null;
  }
  if (code !== "busy_account" && code !== "busy_install") return null;
  // As sent, never shortened: a retry before the server's time is turned away
  // again and spends the budget (FOL-477 review). The budget decides whether to wait.
  const header = Number(res.headers.get("retry-after"));
  return { seconds: Number.isFinite(header) && header > 0 ? header : 3 };
}

/** Can this request be sent twice? Its body must still be there: a string,
 *  nothing, or a blob/form — never a stream that was already read. */
export function resendable(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (typeof Request !== "undefined" && input instanceof Request) return false;
  const body = init?.body;
  return body === undefined || body === null || typeof body === "string" || body instanceof Blob || body instanceof FormData || body instanceof URLSearchParams || body instanceof ArrayBuffer;
}

/** The dashboard's own API, same origin: /v1/… */
export function isOwnApi(input: RequestInfo | URL, origin: string): boolean {
  try {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, origin);
    return url.origin === origin && url.pathname.startsWith("/v1/");
  } catch {
    return false;
  }
}

/**
 * `fetch`, asking again while the door is busy. `onWait(seconds)` is called
 * before each wait (null when it is over), so the page can say so.
 */
export async function fetchPatient(
  send: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  onWait: (seconds: number | null) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Response> {
  let waited = 0;
  try {
    for (let tries = 1; ; tries++) {
      const res = await send(input, init);
      const busy = await busyAnswer(res);
      if (!busy || tries >= BUSY_MAX_TRIES || waited + busy.seconds > BUSY_MAX_TOTAL_SECONDS || init?.signal?.aborted) return res;
      waited += busy.seconds;
      onWait(busy.seconds);
      await sleep(busy.seconds * 1000);
    }
  } finally {
    onWait(null);
  }
}
