// Move this browser's session to another organization its person is in, and
// load the dashboard there (the organization menu, topbar.tsx).

const CHANNEL = "foldrun-account";

// True from the moment this tab moves the session until it has left the page.
// A channel's message reaches the listeners of the tab that sent it too, and
// a reload there would cancel the navigation that is taking it away.
let leaving = false;

/** Load `path` in the organization the session has just moved to, and tell the
 *  person's other tabs, which reload. */
export function leaveFor(path: string): void {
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
  window.location.assign(new URL(path, window.location.origin).href);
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
