"use client";

// An old `?tab=x` link (a sent email, a bookmark, another page) lands on the
// one page and scrolls to section `x`; a `#anchor` scrolls to its own place
// once the page has drawn.

import { useEffect } from "react";

export function ScrollToSection() {
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (!hash && !tab) return;
    const t = setTimeout(() => {
      const el = hash ? document.getElementById(hash) : document.getElementById(`part-${tab}`);
      el?.scrollIntoView({ block: "start" });
    }, 100);
    return () => clearTimeout(t);
  }, []);
  return null;
}
