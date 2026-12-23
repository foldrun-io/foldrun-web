// Move this browser's session to another organization its person is in, and
// load the dashboard there (the organization menu, topbar.tsx).

/** Tells the person's other tabs the session moved. */
export const ACCOUNT_CHANNEL = "foldrun-account";

/** False when it was refused: the session is where it was. */
export async function openOrganization(organization: string): Promise<boolean> {
  const res = await fetch("/v1/auth/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organization }) }).catch(() => null);
  if (!res?.ok) return false;
  if (typeof BroadcastChannel !== "undefined") new BroadcastChannel(ACCOUNT_CHANNEL).postMessage("moved");
  window.location.assign(new URL("/dashboard", window.location.origin).href);
  return true;
}
