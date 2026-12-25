"use client";

// The page and the browser's session, kept to the same person and account.
//
// Every write a dashboard page makes names the account the page is showing.
// One login may be in several accounts (FOL-464) and the session cookie is
// every tab's: when another tab moves the session to another account, this
// tab still shows the old one. The server refuses a write whose named
// account is not the session's (server/auth.ts accountMoved, 412), so a
// click on a stale page can never land in the other account. Naming it here,
// once, for every same-origin /v1 write, means no component has to remember;
// and a refusal reloads the page, which then shows the account the browser
// is in. A support view (`support`) writes nothing, so it names nothing.
//
// And a signed-out browser never shows the page again (25 Dec 2026). After
// Sign out, Back drew the organization's name, balance and projects while
// every API call answered 401: from the router's own cache (gone now that
// sign-out loads the sign-in page as a new document, open-organization.ts
// signOut) or from the browser's back/forward cache, which thaws a page
// exactly as it was left. So:
//
//   pagehide   a page going into that cache is hidden first: what is thawed
//              is blank until it has been checked;
//   pageshow   thawed: the session is asked for. Still this person's, the
//              page is shown; signed out, the sign-in page; anyone else's,
//              or a server that cannot be asked, it is loaded anew;
//   401        an API call refused for want of a session (it expired, or was
//              ended elsewhere) asks the same question;
//   other tabs say when they sign out or move the session, and a tab looked
//              at again asks, for when it could not hear.

import { useEffect } from "react";
import { isLeaving, onSessionMoved } from "@/components/open-organization";
import { asksAboutSession, sessionStanding, signInPath } from "@/components/session-guard-model";

export function AccountGuard({ account, as, support = false }: { account: string; as: string; support?: boolean }) {
  useEffect(() => {
    if (!account) return;
    const plain = window.fetch;
    const root = document.documentElement;
    let asking: Promise<void> | null = null;

    const check = (thawed = false) => {
      if (thawed) root.style.visibility = "hidden";
      else if (isLeaving()) return;
      asking ??= sessionStanding({ account, as }, (input, init) => plain(input, init)).then((standing) => {
        asking = null;
        if (isLeaving()) return;
        if (standing === "out") window.location.replace(signInPath(window.location));
        else if (standing === "other" || (standing === "unknown" && root.style.visibility === "hidden")) window.location.reload();
        else root.style.visibility = "";
      });
    };

    window.fetch = async (input, init) => {
      let named = false;
      let to = "";
      try {
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
        to = url.href;
        if (!support && method !== "GET" && method !== "HEAD" && url.origin === window.location.origin && url.pathname.startsWith("/v1/")) {
          const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
          if (!headers.has("x-foldrun-account")) headers.set("x-foldrun-account", account);
          // And the person it is showing: another tab may have signed in as someone else here.
          if (!headers.has("x-foldrun-as")) headers.set("x-foldrun-as", as);
          init = { ...init, headers };
          named = true;
        }
      } catch {
        // A request this cannot read goes out as it was written.
      }
      const res = await plain(input, init);
      if (named && res.status === 412) window.location.reload();
      if (asksAboutSession(res.status, to, window.location.origin)) check();
      return res;
    };
    const hide = (e: PageTransitionEvent) => {
      if (e.persisted) root.style.visibility = "hidden";
    };
    const show = (e: PageTransitionEvent) => {
      if (e.persisted) check(true);
    };
    const look = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", look);
    const stop = onSessionMoved(() => window.location.reload());
    return () => {
      window.fetch = plain;
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", look);
      stop();
    };
  }, [account, as, support]);
  return null;
}
