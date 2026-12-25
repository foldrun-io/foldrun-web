// Move this browser's session to another organization its person is in, and
// load the dashboard there (the organization menu, topbar.tsx).

const CHANNEL = "foldrun-account";

// True from the moment this tab moves the session until it has left the page.
// A channel's message reaches the listeners of the tab that sent it too, and
// a reload there would cancel the navigation that is taking it away.
let leaving = false;

/** Load `path` as a new document after the session moved or ended, and tell the
 *  person's other tabs, which reload. `replace`: this page leaves the history. */
export function leaveFor(path: string, { replace = false }: { replace?: boolean } = {}): void {
  leaving = true;
  // Still here, it is an ordinary page again: the person chose to stay with
  // their unsaved text, or came back to it from the browser's page cache.
  const stayed = () => {
    leaving = false;
    clearTimeout(timer);
    window.removeEventListener("pageshow", stayed);
  };
  const timer = setTimeout(stayed, 10_000);
  window.addEventListener("pageshow", stayed);
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage("moved");
    channel.close();
  }
  const to = new URL(path, window.location.origin).href;
  if (replace) window.location.replace(to);
  else window.location.assign(to);
}

/** Sign out here and in every tab of this browser. A new document, never a
 *  router push: the router keeps the pages it has drawn, and Back showed them
 *  to a browser that was signed out (25 Dec 2026). False when the server
 *  refused or did not answer: the person is still signed in. */
export async function signOut(): Promise<boolean> {
  const res = await fetch("/v1/auth/logout", { method: "POST" }).catch(() => null);
  // Not signed out: the page stays as it stands, and the caller says so.
  if (!res?.ok) return false;
  leaveFor("/login", { replace: true });
  return true;
}

/** This tab is on its way to another page already. */
export const isLeaving = () => leaving;

/** Calls `moved` when another tab moves the session. Returns the unsubscribe. */
export function onSessionMoved(moved: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => { if (!leaving) moved(); };
  return () => channel.close();
}

/** False when it was refused: the session is where it was. */
export async function openOrganization(organization: string): Promise<boolean> {
  const res = await fetch("/v1/auth/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organization }) }).catch(() => null);
  if (!res?.ok) return false;
  leaveFor("/dashboard");
  return true;
}

export interface Membership { tenant: string; role: string }

/** The menu's rows: the open organization first, then every other one. */
export function menuOrganizations(current: string, all: Membership[]): { tenant: string; role?: string; current: boolean }[] {
  return [
    { tenant: current, role: all.find((o) => o.tenant === current)?.role, current: true },
    ...all.filter((o) => o.tenant !== current).map((o) => ({ tenant: o.tenant, role: o.role, current: false })),
  ];
}
