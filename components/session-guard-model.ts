// Is the person a dashboard page was drawn for still the one signed in here?
// Asked when the browser gives a page back whole (its back/forward cache),
// when a tab is looked at again, and when an API call answers 401. Pure of
// React, so tests/session-guard.test.ts drives it (components/session-guard.tsx).

export type Standing = "same" | "other" | "out" | "unknown";

/** Who the browser's session is now, against who the page shows. "unknown"
 *  is a server that could not be asked: never read as signed out. */
export async function sessionStanding(shown: { account: string; as: string }, ask: typeof fetch): Promise<Standing> {
  try {
    const res = await ask("/v1/auth/session", { cache: "no-store" });
    if (!res.ok) return "unknown";
    const { user } = (await res.json()) as { user?: { id?: string; tenant?: string } | null };
    if (user === undefined) return "unknown";
    if (user === null) return "out";
    return user.id === shown.as && user.tenant === shown.account ? "same" : "other";
  } catch {
    return "unknown";
  }
}

/** A 401 that may mean the session is gone: one of our own API's answers.
 *  Not the sign-in routes', whose 401 is about a password or a code. */
export function asksAboutSession(status: number, url: string, origin: string): boolean {
  if (status !== 401) return false;
  try {
    const u = new URL(url, origin);
    return u.origin === origin && u.pathname.startsWith("/v1/") && !u.pathname.startsWith("/v1/auth/");
  } catch {
    return false;
  }
}

/** The sign-in page, coming back to where this page was. */
export function signInPath(here: { pathname: string; search: string }): string {
  return `/login?next=${encodeURIComponent(here.pathname + here.search)}`;
}
