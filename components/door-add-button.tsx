"use client";

// The header's add button on a page whose add form lives in the page (API
// keys, Outgoing webhooks, Connected apps): every page that holds things
// has its add in the same place (owner, 11 Dec 2026). It opens what is
// already there: a button is pressed, a form is scrolled to and its first
// field focused. Shown only when that target is on the page, so a person who
// may not add (no form drawn for them) gets no button that does nothing.

import { useEffect, useState } from "react";
import { Button } from "@foldrun/ui/react/button";

export function DoorAddButton({ target, label }: { target: string; label: string }) {
  const [present, setPresent] = useState(false);
  // Kept in step with the page: a form that goes (a limit reached) or comes back takes the button with it (Codex).
  useEffect(() => {
    const check = () => setPresent(document.getElementById(target) !== null);
    check();
    const watch = new MutationObserver(check);
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [target]);
  if (!present) return null;
  return (
    <Button
      variant="primary"
      onClick={() => {
        const el = document.getElementById(target);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (el instanceof HTMLButtonElement) {
          el.click();
          return;
        }
        el.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), textarea, select")?.focus({ preventScroll: true });
      }}
    >
      {label}
    </Button>
  );
}
