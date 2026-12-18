"use client";

// An old link into the one-column Settings page — `/dashboard/settings#provider`,
// from the bar's banner, an email already sent, a bookmark — lands on the
// tab that section is on now, and scrolls to it there.

import { $t } from "@/i18n";
import { useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isDoorTab, legacyTab, normalizeSettingsSection, settingsHref, settingsSection } from "./tabs";

export function SettingsAnchor({ tenant, current, team }: { tenant: string; current: string; team: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    const go = () => {
      const legacy = legacyTab(params.get("tab"));
      let id: string;
      try {
        id = decodeURIComponent(window.location.hash.slice(1)) || legacy?.anchor || "";
      } catch {
        return;
      }
      const from = id;
      id = normalizeSettingsSection(id);
      const tab = settingsSection(id);
      if ((tab === "members" || tab === "profile") && !team && !legacy) return;
      // The API and MCP pages have their own sections, some with the same names.
      const onDoor = isDoorTab(current);
      const element = document.getElementById(id);
      if (!legacy && (!tab || (id === from && (tab === current || (onDoor && element))))) {
        element?.scrollIntoView({ block: "start" });
        return;
      }
      const href = tab && (tab !== "members" || team) ? settingsHref(id, tenant) : settingsHref(current, tenant);
      const target = new URL(href, window.location.origin);
      if (params.get("tab") === "schedules") target.searchParams.set("schedules", "1");
      for (const [key, value] of params) {
        if (key !== "tab" && !target.searchParams.has(key)) target.searchParams.set(key, value);
      }
      router.replace(target.pathname + target.search + target.hash);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [router, params, tenant, current, team]);
  return null;
}

/** The same for any page with ?tab= sections: an old `#section` link goes
 *  to `base?tab=<its tab>#section`. `base` carries the page's other query. */
export function HashTab({ sections, current, base, defaultTab }: { sections: Record<string, string>; current: string; base: string; defaultTab: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
      if (!id) return;
      const where = `${window.location.search}#${id}`;
      if (handled.current === where) return;
      handled.current = where;
      const tab = sections[id];
      if (!tab || tab === current) {
        document.getElementById(id)?.scrollIntoView({ block: "start" });
        return;
      }
      const sep = base.includes("?") ? "&" : "?";
      router.replace(tab === defaultTab ? `${base}#${id}` : $t("settings.anchor.tab", { base: String(base), sep: String(sep), tab: String(tab), id: String(id) }));
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [router, params, sections, current, base, defaultTab]);
  return null;
}
